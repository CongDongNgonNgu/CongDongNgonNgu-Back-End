import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdtemp, chmod, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { Readable, Transform } from "node:stream";
import { finished, pipeline } from "node:stream/promises";
export class AttachmentUploadError extends Error {
  constructor(
    readonly code:
      "INTEGRITY" | "LIMIT_EXCEEDED" | "TIMEOUT" | "CANCELLED" | "UNAVAILABLE",
  ) {
    super("ATTACHMENT_UPLOAD_" + code);
    this.name = "AttachmentUploadError";
  }
}
export interface AttachmentUploadFile {
  path: string;
  sizeBytes: number;
  sha256: string;
}
interface Options {
  temporaryRoot?: string;
  signal?: AbortSignal;
  idleMs?: number;
  totalMs?: number;
  /** Trusted original-observer notification for local spool closure only. */
  onActualClosed?: () => void;
}
/** Temporary spool only. The callback must await its actual provider operation.
 * This does not reserve quotas or authorize uploads, and no local path becomes durable.
 */
export async function withAttachmentUpload<T>(
  source: Readable,
  expectedBytes: number,
  consume: (file: AttachmentUploadFile) => Promise<T>,
  options: Options = {},
): Promise<T> {
  const descriptor = Object.getOwnPropertyDescriptor(options, "onActualClosed");
  if (
    descriptor &&
    (!descriptor.enumerable ||
      !("value" in descriptor) ||
      typeof descriptor.value !== "function")
  )
    throw new AttachmentUploadError("INTEGRITY");
  const notify = descriptor?.value as (() => void) | undefined;
  let spoolAttempted = false,
    spoolClosed = false;
  try {
    if (
      !(source instanceof Readable) ||
      !Number.isSafeInteger(expectedBytes) ||
      expectedBytes < 1
    )
      throw new AttachmentUploadError("INTEGRITY");
    if (expectedBytes > 4194304)
      throw new AttachmentUploadError("LIMIT_EXCEEDED");
    const idleMs = options.idleMs ?? 10000,
      totalMs = options.totalMs ?? 30000;
    if (
      !Number.isSafeInteger(idleMs) ||
      idleMs < 1 ||
      idleMs > 10000 ||
      !Number.isSafeInteger(totalMs) ||
      totalMs < 1 ||
      totalMs > 30000
    )
      throw new AttachmentUploadError("INTEGRITY");
    if (options.signal?.aborted) {
      source.destroy();
      throw new AttachmentUploadError("CANCELLED");
    }
    const root = resolve(options.temporaryRoot ?? tmpdir());
    let directory: string | undefined;
    const controller = new AbortController();
    let failure: AttachmentUploadError | undefined,
      idle: NodeJS.Timeout | undefined,
      total: NodeJS.Timeout | undefined;
    const stop = (code: AttachmentUploadError["code"]) => {
      failure ??= new AttachmentUploadError(code);
      controller.abort();
      source.destroy(failure);
    };
    const cancel = () => stop("CANCELLED");
    source.on("error", ignore);
    const resetIdle = () => {
      if (idle) clearTimeout(idle);
      idle = setTimeout(() => stop("TIMEOUT"), idleMs);
    };
    options.signal?.addEventListener("abort", cancel, { once: true });
    try {
      spoolAttempted = true;
      directory = await mkdtemp(join(root, "attachment-upload-"));
      await chmod(directory, 0o700);
      if (options.signal?.aborted) throw new AttachmentUploadError("CANCELLED");
      const path = join(directory, "source"),
        hash = createHash("sha256");
      let count = 0;
      const guard = new Transform({
        transform(chunk: Buffer, _encoding, callback) {
          if (!Buffer.isBuffer(chunk)) {
            callback(new AttachmentUploadError("INTEGRITY"));
            return;
          }
          if (count + chunk.length > expectedBytes) {
            callback(new AttachmentUploadError("LIMIT_EXCEEDED"));
            return;
          }
          count += chunk.length;
          hash.update(chunk);
          resetIdle();
          callback(null, chunk);
        },
        flush(callback) {
          callback(
            count === expectedBytes
              ? undefined
              : new AttachmentUploadError("INTEGRITY"),
          );
        },
      });
      resetIdle();
      total = setTimeout(() => stop("TIMEOUT"), totalMs);
      try {
        await pipeline(
          source,
          guard,
          createWriteStream(path, { flags: "wx", mode: 0o600 }),
          { signal: controller.signal },
        );
      } catch (error) {
        if (failure) throw failure;
        if (error instanceof AttachmentUploadError) throw error;
        throw new AttachmentUploadError("UNAVAILABLE");
      }
      if (idle) clearTimeout(idle);
      if (total) clearTimeout(total);
      if (failure || options.signal?.aborted)
        throw failure ?? new AttachmentUploadError("CANCELLED");
      const result = await consume({
        path,
        sizeBytes: count,
        sha256: hash.digest("hex"),
      });
      if (failure || options.signal?.aborted)
        throw failure ?? new AttachmentUploadError("CANCELLED");
      return result;
    } finally {
      if (idle) clearTimeout(idle);
      if (total) clearTimeout(total);
      options.signal?.removeEventListener("abort", cancel);
      source.destroy();
      source.removeListener("error", ignore);
      if (directory) {
        const absolute = resolve(directory);
        if (
          !absolute.startsWith(root + sep) ||
          !absolute.startsWith(join(root, "attachment-upload-"))
        )
          throw new AttachmentUploadError("UNAVAILABLE");
        await rm(absolute, { recursive: true, force: true });
        spoolClosed = true;
      }
    }
  } finally {
    if (!spoolAttempted || spoolClosed) notify?.();
  }
}
function ignore(): void {}
/** Discard only an already-denied, pre-admission body. Exact natural EOF keeps
 * the HTTP socket usable for its denial; this grants no upload or receipt. */
