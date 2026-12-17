import * as resource from "./video-resource-observation";
const create = (): any =>
  (resource as any).createSerializedNativeResourceAccount();
it("connects strict native resource records to a finite serialized account", () => {
  expect(typeof (resource as any).createSerializedNativeResourceAccount).toBe(
    "function",
  );
  const a = create(),
    ticket = {};
  a.recordClosedCommand(
    ticket,
    { selfPeakBytes: 1024, rootPeakBytes: 2048 },
    4096,
  );
  expect(a.snapshot()).toEqual({
    closedCommands: 1,
    maximumCommandBytes: 7168,
  });
});
it("uses maximum across closed serialized commands and rejects duplicate tickets", () => {
  const a = create(),
    first = {},
    second = {};
  a.recordClosedCommand(first, { selfPeakBytes: 1, rootPeakBytes: 2 }, 3);
  a.recordClosedCommand(second, { selfPeakBytes: 3, rootPeakBytes: 4 }, 5);
  expect(a.snapshot().maximumCommandBytes).toBe(12);
  expect(() =>
    a.recordClosedCommand(first, { selfPeakBytes: 1, rootPeakBytes: 2 }, 3),
  ).toThrow();
});
it("accepts exactly192MiB but permanently denies an observed excess", () => {
  const a = create();
  a.recordClosedCommand({}, { selfPeakBytes: 1, rootPeakBytes: 1 }, 201326590);
  expect(a.snapshot().maximumCommandBytes).toBe(201326592);
  expect(() =>
    a.recordClosedCommand(
      {},
      { selfPeakBytes: 1, rootPeakBytes: 1 },
      201326591,
    ),
  ).toThrow("PROCESSING_MEMORY_LIMIT");
  expect(() =>
    a.recordClosedCommand({}, { selfPeakBytes: 1, rootPeakBytes: 1 }, 1),
  ).toThrow();
});
it.each([0, -1, NaN, Infinity, Number.MAX_SAFE_INTEGER, "1024"])(
  "rejects malformed or overflowing resource component %s",
  (value) => {
    const a = create();
    expect(() =>
      a.recordClosedCommand({}, { selfPeakBytes: value, rootPeakBytes: 1 }, 1),
    ).toThrow();
  },
);
it("does not execute resource getters or accept unknown frame fields", () => {
  const a = create();
  let reads = 0;
  const raw = { rootPeakBytes: 1 };
  Object.defineProperty(raw, "selfPeakBytes", {
    enumerable: true,
    get() {
      reads++;
      return 1;
    },
  });
  expect(() => a.recordClosedCommand({}, raw, 1)).toThrow();
  expect(reads).toBe(0);
  expect(() =>
    create().recordClosedCommand(
      {},
      { selfPeakBytes: 1, rootPeakBytes: 1, extra: 1 },
      1,
    ),
  ).toThrow();
});
it("keeps detached immutable snapshots and caps the finite ten-command account", () => {
  const a = create(),
    raw = { selfPeakBytes: 1, rootPeakBytes: 2 };
  for (let i = 0; i < 10; i++) a.recordClosedCommand({}, raw, 3);
  const s = a.snapshot();
  raw.selfPeakBytes = 999;
  expect(Object.isFrozen(s)).toBe(true);
  expect(s.maximumCommandBytes).toBe(6);
  expect(() => a.recordClosedCommand({}, raw, 3)).toThrow();
});
