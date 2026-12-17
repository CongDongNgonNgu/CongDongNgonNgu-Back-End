import { createSqlVideoProcessor } from "../../../test/phase30/controlled-video-job.fixture";
import { syntheticMp4 } from "../video/synthetic-fixtures";

// Exercises the explicitly mocked boundary locally; never an SQL/native acceptance claim.
describe("SQL VIDEO fixture gate and original-closure model", () => {
  const input = () => Buffer.from(syntheticMp4.videoOnly.base64, "base64");
  it("uses the actual adapter, observes original closure before gates, and preserves all ten original request/ticket pairs", async () => {
    const f = await createSqlVideoProcessor(input()),
      owner = {};
    const deadline = performance.now() + 10000,
      gate = async () => deadline;
    const invocation = f.processor.prepareObserved(
      input(),
      { filename: "source.mp4", mime: "video/mp4" },
      {
        owner,
        signal: new AbortController().signal,
        deadline,
        admitWorkerBroker: gate,
        admitWorker: gate,
        admitNativeBroker: gate,
        admitNativeCommand: gate,
      },
    );
    const closure = f.processor.observeOriginal(invocation);
    const result = await f.processor.runObserved(invocation);
    await closure;
    expect(
      f.processor.verifyObserved(invocation, owner, "SUCCESS", result),
    ).toBe(true);
    expect(f.gates).toHaveLength(22);
    for (let i = 2; i < 22; i += 2) {
      expect(f.gates[i].ticket).toBe(f.gates[i + 1].ticket);
      expect(f.gates[i].request).toBe(f.gates[i + 1].request);
    }
  });
  it("does not turn a foreground result into original closure while the original is held", async () => {
    const f = await createSqlVideoProcessor(input(), { holdOriginal: true }),
      owner = {};
    const deadline = performance.now() + 10000,
      gate = async () => deadline;
    const invocation = f.processor.prepareObserved(
      input(),
      { filename: "source.mp4", mime: "video/mp4" },
      {
        owner,
        signal: new AbortController().signal,
        deadline,
        admitWorkerBroker: gate,
        admitWorker: gate,
        admitNativeBroker: gate,
        admitNativeCommand: gate,
      },
    );
    let closed = false,
      completed = false;
    const closure = f.processor.observeOriginal(invocation).then((value) => {
      closed = true;
      return value;
    });
    const run = f.processor.runObserved(invocation).finally(() => {
      completed = true;
    });
    await new Promise((resolve) => setImmediate(resolve));
    expect(f.gates).toHaveLength(22);
    expect(closed).toBe(false);
    expect(completed).toBe(false);
    f.releaseOriginal();
    const result = await run;
    await closure;
    expect(
      f.processor.verifyObserved(invocation, owner, "SUCCESS", result),
    ).toBe(true);
  });
});

it.each(Array.from({ length: 22 }, (_, index) => index))(
  "mocked original actually closes and permits genuine retirement after gate %i rejects",
  async (denied) => {
    const input = Buffer.from(syntheticMp4.videoOnly.base64, "base64"),
      f = await createSqlVideoProcessor(input),
      owner = {},
      deadline = performance.now() + 10000;
    let index = 0;
    const failure = Error("SYNTHETIC_GATE_REVOKED"),
      gate = async () => {
        if (index++ === denied) throw failure;
        return deadline;
      };
    const invocation = f.processor.prepareObserved(
      input,
      { filename: "source.mp4", mime: "video/mp4" },
      {
        owner,
        signal: new AbortController().signal,
        deadline,
        admitWorkerBroker: gate,
        admitWorker: gate,
        admitNativeBroker: gate,
        admitNativeCommand: gate,
      },
    );
    const closed = f.processor.observeOriginal(invocation);
    await expect(f.processor.runObserved(invocation)).rejects.toBe(failure);
    const receipt = await closed;
    expect(f.processor.inspectClosure(invocation, receipt)).toBe(
      "OWNED_VIDEO_CLOSED",
    );
    expect(f.processor.verifyObserved(invocation, owner, "RETIREMENT")).toBe(
      true,
    );
    expect(f.processor.verifyObserved(invocation, owner, "SUCCESS")).toBe(
      false,
    );
    expect(f.gates).toHaveLength(denied + 1);
  },
);
