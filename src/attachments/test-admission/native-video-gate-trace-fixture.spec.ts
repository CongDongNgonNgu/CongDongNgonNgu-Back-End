import type { VideoProcessingGate } from "../storage/processing-quiescence-proof";
import { createNativeGateTrace } from "../../../test/phase30/native-video-gate-trace.fixture";
it("traces the exact gate while preserving the original pending callback and its unmodified deadline", async () => {
  const trace = createNativeGateTrace(),
    ticket = {} as any,
    request = Object.freeze({
      kind: "SOURCE_PROBE" as const,
      sequence: 3,
      nonce: "a".repeat(64),
    }),
    gate = Object.freeze({
      phase: "NATIVE_COMMAND" as const,
      deadline: 123,
      ticket,
      request,
    });
  let resolve!: (value: number) => void;
  const pending = new Promise<number>((yes) => {
    resolve = yes;
  });
  const callback = jest.fn((actual: Readonly<VideoProcessingGate>) => {
    expect(actual).toBe(gate);
    return pending;
  });
  const observed = trace.wrap(callback)(gate);
  expect(trace.entries).toEqual([{ gate, state: "ENTERED" }]);
  resolve(122);
  expect(await observed).toBe(122);
  expect(trace.entries[0]).toEqual({ gate, state: "SUCCEEDED", limit: 122 });
  expect(callback).toHaveBeenCalledTimes(1);
});
it("retains the exact original callback rejection without inventing a successful grant", async () => {
  const trace = createNativeGateTrace(),
    error = Error("REVOKED"),
    gate = Object.freeze({ phase: "WORKER" as const, deadline: 123 });
  await expect(
    trace.wrap(async () => {
      throw error;
    })(gate),
  ).rejects.toBe(error);
  expect(trace.entries).toEqual([{ gate, state: "REJECTED" }]);
});

