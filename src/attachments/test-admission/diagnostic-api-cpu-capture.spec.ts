const inspectorFixture = {
  posts: [] as string[],
  callbacks: [] as Function[],
  observed: [] as Function[],
  disconnects: 0,
  creates: 0,
  registered: false,
  mode: "sync",
};
jest.mock("node:inspector", () => ({
  Session: class {
    constructor() {
      if (!inspectorFixture.registered) throw Error("NOT_REGISTERED");
      inspectorFixture.creates++;
    }
    connect() {}
    post(method: string, _params: unknown, cb: Function) {
      inspectorFixture.posts.push(method);
      inspectorFixture.observed.push(cb);
      inspectorFixture.callbacks.push(cb);
      if (
        inspectorFixture.mode === "sync" ||
        inspectorFixture.mode === "disconnectThrow"
      ) {
        inspectorFixture.callbacks.pop();
        cb(null, method === "Profiler.stop" ? { profile: profile() } : {});
      }
      if (inspectorFixture.mode === "throw") throw Error("PRIVATE_POST");
    }
    disconnect() {
      inspectorFixture.disconnects++;
      if (inspectorFixture.mode === "disconnectThrow")
        throw Error("PRIVATE_DISCONNECT");
      if (inspectorFixture.mode !== "missing")
        for (const cb of inspectorFixture.callbacks.splice(0))
          if (inspectorFixture.mode !== "sync")
            process.nextTick(cb, Error("CLOSED"));
    }
  },
}));
import {
  createApiCpuCapture,
  reduceApiCpuProfile,
} from "./diagnostic-api-cpu-capture";

