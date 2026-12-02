import { PassThrough } from "node:stream";
import { createHash } from "node:crypto";
import { syntheticMp4 } from "../video/synthetic-fixtures";
import { runWholeVideoValidation } from "./whole-video-worker-protocol";

const source = () => Buffer.from(syntheticMp4.videoOnly.base64, "base64");
const digest = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const nonce = "a".repeat(64);
function frame(stage: string, sequence: number, bytes: Buffer) {
  return Buffer.concat([Buffer.from(JSON.stringify({ version: 1, nonce, stage, sequence, bytes: bytes.length, sha256: digest(bytes) }) + "\n"), stage === "SOURCE" ? Buffer.alloc(0) : bytes]);
}
it("keeps the original source identity and rejects a reordered normalized stage", async () => {
  const input = source(), requests = new PassThrough(), records: any[] = [];
  const task = runWholeVideoValidation(input, requests, async record => { records.push(record); }, async () => {});
  requests.end(Buffer.concat([frame("SOURCE", 0, input), frame("THUMBNAIL", 2, Buffer.from("invalid"))]));
  await expect(task).rejects.toThrow("CONTROLLED_WORKER_PROTOCOL");
  expect(records).toHaveLength(1); expect(records[0].sha256).toBe(digest(input)); expect(records[0].stage).toBe("SOURCE");
});
it("rejects source identity mismatch before any acknowledgment", async () => {
  const requests = new PassThrough(), ack = jest.fn(async () => {});
  const task = runWholeVideoValidation(source(), requests, ack, async () => {});
  requests.end(frame("SOURCE", 0, Buffer.from("wrong")));
  await expect(task).rejects.toThrow("CONTROLLED_WORKER_PROTOCOL"); expect(ack).not.toHaveBeenCalled();
});
it("rejects truncated normalized payload rather than retaining a partial request", async () => {
  const bytes = source(), requests = new PassThrough();
  const task = runWholeVideoValidation(bytes, requests, async () => {}, async () => {});
  requests.end(Buffer.concat([frame("SOURCE", 0, bytes), frame("NORMALIZED", 1, bytes).subarray(0, -1)]));
  await expect(task).rejects.toThrow("CONTROLLED_WORKER_PROTOCOL");
});
