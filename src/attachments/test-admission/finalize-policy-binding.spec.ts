import { EventEmitter } from "node:events";
import { FinalizePolicyBinding } from "./finalize-policy-binding";
function fixture(
  selected: "PRODUCER" | "STATUS_ONLY" = "STATUS_ONLY",
  legacy = false,
) {
  const actor = "11111111-1111-4111-8111-111111111111",
    sid = "22222222-2222-4222-8222-222222222222",
    id = "33333333-3333-4333-8333-333333333333";
  const instances = legacy
    ? [
        {
          instanceKey: "policy-i000",
          policyAttemptKey: "legacy",
          finalizationMode: "PRODUCER",
        },
      ]
    : [
        {
          instanceKey: "policy-i000",
          policyAttemptKey: "z-producer",
          finalizationMode: "PRODUCER",
        },
        {
          instanceKey: "policy-i001",
          policyAttemptKey: "a-status",
          finalizationMode: "STATUS_ONLY",
        },
      ];
  const candidate = {
    key: "candidate",
    method: "POST",
    path: "/api/v1/attachments/" + id + "/finalize",
    authClass: "AUTH",
    ingressBytes: 0,
    egressBytes: 0,
  };
  const operation = {
    key: "finalize",
    kind: "FINALIZE",
    attachmentId: id,
    principal: { kind: "ACTOR", actorId: actor, sessionId: sid },
    attemptKeys: instances.map((i) => i.policyAttemptKey),
    ...(legacy
      ? {}
      : {
          producerAttemptKey: "z-producer",
          statusCharges: {
            authenticatedRequests: 1,
            anonymousRequests: 0,
            ingressBytes: 0,
            authenticatedEgressBytes: 0,
            anonymousEgressBytes: 0,
            processingAttempts: 0,
          },
        }),
  };
  const declarations = {
    envelope: { runId: "run" },
    operations: [operation],
    internalCleanup: [{ retirementOperationKey: "finalize" }],
    inventory: {
      attachments: [{ id, initiation: { fingerprint: "a".repeat(64) } }],
    },
  };
  const lowered = {
    policies: [{ policyKey: "finalize", candidateKey: "candidate", instances }],
    prepared: { requests: { candidates: [candidate] } },
  };
  const chosen = instances.find((i) => i.finalizationMode === selected)!;
  const handle = {
    runId: "run",
    attemptKey: "request",
    operationKey: chosen.instanceKey,
    policyKey: "finalize",
    policyAttemptKey: chosen.policyAttemptKey,
    attachmentId: id,
    candidateKey: "candidate",
    candidate,
    slots: [],
  };
  const receipt = {
    runId: "run",
    attemptKey: "request",
    candidateKey: "candidate",
  };
  const accounting = { take: jest.fn(() => receipt) },
    ledger = {
      bindMatchedPolicy: jest.fn(async () => handle),
      requireMatchedBoundOperation: jest.fn((h: any) => {
        if (h !== handle) throw Error("foreign");
        return h;
      }),
    };
  const producerContext = Object.freeze({}),
    statusContext = Object.freeze({}),
    producer = { issue: jest.fn((..._args: unknown[]) => producerContext) },
    statuses = { issue: jest.fn((..._args: unknown[]) => statusContext) };
  const req = Object.assign(new EventEmitter(), {
      method: "POST",
      originalUrl: candidate.path,
      user: { user: { id: actor }, claims: { sid } },
      aborted: false,
    }),
    res = Object.assign(new EventEmitter(), {
      destroyed: false,
      writableEnded: false,
    });
  const binding = new (FinalizePolicyBinding as any)(
    declarations,
    lowered,
    accounting,
    ledger,
    producer,
    statuses,
  );
  return {
    binding,
    req,
    res,
    id,
    actor,
    sid,
    handle,
    producer,
    statuses,
    producerContext,
    statusContext,
    ledger,
    instances,
    lowered,
    declarations,
  };
}
it.each(["PRODUCER", "STATUS_ONLY"] as const)(
  "binds the original %s mode from the complete trusted family without SQL-state selection",
  async (mode) => {
    const f = fixture(mode);
    const result = await f.binding.bind(f.req, f.id, f.res);
    expect(result).toBe(
      mode === "PRODUCER" ? f.producerContext : f.statusContext,
    );
    expect(f.ledger.bindMatchedPolicy).toHaveBeenCalledWith(expect.anything(), {
      policyKey: "finalize",
      instanceKeys: ["policy-i000", "policy-i001"],
    });
    expect(f.producer.issue).toHaveBeenCalledTimes(mode === "PRODUCER" ? 1 : 0);
    expect(f.statuses.issue).toHaveBeenCalledTimes(
      mode === "STATUS_ONLY" ? 1 : 0,
    );
    const issue = mode === "PRODUCER" ? f.producer.issue : f.statuses.issue;
    expect(issue.mock.calls[0][0]).toBe(f.handle);
    const signal = issue.mock.calls[0][2] as AbortSignal;
    expect(signal.aborted).toBe(false);
    f.res.emit("finish");
    expect(signal.aborted).toBe(true);
    await expect(f.binding.bind(f.req, f.id, f.res)).rejects.toThrow();
    expect(f.ledger.bindMatchedPolicy).toHaveBeenCalledTimes(1);
  },
);
it("preserves omitted legacy producer behavior", async () => {
  const f = fixture("PRODUCER", true);
  await expect(f.binding.bind(f.req, f.id, f.res)).resolves.toBe(
    f.producerContext,
  );
  expect(f.statuses.issue).not.toHaveBeenCalled();
  f.res.emit("finish");
});
it.each([
  "WRONG_STATUS_MODE",
  "MISSING_MEMBER",
  "DUPLICATE_MEMBER",
  "WRONG_PRODUCER_FIRST",
] as const)("rejects %s before binding any operation", async (mode) => {
  const f = fixture();
  if (mode === "WRONG_STATUS_MODE")
    f.instances[1].finalizationMode = "PRODUCER";
  if (mode === "MISSING_MEMBER") f.instances.pop();
  if (mode === "DUPLICATE_MEMBER")
    f.instances[1].policyAttemptKey = f.instances[0].policyAttemptKey;
  if (mode === "WRONG_PRODUCER_FIRST") f.instances.reverse();
  // Constructor snapshots original input. Reconstruct with the tampered trusted-plan fixture.
  f.binding = new (FinalizePolicyBinding as any)(
    f.declarations,
    f.lowered,
    {
      take: () => ({
        runId: "run",
        attemptKey: "request",
        candidateKey: "candidate",
      }),
    },
    f.ledger,
    f.producer,
    f.statuses,
  );
  await expect(f.binding.bind(f.req, f.id, f.res)).rejects.toThrow();
  expect(f.ledger.bindMatchedPolicy).not.toHaveBeenCalled();
  expect(f.statuses.issue).not.toHaveBeenCalled();
  expect(f.producer.issue).not.toHaveBeenCalled();
});
