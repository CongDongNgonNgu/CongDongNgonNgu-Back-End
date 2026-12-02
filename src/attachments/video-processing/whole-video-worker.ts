import { createRequire } from "node:module";
import { fstat, read, close } from "node:fs";
import { Socket } from "node:net";
import { promisify } from "node:util";

async function main() {
  if (process.platform !== "linux" || process.argv.length !== 2) throw Error("CONTROLLED_WORKER_UNAVAILABLE");
  const graph = createRequire("/proc/self/fd/7/video-processing/whole-video-worker.js");
  const { runWholeVideoValidation } = graph("./whole-video-worker-protocol") as typeof import("./whole-video-worker-protocol");
  const stat = await promisify(fstat)(8);
  if (!stat.isFile() || stat.size < 1 || stat.size > 3145728) throw Error("CONTROLLED_WORKER_INPUT");
  const source = Buffer.alloc(stat.size + 1); let at = 0;
  try {
    while (at < source.length) {
      const result = await promisify(read)(8, source, at, source.length - at, at);
      if (!result.bytesRead) break; at += result.bytesRead;
    }
    if (at !== stat.size) throw Error("CONTROLLED_WORKER_INPUT");
  } finally { await promisify(close)(8); }
  // Spawn's extra pipes are original Unix sockets. Event-loop I/O avoids a
  // blocking read-ahead monopolizing the single libuv filesystem thread.
  const requests = new Socket({ fd: 10, readable: true, writable: false });
  const thumbnail = new Socket({ fd: 11, readable: false, writable: true });
  const requestClosed = new Promise<void>(resolve => requests.once("close", resolve));
  const thumbnailClosedOriginal = new Promise<void>(resolve => thumbnail.once("close", resolve));
  let outputError: Error | undefined;
  thumbnail.on("error", error => { outputError = error; requests.destroy(error); });
  let thumbnailClosed = false;
  try {
    await runWholeVideoValidation(source.subarray(0, at), requests, async record => {
      const wire = JSON.stringify(record) + "\n";
      if (Buffer.byteLength(wire) > 4096) throw Error("CONTROLLED_WORKER_BOUND");
      await new Promise<void>((resolve, reject) => process.stdout.write(wire, e => e ? reject(e) : resolve()));
    }, async bytes => {
      let offset = 0;
      while (offset < bytes.length) {
        const piece = bytes.subarray(offset, offset + 65536);
        await new Promise<void>((resolve, reject) => thumbnail.write(piece, error => error ? reject(error) : resolve())); offset += piece.length;
      }
      await new Promise<void>((resolve, reject) => thumbnail.end((error?: Error) => error ? reject(error) : resolve()));
      thumbnail.destroy(); await thumbnailClosedOriginal; thumbnailClosed = true;
      if (outputError) throw outputError;
    });
  } finally {
    requests.destroy();
    if (!thumbnailClosed) thumbnail.destroy();
    await Promise.all([requestClosed, thumbnailClosedOriginal]);
  }
}
void main().catch(() => { process.exitCode = 2; });
