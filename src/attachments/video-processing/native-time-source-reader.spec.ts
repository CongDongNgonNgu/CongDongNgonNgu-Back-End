import { createHash } from "node:crypto";
import { constants } from "node:fs";
const { fixture } = require("../../../test/phase30/native-time-source-reader-harness.cjs");
const digest = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
async function withFixture(options: Record<string, unknown>, check: (f: any) => Promise<void>) {
  const f = await fixture(options);
  try { await check(f); } finally { await f.cleanup(); }
}
it("retains the complete image in at most N+1 allocated bytes with exact EOF and original close", async () => {
  await withFixture({}, async f => {
    const bytes = await f.run();
    expect(bytes.equals(f.original)).toBe(true);
    expect(digest(bytes)).toBe(f.expected.sha256);
    expect(f.count.allocBytes + f.count.fromBytes + f.count.concatBytes).toBeLessThanOrEqual(bytes.length + 1);
    expect(f.count.fromCalls).toBe(0); expect(f.count.concatCalls).toBe(0);
    expect(f.count.maxReadLength).toBeLessThanOrEqual(1048576);
    expect(f.count.eofReadCalls).toBe(1); expect(f.count.lastReadLength).toBe(1); expect(f.count.closeCalls).toBe(1);
    expect(f.count.closeObserved).toBe(true); expect(f.facts.sourceFiles.size).toBe(0);
    // Windows lacks NOFOLLOW/NONBLOCK; only Linux CI can verify those protections.
    expect(f.count.flagsObserved).toBe(constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  });
});
it("continues forced short reads without losing bytes or hash coverage", async () => {
  await withFixture({ maxChunk: 32768 }, async f => {
    const bytes = await f.run(); expect(digest(bytes)).toBe(f.expected.sha256);
    expect(f.count.readCalls).toBe(81); expect(f.count.eofReadCalls).toBe(1);
  });
});
it.each(["append", "truncate", "corrupt"])("rejects %s and awaits original close", async mutation => {
  await withFixture({ mutation }, async f => {
    await expect(f.run()).rejects.toThrow("PROCESSING_UNAVAILABLE");
    expect(f.count.closeCalls).toBe(1); expect(f.count.closeObserved).toBe(true); expect(f.facts.sourceFiles.size).toBe(0);
  });
});
it.each([false, true])("rejects appended data immediately when size is below maximum (expected=%s)", async withExpected => {
  await withFixture({ size: 100, maximum: 200, mutation: "append", withoutExpected: !withExpected }, async f => {
    await expect(f.run()).rejects.toThrow("PROCESSING_UNAVAILABLE");
    expect(f.count.readCalls).toBe(1); expect(f.count.closeObserved).toBe(true);
  });
});
it.each(["PROCESSING_CANCELLED", "PROCESSING_TIMEOUT"])("checks %s between reads", async stopReason => {
  await withFixture({ stopAfterRead: 1, stopReason }, async f => {
    await expect(f.run()).rejects.toThrow(stopReason);
    expect(f.count.readCalls).toBe(1); expect(f.count.closeCalls).toBe(1);
  });
});
it.each(["PROCESSING_CANCELLED", "PROCESSING_TIMEOUT"])("keeps the original pending read before %s cleanup", async stopReason => {
  await withFixture({ holdReadAt: 1 }, async f => {
    let settled = false; const task = f.run(); task.then(() => { settled = true; }, () => { settled = true; });
    await f.enteredRead.promise; f.state.stop = stopReason;
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(settled).toBe(false); expect(f.count.closeCalls).toBe(0);
    f.releaseRead.resolve(); await expect(task).rejects.toThrow(stopReason);
    expect(f.count.closeCalls).toBe(1); expect(f.count.closeObserved).toBe(true);
  });
});
it("does not deliver retained bytes before the original close settles", async () => {
  await withFixture({ holdClose: true }, async f => {
    let settled = false; const task = f.run(); task.then(() => { settled = true; }, () => { settled = true; });
    await f.enteredClose.promise; await new Promise<void>(resolve => setImmediate(resolve));
    expect(settled).toBe(false); expect(f.facts.sourceFiles.size).toBe(1);
    f.releaseClose.resolve(); expect(digest(await task)).toBe(f.expected.sha256);
    expect(f.facts.sourceFiles.size).toBe(0);
  });
});
it("keeps the exact uncertain original handle after a close acknowledgement failure", async () => {
  await withFixture({ closeFailure: true }, async f => {
    await expect(f.run()).rejects.toThrow("PROCESSING_UNAVAILABLE");
    expect(f.count.closeCalls).toBe(1); expect(f.count.uncertaintyCalls).toBe(1);
    expect(f.facts.sourceFiles.size).toBe(1);
  });
});
it.each([true, false])("preserves the nonretained reader branch (expected=%s)", async withExpected => {
  await withFixture({ size: 100, retainBytes: false, withoutExpected: !withExpected }, async f => {
    const bytes = await f.run(); expect(bytes.length).toBe(withExpected ? 0 : 100);
    if (!withExpected) expect(digest(bytes)).toBe(f.expected.sha256);
    expect(f.count.closeObserved).toBe(true);
  });
});

it.each([false, true])("rejects truncated data below maximum (expected=%s)", async withExpected => {
  await withFixture({ size: 100, maximum: 200, mutation: "truncate", withoutExpected: !withExpected }, async f => {
    await expect(f.run()).rejects.toThrow("PROCESSING_UNAVAILABLE");
    expect(f.count.eofReadCalls).toBe(1); expect(f.count.closeObserved).toBe(true);
  });
});
