import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import { fstat, read, close } from "node:fs";
import { promisify } from "node:util";
/** Fixed FD layout from original custodian. No arbitrary path/command/IPC selector. */
async function validateSource(): Promise<void> {
  if (process.platform !== "linux" || process.argv.length !== 2)
    throw Error("CONTROLLED_WORKER_UNAVAILABLE");
  const requireGraph = createRequire(
    "/proc/self/fd/7/video-processing/controlled-video-worker.js",
  );
  const { validateMp4Structure } = requireGraph(
    "../video/mp4",
  ) as typeof import("../video/mp4");
  const info = await promisify(fstat)(8);
  if (!info.isFile() || info.size < 1 || info.size > 3145728)
    throw Error("CONTROLLED_WORKER_INPUT");
  const source = Buffer.alloc(info.size + 1);
  let at = 0;
  try {
    while (at < source.length) {
      const result = await promisify(read)(
        8,
        source,
        at,
        source.length - at,
        at,
      );
      if (!result.bytesRead) break;
      at += result.bytesRead;
    }
    if (at !== info.size) throw Error("CONTROLLED_WORKER_INPUT");
  } finally {
    await promisify(close)(8);
  }
  const bytes = source.subarray(0, at),
    structure = validateMp4Structure(bytes, {
      filename: "source.mp4",
      mime: "video/mp4",
    });
  const record = {
    state: "SOURCE_VALIDATED_PENDING_NATIVE",
    next: "SOURCE_PROBE",
    sourceSha256: createHash("sha256").update(bytes).digest("hex"),
    sourceBytes: at,
    structure,
  };
  const wire = JSON.stringify(record) + "\n";
  if (Buffer.byteLength(wire) > 4096) throw Error("CONTROLLED_WORKER_BOUND");
  await new Promise<void>((resolve, reject) =>
    process.stdout.write(wire, (error) => (error ? reject(error) : resolve())),
  );
}
void validateSource().catch(() => {
  process.exitCode = 2;
});
