import { createHash } from "node:crypto";
import { validateMp4Structure } from "../video/mp4";
import { validateImageStructure } from "../validation/image";
import { stripImageMetadata } from "../processing/strip-image-metadata";

export const wholeVideoGraph = Object.freeze([
  "video-processing/whole-video-worker-protocol.js", "validation/image.js", "validation/jpeg.js",
  "validation/png.js", "validation/webp.js", "validation/structure.js", "processing/strip-image-metadata.js",
] as const);
export const workerHash = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
export const protocolError = () => new Error("CONTROLLED_WORKER_PROTOCOL");
export interface WorkerStageRecord {
  readonly version: 1; readonly nonce: string; readonly stage: string; readonly sequence: number;
  readonly bytes: number; readonly sha256: string; readonly metadata: Readonly<Record<string, unknown>>;
}
/** Exactly one reader owns the original stream, including bytes beyond FINISH. */
export class WorkerFrames {
  private readonly iterator: AsyncIterator<Buffer>;
  private pending = Buffer.alloc(0);
  private ended = false;
  constructor(stream: AsyncIterable<Buffer>) { this.iterator = stream[Symbol.asyncIterator](); }
  private async fill() {
    if (this.ended) return;
    const next = await this.iterator.next();
    if (next.done) { this.ended = true; return; }
    if (!Buffer.isBuffer(next.value) || next.value.length > 65536) throw protocolError();
    this.pending = Buffer.concat([this.pending, next.value]);
  }
  async header(): Promise<Record<string, unknown>> {
    for (;;) {
      const at = this.pending.indexOf(10);
      if (at >= 0) {
        if (at > 1024 || this.pending.subarray(0, at).some(byte => byte < 32 || byte > 126)) throw protocolError();
        let raw: unknown; try { raw = JSON.parse(this.pending.subarray(0, at).toString("ascii")); } catch { throw protocolError(); }
        this.pending = this.pending.subarray(at + 1);
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw protocolError();
        const keys = ["version", "nonce", "stage", "sequence", "bytes", "sha256"];
        if (Reflect.ownKeys(raw).length !== keys.length || keys.some(k => !Object.hasOwn(raw, k))) throw protocolError();
        return raw as Record<string, unknown>;
      }
      if (this.ended || this.pending.length > 1024) throw protocolError();
      await this.fill();
    }
  }
  async payload(size: number): Promise<Buffer> {
    const out = Buffer.alloc(size); let at = 0;
    while (at < size) {
      if (!this.pending.length) { if (this.ended) throw protocolError(); await this.fill(); continue; }
      const count = Math.min(size - at, this.pending.length);
      this.pending.copy(out, at, 0, count); at += count; this.pending = this.pending.subarray(count);
    }
    return out;
  }
  async eof() { while (!this.ended && !this.pending.length) await this.fill(); if (this.pending.length) throw protocolError(); }
}

/** Worker-only four-stage validation. Native command authority stays in the parent. */
export async function runWholeVideoValidation(
  source: Buffer, input: AsyncIterable<Buffer>, acknowledge: (record: WorkerStageRecord) => Promise<void>,
  thumbnailOutput: (bytes: Buffer) => Promise<void>,
): Promise<void> {
  const frames = new WorkerFrames(input), sourceHash = workerHash(source);
  let nonce: string | undefined, sourceStructure: ReturnType<typeof validateMp4Structure> | undefined;
  let normalizedStructure: ReturnType<typeof validateMp4Structure> | undefined;
  let normalizedHash: string | undefined, thumbnailHash: string | undefined;
  for (const [sequence, stage] of ["SOURCE", "NORMALIZED", "THUMBNAIL", "FINISH"].entries()) {
    const raw = await frames.header();
    if (raw.version !== 1 || raw.stage !== stage || raw.sequence !== sequence || typeof raw.nonce !== "string" || !/^[a-f0-9]{64}$/.test(raw.nonce) ||
        nonce && raw.nonce !== nonce || !Number.isSafeInteger(raw.bytes) || typeof raw.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(raw.sha256)) throw protocolError();
    nonce = raw.nonce;
    const maximum = stage === "THUMBNAIL" ? 262144 : stage === "FINISH" ? 0 : 3145728;
    if ((raw.bytes as number) > maximum || (raw.bytes as number) < (stage === "FINISH" ? 0 : 1)) throw protocolError();
    const bytes = stage === "SOURCE" ? source : await frames.payload(raw.bytes as number);
    if (bytes.length !== raw.bytes || workerHash(bytes) !== raw.sha256) throw protocolError();
    let metadata: Record<string, unknown>;
    if (stage === "SOURCE") {
      sourceStructure = validateMp4Structure(bytes, { filename: "source.mp4", mime: "video/mp4" });
      metadata = { ...sourceStructure };
    } else if (stage === "NORMALIZED") {
      normalizedStructure = validateMp4Structure(bytes, { filename: "normalized.mp4", mime: "video/mp4" });
      if (!sourceStructure || normalizedStructure.seiUnits || normalizedStructure.width !== sourceStructure.width || normalizedStructure.height !== sourceStructure.height ||
          normalizedStructure.videoSamples !== sourceStructure.videoSamples || normalizedStructure.audioSamples !== sourceStructure.audioSamples) throw protocolError();
      normalizedHash = raw.sha256; metadata = { ...normalizedStructure };
    } else if (stage === "THUMBNAIL") {
      const image = validateImageStructure(bytes, { filename: "thumbnail.jpg", mime: "image/jpeg" });
      const stripped = stripImageMetadata(bytes, "jpeg").bytes;
      if (!normalizedStructure || image.metadataBytes || Math.max(image.width, image.height) > 320 || !stripped.equals(bytes)) throw protocolError();
      thumbnailHash = raw.sha256; metadata = { width: image.width, height: image.height };
      await thumbnailOutput(bytes);
    } else {
      if (!normalizedHash || !thumbnailHash || raw.bytes !== 0) throw protocolError();
      metadata = { sourceSha256: sourceHash, normalizedSha256: normalizedHash, thumbnailSha256: thumbnailHash };
      await frames.eof();
    }
    await acknowledge(Object.freeze({ version: 1, nonce, stage, sequence, bytes: bytes.length, sha256: raw.sha256, metadata: Object.freeze(metadata) }));
  }
}
