import * as resource from "./video-resource-observation";
const api = resource as any;
const valid = {
  nativeBytes: 7000000,
  timeBytes: 27384,
  sourceBytes: 3145728,
  outputCapBytes: 3145728,
  metricCapBytes: 3145728,
};
describe("original native scratch reservations (trusted-data accounting, no OS attestation)", () => {
  it("captures exact closed data without later mutation", () => {
    const raw = { ...valid };
    const value = api.strictNativeScratchObservation(raw);
    raw.nativeBytes = 1;
    expect(value).toEqual(valid);
    expect(Object.isFrozen(value)).toBe(true);
  });
  it.each([
    null,
    undefined,
    { ...valid, extra: 1 },
    { ...valid, sourceBytes: -1 },
    { ...valid, nativeBytes: Number.MAX_SAFE_INTEGER + 1 },
    { ...valid, timeBytes: "27384" },
  ])("rejects malformed fields %p", (raw) =>
    expect(() => api.strictNativeScratchObservation(raw)).toThrow(
      "PROCESSING_UNAVAILABLE",
    ),
  );
  it("never executes getters", () => {
    let calls = 0;
    const raw = { ...valid };
    Object.defineProperty(raw, "sourceBytes", {
      enumerable: true,
      get() {
        calls++;
        return 1;
      },
    });
    expect(() => api.strictNativeScratchObservation(raw)).toThrow(
      "PROCESSING_UNAVAILABLE",
    );
    expect(calls).toBe(0);
  });
  it("counts simultaneous output AND metric reservations", () => {
    const a = api.createSerializedNativeScratchAccount();
    a.recordClosedCommand({}, valid);
    expect(a.snapshot()).toEqual({
      closedCommands: 1,
      maximumScratchReservationBytes: Object.values(valid).reduce(
        (a, b) => a + b,
        0,
      ),
    });
  });
  it("uses maximum across serialized original closed commands", () => {
    const a = api.createSerializedNativeScratchAccount();
    a.recordClosedCommand({}, valid);
    a.recordClosedCommand(
      {},
      { ...valid, outputCapBytes: 0, metricCapBytes: 4096 },
    );
    expect(a.snapshot().closedCommands).toBe(2);
    expect(a.snapshot().maximumScratchReservationBytes).toBe(
      Object.values(valid).reduce((a, b) => a + b, 0),
    );
  });
  it("accepts exact64MiB but permanently rejects excess", () => {
    const a = api.createSerializedNativeScratchAccount();
    a.recordClosedCommand(
      {},
      {
        nativeBytes: 67108864,
        timeBytes: 0,
        sourceBytes: 0,
        outputCapBytes: 0,
        metricCapBytes: 0,
      },
    );
    expect(a.snapshot().maximumScratchReservationBytes).toBe(67108864);
    expect(() =>
      a.recordClosedCommand({}, { ...valid, nativeBytes: 67108864 }),
    ).toThrow("PROCESSING_SCRATCH_LIMIT");
    expect(() => a.recordClosedCommand({}, valid)).toThrow(
      "PROCESSING_UNAVAILABLE",
    );
  });
  it("rejects overflow and reused original ticket", () => {
    const a = api.createSerializedNativeScratchAccount(),
      ticket = {};
    a.recordClosedCommand(ticket, valid);
    expect(() => a.recordClosedCommand(ticket, valid)).toThrow(
      "PROCESSING_UNAVAILABLE",
    );
    const b = api.createSerializedNativeScratchAccount();
    expect(() =>
      b.recordClosedCommand(
        {},
        { ...valid, nativeBytes: Number.MAX_SAFE_INTEGER },
      ),
    ).toThrow("PROCESSING_UNAVAILABLE");
  });
});