export async function discardRejectedAttachmentUpload(
  source: Readable,
  expectedBytes: number,
  options: Pick<Options, "signal" | "idleMs" | "totalMs"> = {},
): Promise<void> {
  if (!(source instanceof Readable)) throw new AttachmentUploadError("INTEGRITY");
  const closed = finished(source, { cleanup: true });
  void closed.catch(ignore);
  let count = 0, naturalEof = false, failure: AttachmentUploadError | undefined;
  let idle: NodeJS.Timeout | undefined, total: NodeJS.Timeout | undefined;
  const stop = (code: AttachmentUploadError["code"]) => {
    failure ??= new AttachmentUploadError(code);
    source.destroy(failure);
  };
  const cancel = () => stop("CANCELLED");
  const idleMs = options.idleMs ?? 10000, totalMs = options.totalMs ?? 30000;
  const resetIdle = () => {
    if (idle) clearTimeout(idle);
    idle = setTimeout(() => stop("TIMEOUT"), idleMs);
  };
  const consume = (chunk: Buffer) => {
    if (!Buffer.isBuffer(chunk) || count + chunk.length > expectedBytes) {
      stop("INTEGRITY"); return;
    }
    count += chunk.length;
    resetIdle();
  };
  try {
    if (!Number.isSafeInteger(expectedBytes) || expectedBytes < 1 || expectedBytes > 4194304 ||
        !Number.isSafeInteger(idleMs) || idleMs < 1 || idleMs > 10000 ||
        !Number.isSafeInteger(totalMs) || totalMs < 1 || totalMs > 30000 || source.destroyed || source.readableEnded)
      throw new AttachmentUploadError("INTEGRITY");
    if (options.signal?.aborted) throw new AttachmentUploadError("CANCELLED");
    options.signal?.addEventListener("abort", cancel, { once: true });
    resetIdle(); total = setTimeout(() => stop("TIMEOUT"), totalMs);
    source.on("data", consume);
    await closed;
    if (failure) throw failure;
    if (options.signal?.aborted) throw new AttachmentUploadError("CANCELLED");
    if (!source.readableEnded || count !== expectedBytes) throw new AttachmentUploadError("INTEGRITY");
    naturalEof = true;
  } catch (error) {
    if (failure) throw failure;
    if (error instanceof AttachmentUploadError) throw error;
    throw new AttachmentUploadError("UNAVAILABLE");
  } finally {
    if (idle) clearTimeout(idle);
    if (total) clearTimeout(total);
    source.removeListener("data", consume);
    options.signal?.removeEventListener("abort", cancel);
    if (!naturalEof) {
      const originalClose = source.closed ? undefined : new Promise<void>(resolve => source.once("close", resolve));
      source.destroy();
      await originalClose;
    }
    await closed.catch(ignore);
  }
}
