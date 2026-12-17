import { createDiagnosticUploadObservation } from "./diagnostic-upload-observation";
function fixture(progress = false, clock?: () => number, failEmit = false) {
  let count = 0,
    closed = false;
  const context = {},
    foreign = {},
    receipt = {};
  const frames: any[] = [];
  const snapshot = () => ({
    state: closed ? "CLOSED" : "OPEN",
    sdk: {
      total: count,
      put: count,
      head: 0,
      get: 0,
      delete: 0,
      other: 0,
      overflow: false,
      unknown: false,
    },
    operations: {
      state: closed ? "KNOWN_OPERATION_TASKS_SETTLED" : "OPEN",
      pendingTasks: 0,
      pendingBodies: 0,
    },
    transport: {
      state: closed ? "CLOSED" : "OPEN",
      pendingOriginalTasks: 0,
      requestsCreated: count,
      socketsCreated: count,
      liveRequests: 0,
      liveSockets: 0,
    },
  });
  const o = createDiagnosticUploadObservation({
    progress,
    clock,
    identity: {
      runId: "11111111-1111-4111-8111-111111111111",
      sourceSha: "a".repeat(40),
      manifestSha256: "b".repeat(64),
      deploymentId: "dep-test",
    },
    identify: (c) =>
      c === context
        ? {
            mode: "COMPLETED_REPLAY",
            attachmentId: attachment,
            policyKey: "replay-upload",
            policyAttemptKey: "replay-owner",
          }
        : undefined,
    snapshot,
    inspectClosure: (r) => {
      if (r !== receipt) throw Error("SECRET");
      closed = true;
      return "KNOWN_R2_SDK_AND_TRANSPORT_TASKS_CLOSED";
    },
    emit: (f) => { if (failEmit) throw Error("SECRET"); frames.push(f); },
  });
  return {
    o,
    frames,
    context,
    foreign,
    receipt,
    close() {
      closed = true;
    },
    send() {
      count++;
    },
    snapshot,
  };
}
const attachment = "22222222-2222-4222-8222-222222222222";
const identity = {
  runId: "11111111-1111-4111-8111-111111111111",
  sourceSha: "a".repeat(40),
  manifestSha256: "b".repeat(64),
  deploymentId: "dep-test",
};
it("preserves the original response and reports zero original sends/requests only for an issued replay", async () => {
  const f = fixture(),
    result = { state: "PENDING" };
  expect(
    await f.o.run(f.context, attachment, () => Promise.resolve(result)),
  ).toBe(result);
  expect(f.frames[0]).toMatchObject({
    kind: "DIAGNOSTIC_UPLOAD_PROVIDER_INTERVAL",
    invocation: 1,
    mode: "COMPLETED_REPLAY",
    candidateNoAdditionalProviderCalls: true,
    proof: "REQUIRES_ORIGINAL_PROVIDER_CLOSURE",
  });
});
it("emits bounded ordered progress only for its currently inspected original context", async () => {
  const f = fixture(true);
  let release!: () => void;
  const pending = f.o.run(f.context, attachment, async () => {
    f.o.progress(f.foreign, "EXECUTE_BEGIN");
    f.o.progress(f.context, "UNRECOGNIZED" as any);
    f.o.progress(f.context, "EXECUTE_BEGIN");
    f.o.progress(f.context, "EXECUTE_BEGIN");
    await new Promise<void>(r => { release = r; });
    f.o.progress(f.context, "PREFLIGHT_COMMITTED");
    return { state: "PENDING" };
  });
  const progress = () => f.frames.filter(x => x.kind === "DIAGNOSTIC_UPLOAD_PROGRESS");
  expect(progress().map(x => x.stage)).toEqual(["INVOCATION_BEGIN", "EXECUTE_BEGIN"]);
  release(); await pending;
  f.o.progress(f.context, "PUT_CALL_BEGIN");
  expect(progress().map(x => x.stage)).toEqual(["INVOCATION_BEGIN", "EXECUTE_BEGIN", "PREFLIGHT_COMMITTED", "SETTLED"]);
  for (const [i, frame] of progress().entries()) {
    expect(frame).toMatchObject({ ...identity, invocation: 1, stageSequence: i + 1, mode: "COMPLETED_REPLAY" });
    expect(Number.isSafeInteger(frame.elapsedMs)).toBe(true);
    expect(frame.elapsedMs).toBeLessThanOrEqual(600000);
    expect(frame.elapsedMs).toBeGreaterThanOrEqual(i ? progress()[i - 1].elapsedMs : 0);
  }
});
it("bounds all progress frames per owner and ignores foreign, duplicate and late marks", async () => {
  const f = fixture(true);
  for (let i = 0; i < 80; i++) await f.o.run({}, attachment, async () => ({}));
  expect(f.frames.filter(x => x.kind === "DIAGNOSTIC_UPLOAD_PROGRESS")).toHaveLength(0);
  // A new context must be independently identified; a used context grants nothing.
  const frames: any[] = [], base = f.snapshot();
  const o = createDiagnosticUploadObservation({ identity, progress: true,
    identify: () => ({ mode: "CREATE_SOURCE", attachmentId: attachment, policyKey: "upload", policyAttemptKey: "one" }),
    snapshot: () => base, inspectClosure: () => { throw Error(); }, emit: x => frames.push(x) });
  for (let i = 0; i < 80; i++) await o.run({}, attachment, async () => "same");
  expect(frames.filter(x => x.kind === "DIAGNOSTIC_UPLOAD_PROGRESS")).toHaveLength(140);
  expect(frames.filter(x => x.kind === "DIAGNOSTIC_UPLOAD_PROVIDER_INTERVAL")).toHaveLength(80);
  expect(frames.filter(x => x.kind === "DIAGNOSTIC_UPLOAD_PROVIDER_INTERVAL").every(x => !x.candidateNoAdditionalProviderCalls)).toBe(true);
});
it.each([() => { throw Error("SECRET"); }, () => NaN, (() => { let n = 0; return () => --n; })(), (() => { let n = 0; return () => n++ ? 600001 : 0; })()])(
  "isolates failed/nonmonotonic progress clocks and emitter failure from original results/errors", async clock => {
    const f = fixture(true, clock), result = { state: "PENDING" }, error = Error("original");
    expect(await f.o.run(f.context, attachment, async () => { f.o.progress(f.context, "EXECUTE_BEGIN"); return result; })).toBe(result);
    expect(f.frames.filter(x => x.kind === "DIAGNOSTIC_UPLOAD_PROGRESS").map(x => x.stage)).not.toContain("EXECUTE_BEGIN");
    const g = fixture(true, undefined, true);
    await expect(g.o.run(g.context, attachment, async () => { throw error; })).rejects.toBe(error);
    expect(JSON.stringify(f.frames)).not.toContain("SECRET");
  },
);
it("detects a fully settled extra SDK call, which zero pending tasks alone cannot detect", async () => {
  const f = fixture();
  await f.o.run(f.context, attachment, async () => {
    f.send();
    return { state: "PENDING" };
  });
  expect(f.frames[0]).toMatchObject({
    candidateNoAdditionalProviderCalls: false,
    sdkDelta: 1,
    requestDelta: 1,
  });
});
it("forged/copied/reused contexts cannot generate a successful replay observation", async () => {
  const f = fixture();
  for (const c of [f.foreign, { ...f.context }, f.context, f.context])
    await f.o.run(c, attachment, async () => ({ state: "PENDING" }));
  expect(f.frames.map((x) => x.candidateNoAdditionalProviderCalls)).toEqual([
    false,
    false,
    true,
    false,
  ]);
});
it("preserves the same original error without emitting it or treating failure as zero-call proof", async () => {
  const f = fixture(),
    error = Error("SECRET");
  await expect(
    f.o.run(f.context, attachment, async () => {
      throw error;
    }),
  ).rejects.toBe(error);
  expect(f.frames[0]).toMatchObject({
    outcome: "FAILED",
    candidateNoAdditionalProviderCalls: false,
  });
  expect(JSON.stringify(f.frames)).not.toContain("SECRET");
});
it("marks both overlapping invocations contaminated without serializing or blocking product work", async () => {
  const f = fixture();
  let finish!: () => void;
  const first = f.o.run(
    f.context,
    attachment,
    () =>
      new Promise((r) => {
        finish = () => r({ state: "PENDING" });
      }),
  );
  await f.o.run(f.foreign, attachment, async () => ({ state: "PENDING" }));
  finish();
  await first;
  expect(
    f.frames.every(
      (x) => !x.candidateNoAdditionalProviderCalls && x.concurrent,
    ),
  ).toBe(true);
});
it("rejects foreign closure receipt and reports only sanitized final evidence after original inspection", () => {
  const f = fixture();
  f.o.confirmClosure({});
  expect(f.frames[0]).toMatchObject({ proof: "NOT_PROVEN" });
  const g = fixture();
  g.o.confirmClosure(g.receipt);
  expect(g.frames[0]).toMatchObject({
    kind: "DIAGNOSTIC_UPLOAD_PROVIDER_CLOSURE",
    proof: "ORIGINAL_SDK_AND_TRANSPORT_CLOSURE_INSPECTED",
  });
  expect(JSON.stringify(g.frames)).not.toContain("receipt");
  g.o.confirmClosure(g.receipt);
  expect(g.frames).toHaveLength(1);
});
it("unknown/overflow/pending snapshots cannot prove replay, and observer failures never change outcomes", async () => {
  const f = fixture(),
    base = f.snapshot();
  let n = 0;
  const result = { state: "PENDING" };
  for (const patch of [
    { sdk: { ...base.sdk, overflow: true } },
    { sdk: { ...base.sdk, unknown: true } },
    { state: "UNKNOWN" },
    { operations: { ...base.operations, pendingTasks: 1 } },
  ]) {
    const frames: any[] = [];
    const o = createDiagnosticUploadObservation({
      identity,
      identify: () => ({
        mode: "COMPLETED_REPLAY",
        attachmentId: attachment,
        policyKey: "replay-upload",
        policyAttemptKey: "replay-owner",
      }),
      snapshot: () => ({ ...base, ...patch }),
      inspectClosure: () => {
        throw Error();
      },
      emit: (x) => frames.push(x),
    });
    expect(await o.run({}, attachment, async () => result)).toBe(result);
    expect(frames[0].candidateNoAdditionalProviderCalls).toBe(false);
  }
  const o = createDiagnosticUploadObservation({
    identity,
    identify: () => {
      throw Error("SECRET");
    },
    snapshot: () => {
      n++;
      throw Error();
    },
    inspectClosure: () => {
      throw Error();
    },
    emit: () => {
      throw Error();
    },
  });
  expect(await o.run({}, attachment, async () => result)).toBe(result);
  expect(n).toBeGreaterThan(0);
});
it.each(["sdk", "request", "socket"] as const)(
  "requires zero additional %s activity independently of other counters",
  async (which) => {
    const f = fixture(),
      base = f.snapshot(),
      frames: any[] = [];
    let reads = 0;
    const after = {
      ...base,
      sdk: which === "sdk" ? { ...base.sdk, total: 1, get: 1 } : base.sdk,
      transport: {
        ...base.transport,
        requestsCreated: which === "request" ? 1 : 0,
        socketsCreated: which === "socket" ? 1 : 0,
      },
    };
    const o = createDiagnosticUploadObservation({
      identity,
      identify: () => ({
        mode: "COMPLETED_REPLAY",
        attachmentId: attachment,
        policyKey: "upload",
        policyAttemptKey: "replay",
      }),
      snapshot: () => (reads++ === 0 ? base : after),
      inspectClosure: () => {
        throw Error();
      },
      emit: (x) => frames.push(x),
    });
    await o.run({}, attachment, async () => ({ state: "PENDING" }));
    expect(frames[0]).toMatchObject({
      candidateNoAdditionalProviderCalls: false,
      proof: "NOT_PROVEN",
    });
  },
);
it("decreasing counters and accessor/proxy snapshots are unproven without running getters or coercion", async () => {
  const base = fixture().snapshot();
  let touched = 0;
  const candidates = [
    new Proxy(
      {},
      {
        getPrototypeOf() {
          touched++;
          throw Error();
        },
      },
    ),
    {
      ...base,
      get sdk() {
        touched++;
        return base.sdk;
      },
    },
    {
      ...base,
      state: {
        toString() {
          touched++;
          return "OPEN";
        },
      },
    },
  ];
  for (const snapshot of candidates) {
    const frames: any[] = [];
    const o = createDiagnosticUploadObservation({
      identity,
      identify: () => ({
        mode: "COMPLETED_REPLAY",
        attachmentId: attachment,
        policyKey: "upload",
        policyAttemptKey: "replay",
      }),
      snapshot: () => snapshot,
      inspectClosure: () => {
        throw Error();
      },
      emit: (x) => frames.push(x),
    });
    await o.run({}, attachment, async () => ({ state: "PENDING" }));
    expect(frames[0].proof).toBe("NOT_PROVEN");
  }
  let n = 0;
  const frames: any[] = [];
  const o = createDiagnosticUploadObservation({
    identity,
    identify: () => ({
      mode: "COMPLETED_REPLAY",
      attachmentId: attachment,
      policyKey: "upload",
      policyAttemptKey: "replay",
    }),
    snapshot: () =>
      n++ === 0 ? { ...base, sdk: { ...base.sdk, total: 1, put: 1 } } : base,
    inspectClosure: () => {
      throw Error();
    },
    emit: (x) => frames.push(x),
  });
  await o.run({}, attachment, async () => ({ state: "PENDING" }));
  expect(frames[0]).toMatchObject({ sdkDelta: null, proof: "NOT_PROVEN" });
  expect(touched).toBe(0);
});
it("caps interval records without skipping work, and overflow prevents final proof", async () => {
  const f = fixture(),
    frames: any[] = [];
  let calls = 0;
  const o = createDiagnosticUploadObservation({
    identity,
    identify: () => ({
      mode: "COMPLETED_REPLAY",
      attachmentId: attachment,
      policyKey: "upload",
      policyAttemptKey: "replay",
    }),
    snapshot: f.snapshot,
    inspectClosure: () => {
      f.close();
      return "KNOWN_R2_SDK_AND_TRANSPORT_TASKS_CLOSED";
    },
    emit: (x) => frames.push(x),
  });
  for (let n = 0; n < 141; n++)
    await o.run({}, attachment, async () => {
      calls++;
      return { state: "PENDING" };
    });
  o.confirmClosure({});
  expect(calls).toBe(141);
  expect(frames).toHaveLength(141);
  expect(frames[140]).toMatchObject({ proof: "NOT_PROVEN", invocations: 140 });
});
it("creator/wrong-attachment/READY results retain original outcomes but cannot prove a pre-finalize replay", async () => {
  for (const [mode, id, state] of [
    ["CREATE_SOURCE", attachment, "PENDING"],
    ["COMPLETED_REPLAY", "33333333-3333-4333-8333-333333333333", "PENDING"],
    ["COMPLETED_REPLAY", attachment, "READY"],
  ]) {
    const f = fixture(),
      frames: any[] = [];
    const result = { state };
    const o = createDiagnosticUploadObservation({
      identity,
      identify: () => ({
        mode,
        attachmentId: attachment,
        policyKey: "upload",
        policyAttemptKey: "replay",
      }),
      snapshot: f.snapshot,
      inspectClosure: () => {
        throw Error();
      },
      emit: (x) => frames.push(x),
    });
    expect(await o.run({}, id, async () => result)).toBe(result);
    expect(frames[0].proof).toBe("NOT_PROVEN");
  }
});
it("cannot treat an already closed provider owner as a valid live replay interval", async () => {
  const f = fixture(),
    frames: any[] = [];
  f.close();
  const o = createDiagnosticUploadObservation({
    identity,
    identify: () => ({
      mode: "COMPLETED_REPLAY",
      attachmentId: attachment,
      policyKey: "upload",
      policyAttemptKey: "replay",
    }),
    snapshot: f.snapshot,
    inspectClosure: () => "KNOWN_R2_SDK_AND_TRANSPORT_TASKS_CLOSED",
    emit: (x) => frames.push(x),
  });
  await o.run({}, attachment, async () => ({ state: "PENDING" }));
  expect(frames[0].proof).toBe("NOT_PROVEN");
});
