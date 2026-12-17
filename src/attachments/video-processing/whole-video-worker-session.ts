import { randomBytes } from "node:crypto";
import type { Readable, Writable } from "node:stream";
import { protocolError, workerHash, type WorkerStageRecord } from "./whole-video-worker-protocol";

function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  void promise.catch(() => {}); return { promise, resolve, reject };
}
/** Private transport attached by the original custodian before any worker permit. */
export class WholeVideoWorkerSession {
  private readonly nonce = randomBytes(32).toString("hex");
  private readonly ready = deferred<void>();
  private readonly stages = Array.from({ length: 4 }, () => deferred<WorkerStageRecord>());
  private readonly writes = new Set<Promise<void>>();
  private readonly thumbnailEnd = deferred<Buffer>();
  private request?: Writable;
  private next = 0;
  private received = 0;
  private partial = Buffer.alloc(0);
  private thumbnail = Buffer.alloc(0);
  private failed = false;
  private expected?: { stage: string; sequence: number; bytes: number; sha256: string };
  private identities = new Map<string, string>();
  private stop: () => void = () => {};
  private check: () => void = () => { throw protocolError(); };
  private closeTasks: Promise<void>[] = [];
  constructor(private readonly source: Buffer) {}
  attach(request: Writable, thumbnail: Readable, check: () => void, stop: () => void) {
    this.request = request; this.check = check; this.stop = stop;
    const closed = (stream: Readable | Writable) => new Promise<void>(resolve => stream.once("close", resolve));
    this.closeTasks = [closed(request), closed(thumbnail)];
    request.on("error", () => this.fail()); thumbnail.on("error", () => this.fail());
    thumbnail.on("data", (chunk: Buffer) => {
      if (!Buffer.isBuffer(chunk) || this.thumbnail.length + chunk.length > 262144) { this.fail(); return; }
      this.thumbnail = Buffer.concat([this.thumbnail, chunk]);
    });
    thumbnail.once("end", () => this.thumbnailEnd.resolve(this.thumbnail));
    this.ready.resolve();
  }
  accept(chunk: Buffer) {
    if (this.failed) return;
    try {
      if (!Buffer.isBuffer(chunk)) throw protocolError();
      this.partial = Buffer.concat([this.partial, chunk]);
      let at: number;
      while ((at = this.partial.indexOf(10)) >= 0) {
        if (at > 4095) throw protocolError();
        const raw = JSON.parse(this.partial.subarray(0, at).toString("utf8")); this.partial = this.partial.subarray(at + 1);
        const keys = ["version", "nonce", "stage", "sequence", "bytes", "sha256", "metadata"];
        const expected = this.expected;
        if (!raw || typeof raw !== "object" || Reflect.ownKeys(raw).length !== keys.length || keys.some(k => !Object.hasOwn(raw, k)) ||
            !expected || raw.version !== 1 || raw.nonce !== this.nonce || raw.stage !== expected.stage || raw.sequence !== this.received ||
            raw.sequence !== expected.sequence || raw.bytes !== expected.bytes || raw.sha256 !== expected.sha256 ||
            !raw.metadata || typeof raw.metadata !== "object" || Array.isArray(raw.metadata)) throw protocolError();
        if (expected.stage === "FINISH") {
          const keys = ["sourceSha256", "normalizedSha256", "thumbnailSha256"];
          if (Reflect.ownKeys(raw.metadata).length !== 3 || keys.some((key, i) => raw.metadata[key] !== this.identities.get(["SOURCE", "NORMALIZED", "THUMBNAIL"][i]))) throw protocolError();
        } else this.identities.set(expected.stage, expected.sha256);
        this.check(); this.stages[this.received++].resolve(Object.freeze(raw)); this.expected = undefined;
      }
      if (this.partial.length > 4095) throw protocolError();
    } catch { this.fail(); }
  }
  fail() {
    if (this.failed) return; this.failed = true;
    this.ready.reject(protocolError()); this.thumbnailEnd.reject(protocolError());
    for (const stage of this.stages) stage.reject(protocolError());
    if (this.request && !this.request.destroyed) this.request.end();
    this.stop();
  }
  private async write(bytes: Buffer) {
    if (this.failed) throw protocolError(); this.check();
    const task = new Promise<void>((resolve, reject) => this.request!.write(bytes, error => error ? reject(error) : resolve()));
    this.writes.add(task);
    try { await task; if (this.failed) throw protocolError(); this.check(); } finally { this.writes.delete(task); }
  }
  private async exchange(stage: string, sequence: number, original: Buffer) {
    if (this.failed || this.next !== sequence) throw protocolError();
    this.next++; await this.ready.promise; if (this.failed) throw protocolError(); this.check();
    const bytes = Buffer.from(original);
    const cap = stage === "THUMBNAIL" ? 262144 : stage === "FINISH" ? 0 : 3145728;
    if (bytes.length > cap || bytes.length < (stage === "FINISH" ? 0 : 1)) { this.fail(); throw protocolError(); }
    this.expected = { stage, sequence, bytes: bytes.length, sha256: workerHash(bytes) };
    try {
      await this.write(Buffer.from(JSON.stringify({ version: 1, nonce: this.nonce, ...this.expected }) + "\n"));
      if (stage !== "SOURCE") for (let at = 0; at < bytes.length; at += 65536) await this.write(bytes.subarray(at, at + 65536));
      if (stage === "FINISH") {
        const ending = new Promise<void>((resolve, reject) => this.request!.end((error?: Error) => error ? reject(error) : resolve()));
        this.writes.add(ending); try { await ending; } finally { this.writes.delete(ending); }
      }
      const record = await this.stages[sequence].promise; if (this.failed) throw protocolError(); this.check(); return record;
    } catch (error) { this.fail(); throw error; }
  }
  sourceValidated() { return this.exchange("SOURCE", 0, this.source); }
  validateNormalized(bytes: Buffer) { return this.exchange("NORMALIZED", 1, bytes); }
  async validateThumbnail(bytes: Buffer) {
    const record = await this.exchange("THUMBNAIL", 2, bytes);
    const output = await this.thumbnailEnd.promise; this.check();
    if (workerHash(output) !== record.sha256 || !output.equals(bytes)) { this.fail(); throw protocolError(); }
    return Object.freeze({ record, thumbnail: Buffer.from(output) });
  }
  finish() { return this.exchange("FINISH", 3, Buffer.alloc(0)); }
  async join() {
    const writes = await Promise.allSettled([...this.writes]);
    await Promise.all(this.closeTasks);
    if (writes.some(write => write.status === "rejected") || this.failed || this.partial.length || this.received !== 4) throw protocolError();
    return this.stages[0].promise;
  }
  /** Cancellation may settle foreground first; original stream closures remain joined. */
  async joinRetired() { await Promise.allSettled([...this.writes]); await Promise.all(this.closeTasks); }
}
