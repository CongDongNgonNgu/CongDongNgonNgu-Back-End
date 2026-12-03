import { RunLedger } from "./run-ledger";
import { validatePinnedDeclarations } from "./pinned-declarations";
import { lowerPinnedRequestPlan } from "./request-plan-lowering";
import { createPinnedPlanOptions } from "../../../test/phase30/pinned-plan-fixture";
import { createMixedMediaPlanRoot } from "../../../test/phase30/pinned-mixed-media-plan-fixture";
import { createColdVideoProcessor } from "../../../test/phase30/cold-video-processor-fixture";
import { ImageProcessor } from "../processing/image-processor";

function fixture() {
  const d = validatePinnedDeclarations(
      createPinnedPlanOptions(createMixedMediaPlanRoot()),
    )!,
    p = lowerPinnedRequestPlan(d);
  const pool = {
    connect: jest.fn(() => {
      throw Error("NO_CONSTRUCTOR_IO");
    }),
  };
  const ledger = new RunLedger(pool as any),
    imageProcessor = new ImageProcessor(),
    videoProcessor = createColdVideoProcessor();
  const config = { imageProcessor, videoProcessor };
  return { d, p, pool, ledger, config };
}
it.each(["TEXT", "IMAGE", "VIDEO"] as const)(
  "keeps mixed %s STATUS inside four conservative coarse processing charges",
  (format) => {
    const d = validatePinnedDeclarations(
        createPinnedPlanOptions(createMixedMediaPlanRoot(format)),
      )!,
      p = lowerPinnedRequestPlan(d),
      max = new Map<string, number>();
    for (const edge of p.prepared.bindings!.edges) {
      const operation = p.prepared.bindings!.operations.find(
        (o) => o.key === edge.operationKey,
      )!;
      max.set(
        edge.attemptKey,
        Math.max(max.get(edge.attemptKey) ?? 0, operation.processingAttempts),
      );
    }
    expect([...max.values()].reduce((a, b) => a + b, 0)).toBe(4);
    expect(
      p.prepared.bindings!.operations.filter((o) => o.processingAttempts === 1),
    ).toHaveLength(3);
    expect(
      p.prepared.bindings!.operations.filter(
        (o) => o.finalizationMode === "STATUS_ONLY",
      ),
    ).toHaveLength(1);
    const status = p.prepared.bindings!.operations.find(
      (o) => o.finalizationMode === "STATUS_ONLY",
    )!;
    expect(status).toMatchObject({ processingAttempts: 0, slotKeys: [] });
    expect(status.finalizationFormat).toBe(
      format === "TEXT" ? undefined : format,
    );
    expect(p.prepared.internalCleanup).toHaveLength(8);
  },
);
it("selects all three genuine managers from one immutable original plan without SQL or processing", () => {
  const f = fixture(),
    managers = {
      TEXT: f.ledger.controlledTextFinalizations(),
      IMAGE: f.ledger.controlledImageFinalizations(
        f.d,
        f.p,
        f.config.imageProcessor,
      ),
      VIDEO: f.ledger.controlledVideoFinalizations(
        f.d,
        f.p,
        f.config.videoProcessor,
      ),
    };
  const calls = Object.fromEntries(
    Object.entries(managers).map(([format, manager]) => [
      format,
      jest.spyOn(manager, "issue").mockReturnValue(Object.freeze({}) as any),
    ]),
  );
  const selector = (f.ledger as any).controlledFinalizationSelector(
    f.d,
    f.p,
    f.config,
  );
  const owned = new Set<object>();
  jest
    .spyOn(f.ledger, "requireMatchedBoundOperation")
    .mockImplementation((h) => {
      if (!owned.has(h)) throw Error("FOREIGN");
      return h as any;
    });
  for (const format of ["TEXT", "IMAGE", "VIDEO"]) {
    const attachment = f.d.inventory.attachments.find(
      (a) => a.initiation.format === format,
    )!;
    const op = f.p.prepared.bindings!.operations.find(
      (o) => o.attachmentId === attachment.id && o.processingAttempts === 1,
    )!;
    const handle = Object.freeze({
      ...op,
      operationKey: op.key,
      runId: f.d.envelope.runId,
      candidateKey: f.p.policies.find((p) => p.policyKey === op.policyKey)!
        .candidateKey,
    });
    owned.add(handle);
    expect(() =>
      selector.issue({ ...handle }, {}, new AbortController().signal),
    ).toThrow();
    selector.issue(handle, {}, new AbortController().signal);
    expect(calls[format]).toHaveBeenCalledTimes(1);
    expect(() =>
      selector.issue(handle, {}, new AbortController().signal),
    ).toThrow();
  }
  expect(f.pool.connect).not.toHaveBeenCalled();
});
it("memoizes only exact original factory references and rejects accessor/prototype inputs without reading getters", () => {
  const f = fixture(),
    factory = () =>
      (f.ledger as any).controlledFinalizationSelector(f.d, f.p, f.config);
  const selector = factory();
  expect(factory()).toBe(selector);
  expect(() =>
    (f.ledger as any).controlledFinalizationSelector({ ...f.d }, f.p, f.config),
  ).toThrow();
  expect(() =>
    (f.ledger as any).controlledFinalizationSelector(f.d, { ...f.p }, f.config),
  ).toThrow();
  expect(() =>
    (f.ledger as any).controlledFinalizationSelector(f.d, f.p, {
      ...f.config,
      imageProcessor: new ImageProcessor(),
    }),
  ).toThrow();
  let reads = 0;
  for (const altered of [
    Object.create(f.d),
    Object.defineProperty({ ...f.d }, "inventory", {
      enumerable: true,
      get() {
        reads++;
        return f.d.inventory;
      },
    }),
  ])
    expect(() =>
      (new RunLedger(f.pool as any) as any).controlledFinalizationSelector(
        altered,
        f.p,
        f.config,
      ),
    ).toThrow();
  expect(reads).toBe(0);
});
it("rejects altered lowering and unknown formats rather than selecting TEXT", () => {
  for (const mutation of ["lowering", "unknown-format", "text-marker"]) {
    const f = fixture(),
      d = JSON.parse(JSON.stringify(f.d)) as typeof f.d,
      p = JSON.parse(JSON.stringify(f.p)) as typeof f.p;
    if (mutation === "unknown-format")
      (d.inventory.attachments[0].initiation as any).format = "UNKNOWN";
    else if (mutation === "lowering")
      p.prepared.runId = "ffffffff-1111-4111-8111-111111111111";
    else
      (
        p.prepared.bindings!.operations.find(
          (o) =>
            o.processingAttempts === 1 && o.finalizationFormat === undefined,
        )! as any
      ).finalizationFormat = "UNKNOWN";
    expect(() =>
      (f.ledger as any).controlledFinalizationSelector(d, p, f.config),
    ).toThrow();
    expect(f.pool.connect).not.toHaveBeenCalled();
  }
});
it("denies original-but-unindexed STATUS and foreign-run handles without delegating, and keeps its captured index immutable", () => {
  const f = fixture();
  f.d = JSON.parse(JSON.stringify(f.d)) as typeof f.d;
  f.p = JSON.parse(JSON.stringify(f.p)) as typeof f.p;
  const manager = f.ledger.controlledTextFinalizations(),
    issue = jest
      .spyOn(manager, "issue")
      .mockReturnValue(Object.freeze({}) as any);
  const selector = (f.ledger as any).controlledFinalizationSelector(
    f.d,
    f.p,
    f.config,
  );
  const text = f.d.inventory.attachments.find(
      (a) => a.initiation.format === "TEXT",
    )!,
    op = f.p.prepared.bindings!.operations.find(
      (o) => o.attachmentId === text.id && o.processingAttempts === 1,
    )!;
  const base = {
    ...op,
    operationKey: op.key,
    runId: f.d.envelope.runId,
    candidateKey: f.p.policies.find((p) => p.policyKey === op.policyKey)!
      .candidateKey,
  };
  jest
    .spyOn(f.ledger, "requireMatchedBoundOperation")
    .mockImplementation((h) => h as any); // Only the original-validation boundary is mocked here.
  for (const bad of [
    { ...base, runId: "foreign" },
    { ...base, attachmentId: "foreign" },
    {
      ...base,
      operationKey: f.p.prepared.bindings!.operations.find(
        (o) => o.finalizationMode === "STATUS_ONLY",
      )!.key,
    },
  ])
    expect(() =>
      selector.issue(bad, {}, new AbortController().signal),
    ).toThrow();
  expect(issue).not.toHaveBeenCalled();
  (f.p.prepared.bindings!.operations as any[]).length = 0;
  (f.d.inventory.attachments as any[]).length = 0;
  selector.issue(base, {}, new AbortController().signal);
  expect(issue).toHaveBeenCalledTimes(1);
});
it("captures processor identities separately from mutable configuration and rejects getters without evaluation", () => {
  const f = fixture();
  (f.ledger as any).controlledFinalizationSelector(f.d, f.p, f.config);
  f.config.imageProcessor = new ImageProcessor();
  expect(() =>
    (f.ledger as any).controlledFinalizationSelector(f.d, f.p, f.config),
  ).toThrow();
  let reads = 0;
  const config = Object.defineProperty({}, "imageProcessor", {
    enumerable: true,
    get() {
      reads++;
      return f.config.imageProcessor;
    },
  });
  expect(() =>
    (new RunLedger(f.pool as any) as any).controlledFinalizationSelector(
      f.d,
      f.p,
      config,
    ),
  ).toThrow();
  expect(reads).toBe(0);
});
