import { getEventListeners } from "node:events";
import { PassThrough, Readable } from "node:stream";
import { discardRejectedAttachmentUpload as discard, withAttachmentUpload } from "./attachment-upload";
import { createHash } from "node:crypto";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

it("settles an exact transport-cap body through natural EOF without spool or retained listeners", async () => {
  let chunksRemaining = 64;
  const source = new Readable({ read() { this.push(Buffer.alloc(65536)); if (--chunksRemaining === 0) this.push(null); } });
  const abort = new AbortController();
  const events = ["data", "end", "error", "close", "finish"] as const;
  const before = events.map(name => source.listenerCount(name));
  await expect(discard(source, 4194304, { signal: abort.signal })).resolves.toBeUndefined();
  expect(source.readableEnded).toBe(true);
  expect(events.map(name => source.listenerCount(name))).toEqual(before);
  expect(getEventListeners(abort.signal, "abort")).toHaveLength(0);
});
it.each([[2, "INTEGRITY"], [4, "INTEGRITY"]])("rejects a %i-byte body against exact length 3 and closes it", async (length, code) => {
  const source = Readable.from([Buffer.alloc(Number(length))]);
  await expect(discard(source, 3)).rejects.toMatchObject({ code });
  expect(source.closed).toBe(true);
  expect(source.listenerCount("data")).toBe(0);
});
it("rejects oversized transport declaration before reading", async () => {
  const read = jest.fn(), source = new Readable({ read });
  await expect(discard(source, 4194305)).rejects.toMatchObject({ code: "INTEGRITY" });
  expect(read).not.toHaveBeenCalled(); expect(source.closed).toBe(true);
});
it.each(["idle", "total"])("closes a stalled rejected body at the %s bound and removes timers/listeners", async bound => {
  jest.useFakeTimers();
  const source = new PassThrough(), abort = new AbortController();
  try {
    const task = discard(source, 3, { signal: abort.signal, idleMs: bound === "idle" ? 10 : 50, totalMs: bound === "total" ? 10 : 50 });
    const rejected = expect(task).rejects.toMatchObject({ code: "TIMEOUT" });
    await jest.advanceTimersByTimeAsync(11); await rejected;
    expect(source.closed).toBe(true); expect(source.listenerCount("data")).toBe(0);
    expect(getEventListeners(abort.signal, "abort")).toHaveLength(0); expect(jest.getTimerCount()).toBe(0);
  } finally { source.destroy(); jest.useRealTimers(); }
});
it.each(["cancel", "disconnect", "error"])("rejects %s without treating it as a complete rejected body", async failure => {
  const source = new PassThrough(), abort = new AbortController();
  const task = discard(source, 3, { signal: abort.signal });
  const rejected = expect(task).rejects.toMatchObject({ code: failure === "cancel" ? "CANCELLED" : "UNAVAILABLE" });
  source.write(Buffer.from("a"));
  if (failure === "cancel") abort.abort(); else source.destroy(failure === "error" ? Error("synthetic input failure") : undefined);
  await rejected;
  expect(source.closed).toBe(true); expect(source.listenerCount("data")).toBe(0);
  expect(getEventListeners(abort.signal, "abort")).toHaveLength(0);
});
it("rejects already-cancelled intake before reading", async () => {
  const read = jest.fn(), source = new Readable({ read }), abort = new AbortController(); abort.abort();
  await expect(discard(source, 3, { signal: abort.signal })).rejects.toMatchObject({ code: "CANCELLED" });
  expect(read).not.toHaveBeenCalled(); expect(source.closed).toBe(true);
});
it("keeps an at-TEXT-limit valid upload on the original successful spool/hash path", async () => {
  const root = await mkdtemp(join(tmpdir(), "phase30-text-limit-"));
  const bytes = Buffer.alloc(65536, 97), source = Readable.from([bytes]);
  const consume = jest.fn(async (file: { path: string; sizeBytes: number; sha256: string }) => {
    expect(await readFile(file.path)).toEqual(bytes);
    expect(file.sizeBytes).toBe(65536);
    expect(file.sha256).toBe(createHash("sha256").update(bytes).digest("hex"));
    return "consumed-at-limit";
  });
  try {
    await expect(withAttachmentUpload(source, 65536, consume, { temporaryRoot: root })).resolves.toBe("consumed-at-limit");
    expect(consume).toHaveBeenCalledTimes(1); expect(await readdir(root)).toEqual([]);
  } finally { await rm(root, { recursive: true, force: true }); }
});
it("does not accept exact byte count until original EOF, and rejects subsequent excess", async () => {
  const source = new PassThrough(); let settled = false;
  const task = discard(source, 3); void task.then(() => { settled = true; }, () => { settled = true; });
  const rejected = expect(task).rejects.toMatchObject({ code: "INTEGRITY" });
  source.write(Buffer.from("abc")); await new Promise<void>(resolve => setImmediate(resolve));
  expect(settled).toBe(false);
  source.end(Buffer.from("d")); await rejected;
  expect(source.closed).toBe(true);
});
it.each([{ idleMs: 10001 }, { totalMs: 30001 }])("rejects widened denial time bounds %j", async options => {
  const read = jest.fn(), source = new Readable({ read });
  await expect(discard(source, 3, options)).rejects.toMatchObject({ code: "INTEGRITY" });
  expect(read).not.toHaveBeenCalled(); expect(source.closed).toBe(true);
});
it("waits for original asynchronous close after an input error before rejecting", async () => {
  let finishDestroy!: () => void;
  const source = new Readable({ read() {}, destroy(error, callback) { finishDestroy = () => callback(error); } });
  let settled = false;
  const task = discard(source, 3); void task.then(() => { settled = true; }, () => { settled = true; });
  const rejected = expect(task).rejects.toMatchObject({ code: "UNAVAILABLE" });
  source.emit("error", Error("synthetic read failure"));
  await new Promise<void>(resolve => setImmediate(resolve));
  expect(source.destroyed).toBe(true); expect(source.closed).toBe(false); expect(settled).toBe(false);
  finishDestroy(); await rejected;
  expect(source.closed).toBe(true); expect(source.listenerCount("close")).toBe(0);
});