const profile = () => ({
  startTime: 0,
  endTime: 30,
  nodes: [
    {
      id: 1,
      callFrame: { functionName: "private-root", url: "" },
      children: [2],
    },
    {
      id: 2,
      callFrame: {
        functionName: "private-actor-secret",
        url: "file:///private/src/attachments/service/attachment-finalize-service.js",
      },
      children: [],
    },
  ],
  samples: [2, 2],
  timeDeltas: [10, 20],
});
it("reduces only fixed module labels and elapsed sampling deltas", () => {
  const value = reduceApiCpuProfile(profile());
  expect(value.state).toBe("COMPLETE");
  if (value.state !== "COMPLETE") throw Error("DROPPED");
  expect(value.elapsedSamplingMicros[0]).toBe(30);
  expect(JSON.stringify(value)).not.toMatch(
    /private|actor|file:|functionName|scriptId/,
  );
  expect(value.elapsedSamplingMicros).toHaveLength(16);
  expect(value.sampleCounts[0]).toBe(2);
  expect(value.timeBucketsMicros).toHaveLength(16);
  expect(value.timeBucketsMicros.every((b) => b.length === 32)).toBe(true);
});
beforeEach(() => {
  inspectorFixture.posts = [];
  inspectorFixture.callbacks = [];
  inspectorFixture.observed = [];
  inspectorFixture.disconnects = 0;
  inspectorFixture.creates = 0;
  inspectorFixture.registered = false;
  inspectorFixture.mode = "sync";
});
function capture() {
  const abort = new AbortController(),
    debt = jest.fn(),
    emit = jest.fn();
  let task: Promise<void> | undefined;
  const c = createApiCpuCapture({
    signal: abort.signal,
    deadline: performance.now() + 30000,
    register(p) {
      inspectorFixture.registered = true;
      task = p;
    },
    onDebt: debt,
    emit,
  });
  return { c, abort, debt, emit, task: () => task! };
}
it("registers before Session use, posts only fixed commands and joins callbacks and continuations", async () => {
  const { c, debt, emit, task } = capture();
  const finish = await c.begin();
  expect(inspectorFixture.posts).toEqual([
    "Profiler.enable",
    "Profiler.setSamplingInterval",
    "Profiler.start",
  ]);
  await finish();
  await task();
  await c.join();
  expect(inspectorFixture.posts.at(-1)).toBe("Profiler.stop");
  expect(inspectorFixture.disconnects).toBe(1);
  expect(debt).not.toHaveBeenCalled();
  expect(emit).toHaveBeenCalledTimes(1);
  expect(c.snapshot()).toEqual({
    pendingNative: 0,
    continuations: 0,
    debt: false,
  });
});
it("missing setup callback abandons coordination, never pretends native callback settled", async () => {
  jest.useFakeTimers();
  try {
    inspectorFixture.mode = "missing";
    const { c, debt, task } = capture();
    const began = c.begin();
    await jest.advanceTimersByTimeAsync(1000);
    const finish = await began;
    await finish();
    await task();
    expect(c.snapshot().pendingNative).toBe(1);
    expect(debt).toHaveBeenCalled();
    expect(inspectorFixture.posts).toEqual(["Profiler.enable"]);
  } finally {
    jest.useRealTimers();
  }
});
it("post throwing after registration retains native fact until genuine callback", async () => {
  inspectorFixture.mode = "throw";
  const { c, debt, task } = capture();
  await c.begin();
  await task();
  expect(debt).toHaveBeenCalled();
  expect(c.snapshot()).toEqual({
    pendingNative: 0,
    continuations: 0,
    debt: true,
  });
  expect(inspectorFixture.disconnects).toBe(1);
});
it("abort while setup pending disconnects and joins real nextTick callback before clean join", async () => {
  inspectorFixture.mode = "deferred";
  const { c, abort, debt, task } = capture();
  const began = c.begin();
  abort.abort();
  await began;
  await task();
  expect(c.snapshot()).toEqual({
    pendingNative: 0,
    continuations: 0,
    debt: false,
  });
  expect(debt).not.toHaveBeenCalled();
  expect(inspectorFixture.posts).toEqual(["Profiler.enable"]);
});
it("duplicate real callback latches sticky debt without throwing outward", async () => {
  const { c, debt } = capture();
  const finish = await c.begin();
  expect(() => inspectorFixture.observed[0](null, {})).not.toThrow();
  await finish();
  expect(debt).toHaveBeenCalled();
  expect(c.snapshot().debt).toBe(true);
});
it.each(["setup", "tail"])(
  "clock fault at %s entry cannot strand coordination",
  async (stage) => {
    const { c, task } = capture();
    const finish = stage === "tail" ? await c.begin() : undefined;
    const clock = jest.spyOn(performance, "now").mockImplementation(() => {
      throw Error("PRIVATE_CLOCK");
    });
    try {
      if (finish) await finish();
      else await c.begin();
      await task();
      expect(c.snapshot().continuations).toBe(0);
      expect(c.snapshot().pendingNative).toBe(0);
    } finally {
      clock.mockRestore();
    }
  },
);
it("ceiling while manager active only disconnects, never posts stop", async () => {
  jest.useFakeTimers();
  try {
    const { c, task } = capture();
    const finish = await c.begin();
    await jest.advanceTimersByTimeAsync(20000);
    await task();
    await finish();
    expect(inspectorFixture.posts).toEqual([
      "Profiler.enable",
      "Profiler.setSamplingInterval",
      "Profiler.start",
    ]);
    expect(inspectorFixture.disconnects).toBe(1);
  } finally {
    jest.useRealTimers();
  }
});
it("missing stop callback abandons tail and retains debt; late success payload is discarded", async () => {
  jest.useFakeTimers();
  try {
    const { c, emit, debt, task } = capture();
    const finish = await c.begin();
    inspectorFixture.mode = "missing";
    const end = finish();
    const late = inspectorFixture.callbacks.at(-1)!;
    await jest.advanceTimersByTimeAsync(2000);
    await end;
    await task();
    expect(c.snapshot().pendingNative).toBe(1);
    expect(debt).toHaveBeenCalled();
    let read = 0;
    late(null, {
      get profile() {
        read++;
        throw Error("PRIVATE_PROFILE");
      },
    });
    expect(read).toBe(0);
    expect(c.snapshot().pendingNative).toBe(0);
    expect(c.snapshot().debt).toBe(true);
    expect(emit.mock.calls[0][0].result).toEqual({ state: "UNAVAILABLE" });
  } finally {
    jest.useRealTimers();
  }
});
it("abort during stop joins genuine error callback and drops raw late data", async () => {
  const { c, abort, emit, task } = capture();
  const finish = await c.begin();
  inspectorFixture.mode = "deferred";
  const end = finish();
  abort.abort();
  await end;
  await task();
  expect(c.snapshot()).toEqual({
    pendingNative: 0,
    continuations: 0,
    debt: false,
  });
  expect(emit.mock.calls[0][0].result).toEqual({ state: "UNAVAILABLE" });
});
it("disconnect throw seals once and retains uncertainty without waiting forever", async () => {
  const { c, debt, task } = capture();
  const finish = await c.begin();
  inspectorFixture.mode = "disconnectThrow";
  await finish();
  await task();
  expect(debt).toHaveBeenCalled();
  expect(c.snapshot().debt).toBe(true);
  c.seal();
  expect(inspectorFixture.disconnects).toBe(1);
});
it("second attempt returns an inert finish hook and never reconnects", async () => {
  const { c } = capture();
  const finish = await c.begin();
  const other = await c.begin();
  await other();
  expect(inspectorFixture.creates).toBe(1);
  await finish();
});
it("ceiling racing with pending stop abandons tail without reducing late success", async () => {
  jest.useFakeTimers();
  try {
    const { c, task, emit } = capture();
    const finish = await c.begin();
    await jest.advanceTimersByTimeAsync(19000);
    inspectorFixture.mode = "missing";
    const end = finish(),
      late = inspectorFixture.callbacks.at(-1)!;
    await jest.advanceTimersByTimeAsync(1000);
    await end;
    await task();
    let reads = 0;
    late(null, {
      get profile() {
        reads++;
        return profile();
      },
    });
    expect(reads).toBe(0);
    expect(
      inspectorFixture.posts.filter((p) => p === "Profiler.stop"),
    ).toHaveLength(1);
    expect(emit.mock.calls[0][0].result).toEqual({ state: "UNAVAILABLE" });
  } finally {
    jest.useRealTimers();
  }
});
it("process CPU or output faults cannot strand the owner task", async () => {
  const { c, task } = capture();
  const cpu = jest.spyOn(process, "cpuUsage").mockImplementation(() => {
    throw Error("PRIVATE_CPU");
  });
  try {
    const finish = await c.begin();
    await finish();
    await task();
    expect(c.snapshot().continuations).toBe(0);
  } finally {
    cpu.mockRestore();
  }
  let owned!: Promise<void>;
  const other = createApiCpuCapture({
    signal: new AbortController().signal,
    deadline: performance.now() + 30000,
    register(p) {
      owned = p;
    },
    onDebt() {},
    emit() {
      throw Error("PRIVATE_LOG");
    },
  });
  await (
    await other.begin()
  )();
  await owned;
  expect(other.snapshot().continuations).toBe(0);
});
it("checks setup deadline after resolved callback before any further post even before timers run", async () => {
  let now = 0;
  const clock = jest.spyOn(performance, "now").mockImplementation(() => now);
  try {
    const { c, task } = capture();
    const began = c.begin();
    now = 1001;
    await (
      await began
    )();
    await task();
    expect(inspectorFixture.posts).toEqual(["Profiler.enable"]);
    expect(c.snapshot().pendingNative).toBe(0);
  } finally {
    clock.mockRestore();
  }
});
it("expired capture ceiling at finish entry disconnects without posting stop before delayed timer runs", async () => {
  let now = 0;
  const clock = jest.spyOn(performance, "now").mockImplementation(() => now);
  try {
    const { c, task } = capture();
    const finish = await c.begin();
    now = 20001;
    await finish();
    await task();
    expect(inspectorFixture.posts).toEqual([
      "Profiler.enable",
      "Profiler.setSamplingInterval",
      "Profiler.start",
    ]);
    expect(inspectorFixture.disconnects).toBe(1);
  } finally {
    clock.mockRestore();
  }
});
it("capsule remaining deadline caps setup observation budget", async () => {
  jest.useFakeTimers();
  try {
    inspectorFixture.mode = "missing";
    const abort = new AbortController();
    let task!: Promise<void>;
    const c = createApiCpuCapture({
      signal: abort.signal,
      deadline: performance.now() + 7,
      register(p) {
        inspectorFixture.registered = true;
        task = p;
      },
      onDebt() {},
      emit() {},
    });
    const began = c.begin();
    await jest.advanceTimersByTimeAsync(7);
    await began;
    await task;
    expect(inspectorFixture.posts).toEqual(["Profiler.enable"]);
  } finally {
    jest.useRealTimers();
  }
});
it.each([
  () => ({ ...profile(), samples: [999, 999] }),
  () => ({ ...profile(), timeDeltas: [-1, 20] }),
  () => ({
    ...profile(),
    samples: Array(4097).fill(2),
    timeDeltas: Array(4097).fill(1),
  }),
  () => ({
    ...profile(),
    nodes: [
      { id: 1, callFrame: { functionName: "x", url: "" }, children: [1] },
    ],
  }),
  () => ({ ...profile(), nodes: Array(20001).fill({ id: 1 }) }),
  () => ({
    ...profile(),
    nodes: [
      {
        id: 1,
        callFrame: { functionName: "x", url: "" },
        children: Array(40001).fill(2),
      },
    ],
  }),
  () => ({
    ...profile(),
    nodes: [{ id: 1, callFrame: { functionName: "x".repeat(2049), url: "" } }],
  }),
  () => ({
    ...profile(),
    nodes: Array.from({ length: 33 }, (_, i) => ({
      id: i,
      callFrame: { functionName: "x", url: "" },
      children: i < 32 ? [i + 1] : [],
    })),
  }),
])("drops malformed or over-limit data with no partial attribution", (make) => {
  expect(reduceApiCpuProfile(make())).toEqual({ state: "DROPPED" });
});
it("private JS names remain OTHER_JS, root/program are UNATTRIBUTED, and exact auth/native suffixes classify", () => {
  for (const [url, index] of [
    ["file:///private/dist/auth/session/session.service.js", 1],
    [
      "file:///private/dist/attachments/test-admission/diagnostic-pg-owner.js",
      3,
    ],
    [
      "file:///private/dist/attachments/video-processing/native-source-observer.js",
      4,
    ],
    [
      "file:///private/dist/attachments/video-processing/controlled-video-worker-custody.js",
      4,
    ],
    ["file:///private/unknown-sensitive-actor.js", 14],
    ["", 15],
  ] as const) {
    const p = profile();
    p.nodes[1].callFrame.url = url;
    const result = reduceApiCpuProfile(p);
    expect(result.state).toBe("COMPLETE");
    if (result.state === "COMPLETE") expect(result.sampleCounts[index]).toBe(2);
    expect(JSON.stringify(result)).not.toMatch(/private|sensitive|actor|file:/);
  }
});
