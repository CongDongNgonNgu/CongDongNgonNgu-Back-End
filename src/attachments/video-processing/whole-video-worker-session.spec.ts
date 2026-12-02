import { PassThrough, Writable } from "node:stream";
import { WholeVideoWorkerSession } from "./whole-video-worker-session";
import { runWholeVideoValidation } from "./whole-video-worker-protocol";
import { syntheticMp4 } from "../video/synthetic-fixtures";
function jpeg() {
  const segment = (marker: number, data: Buffer) => { const head = Buffer.from([255, marker, 0, 0]); head.writeUInt16BE(data.length + 2, 2); return Buffer.concat([head, data]); };
  const sof = Buffer.from([8, 0, 1, 0, 1, 1, 1, 0x11, 0]), huff = Buffer.from([0, 1, ...Array<number>(15).fill(0), 0]);
  return Buffer.concat([Buffer.from([255, 216]), segment(0xdb, Buffer.from([0, ...Array<number>(64).fill(1)])), segment(0xc4, huff), segment(0xc4, Buffer.from([0x10, ...huff.subarray(1)])), segment(0xc0, sof), segment(0xda, Buffer.from([1, 1, 0, 0, 63, 0])), Buffer.from([0x3f, 255, 217])]);
}
it.each([0, 1500])("keeps one real protocol reader through four stage records with %i bytes of synthetic metadata padding", async padding => {
  const source = Buffer.from(syntheticMp4.videoOnly.base64, "base64"), requests = new PassThrough(), thumbnail = new PassThrough();
  const session = new WholeVideoWorkerSession(source), stop = jest.fn();
  session.attach(requests, thumbnail, () => {}, stop);
  let total = 0;
  const worker = runWholeVideoValidation(source, requests, async record => {
    // Exercise cumulative wire bounds separately from the coordinator's strict
    // actual metadata comparison. Each of these four envelopes stays <=4096.
    const wire = Buffer.from(JSON.stringify(padding && record.stage !== "FINISH" ? { ...record, metadata: { ...record.metadata, framingFixture: "x".repeat(padding) } } : record) + "\n");
    expect(wire.length).toBeLessThanOrEqual(4096); total += wire.length; session.accept(wire);
  }, async bytes => { thumbnail.end(bytes); });
  const first = await session.sourceValidated(); expect(first.metadata.width).toBe(128);
  await session.validateNormalized(source);
  const image = jpeg(), validated = await session.validateThumbnail(image); expect(validated.thumbnail.equals(image)).toBe(true);
  await session.finish(); await worker; await session.join(); expect(stop).not.toHaveBeenCalled();
  if (padding) expect(total).toBeGreaterThan(4096);
});
it("retains the actual pending write callback even after protocol failure and transport close", async () => {
  const source = Buffer.from(syntheticMp4.videoOnly.base64, "base64");
  let originalWrite!: (error?: Error | null) => void;
  const requests = new Writable({ write(_bytes, _encoding, callback) { originalWrite = callback; } }), thumbnail = new PassThrough(); thumbnail.resume();
  const session = new WholeVideoWorkerSession(source); session.attach(requests, thumbnail, () => {}, () => {});
  const foreground = session.sourceValidated(); void foreground.catch(() => {});
  await new Promise<void>(resolve => setImmediate(resolve)); session.fail(); requests.destroy(); thumbnail.destroy();
  let joined = false; const retirement = session.joinRetired().then(() => { joined = true; });
  await new Promise<void>(resolve => setImmediate(resolve)); expect(joined).toBe(false);
  originalWrite(Error("ORIGINAL_WRITE_FAILED")); await retirement;
  await expect(foreground).rejects.toThrow(); expect(joined).toBe(true);
});
it("does not submit a new header after a failed readiness continuation", async () => {
  const session = new WholeVideoWorkerSession(Buffer.from("source")), request = new PassThrough(), thumbnail = new PassThrough();
  const write = jest.spyOn(request, "write"); request.resume(); thumbnail.resume();
  const foreground = session.sourceValidated(); void foreground.catch(() => {});
  session.attach(request, thumbnail, () => {}, () => {}); session.fail();
  await expect(foreground).rejects.toThrow(); expect(write).not.toHaveBeenCalled();
  request.destroy(); thumbnail.destroy(); await session.joinRetired();
});
