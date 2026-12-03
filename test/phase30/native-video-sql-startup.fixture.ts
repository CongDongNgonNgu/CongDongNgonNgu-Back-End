import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { open, mkdir, readFile, realpath, readdir } from "node:fs/promises";
import path from "node:path";
import type { OwnedNativeStage } from "./owned-native-stage.fixture";
import { withOwnedNativeStage } from "./owned-native-stage.fixture";
import { ControlledVideoProcessor } from "../../src/attachments/video-processing/controlled-video-processor";
import { WHOLE_VIDEO_WORKER_GRAPH } from "../../src/attachments/video-processing/controlled-video-worker-custody";
import type { WholeVideoJobStartup } from "../../src/attachments/video-processing/whole-video-job";
const {
  verifyPackage,
} = require("../../scripts/package-phase30-native-broker.cjs");
const {
  verifyWorkerPackage,
} = require("../../scripts/package-phase30-worker-custodian.cjs");
const hash = (bytes: Buffer) =>
  createHash("sha256").update(bytes).digest("hex");
/** Test-host pin capture; the product still independently verifies its original Node FD. */
export async function hashOriginalNativeSqlFile(owned: OwnedNativeStage, file: string) {
  const handle = owned.track(await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK));
  return owned.use(handle, async () => {
    const fail = (): never => { throw Error("NATIVE_SQL_NODE_IDENTITY"); };
    const before = await handle.stat({ bigint: true });
    if (!before.isFile() || before.size < 1n || before.size > 128n * 1024n * 1024n || before.nlink < 1n)
      return fail();
    const digest = createHash("sha256"), buffer = Buffer.alloc(65536);
    const size = Number(before.size);
    let at = 0;
    while (at < size) {
      const { bytesRead } = await handle.read(buffer, 0, Math.min(buffer.length, size - at), at);
      if (!Number.isSafeInteger(bytesRead) || bytesRead < 1 || bytesRead > Math.min(buffer.length, size - at))
        return fail();
      digest.update(buffer.subarray(0, bytesRead));
      at += bytesRead;
    }
    const extra = await handle.read(buffer, 0, 1, at);
    const after = await handle.stat({ bigint: true });
    if (extra.bytesRead !== 0 || !after.isFile() ||
        after.dev !== before.dev || after.ino !== before.ino ||
        after.size !== before.size || after.nlink !== before.nlink ||
        after.mtimeNs !== before.mtimeNs || after.ctimeNs !== before.ctimeNs)
      return fail();
    return digest.digest("hex");
  });
}
const roles = [
  ["TIME_VERSION", "PHASE30_BROKER_SHA256", "timeBrokerSha256"],
  [
    "FFMPEG_VERSION",
    "PHASE30_FFMPEG_VERSION_BROKER_SHA256",
    "ffmpegVersionBrokerSha256",
  ],
  [
    "FFPROBE_VERSION",
    "PHASE30_FFPROBE_VERSION_BROKER_SHA256",
    "ffprobeVersionBrokerSha256",
  ],
  [
    "SOURCE_PROBE",
    "PHASE30_SOURCE_PROBE_BROKER_SHA256",
    "sourceProbeBrokerSha256",
  ],
  [
    "SOURCE_DECODE",
    "PHASE30_SOURCE_DECODE_BROKER_SHA256",
    "sourceDecodeBrokerSha256",
  ],
  [
    "NORMALIZE_VIDEO",
    "PHASE30_NORMALIZE_VIDEO_BROKER_SHA256",
    "normalizeBrokerSha256",
  ],
  [
    "NORMALIZE_AUDIO",
    "PHASE30_NORMALIZE_AUDIO_BROKER_SHA256",
    "normalizeAudioBrokerSha256",
  ],
  [
    "OUTPUT_PROBE",
    "PHASE30_OUTPUT_PROBE_BROKER_SHA256",
    "outputProbeBrokerSha256",
  ],
  [
    "OUTPUT_DECODE",
    "PHASE30_OUTPUT_DECODE_BROKER_SHA256",
    "outputDecodeBrokerSha256",
  ],
  ["THUMBNAIL", "PHASE30_THUMBNAIL_BROKER_SHA256", "thumbnailBrokerSha256"],
  [
    "THUMBNAIL_DECODE",
    "PHASE30_THUMBNAIL_DECODE_BROKER_SHA256",
    "thumbnailDecodeBrokerSha256",
  ],
] as const;
/** CI-only original startup staging. No mock, compiler, download or provider grant. */
export async function stageNativeSqlProcessor() {
  if (
    process.platform !== "linux" ||
    process.getuid?.() !== 0 ||
    process.pid !== 1
  )
    throw Error("NATIVE_SQL_REQUIRES_OWNED_PID_NAMESPACE");
  const processors = await realpath(process.env.PHASE30_PROCESSOR_DIR ?? ""),
    dist = path.resolve(__dirname, "../../dist/attachments");
  return withOwnedNativeStage(async (owned) => {
    const root = owned.root;
    const graph = path.join(root, "compiled"),
      brokers = path.join(root, "brokers"),
      scratch = path.join(root, "scratch"),
      members: Record<string, string> = {};
    await mkdir(scratch, { mode: 0o700 });
    async function put(relative: string, bytes: Buffer, mode = 0o444) {
      const file = path.join(root, relative);
      await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
      const handle = owned.track(
        await open(
          file,
          constants.O_CREAT |
            constants.O_EXCL |
            constants.O_WRONLY |
            constants.O_NOFOLLOW,
          mode,
        ),
      );
      await owned.use(handle, async () => {
        await handle.writeFile(bytes);
        await handle.chmod(mode);
      });
      const original = owned.track(
        await open(file, constants.O_RDONLY | constants.O_NOFOLLOW),
      );
      await owned.use(original, async () => {
        const observed = await original.readFile();
        if (
          hash(observed) !== hash(bytes) ||
          (await original.stat()).mode & 0o222
        )
          throw Error("NATIVE_SQL_STAGE_IDENTITY");
        members[relative] = hash(observed);
      });
    }
    // Same reviewed closed graph as the existing18-case Linux harness; build:attachments compiled it in this CI job.
    for (const file of [
      "video-processing/whole-video-worker.js",
      ...WHOLE_VIDEO_WORKER_GRAPH,
    ])
      await put("compiled/" + file, await readFile(path.join(dist, file)));
    const native: Record<string, string> = {
      processorsDirectory: processors,
      brokerDirectory: brokers,
    };
    for (const [kind, key, field] of roles) {
      const approved = process.env[key];
      if (!approved || !/^[a-f0-9]{64}$/.test(approved))
        throw Error("NATIVE_SQL_MISSING_PIN");
      const artifact = await verifyPackage(processors, approved, kind),
        bytes = await readFile(artifact.binaryPath);
      if (hash(bytes) !== approved) throw Error("NATIVE_SQL_BROKER_PIN");
      await put("brokers/" + path.basename(artifact.binaryPath), bytes, 0o555);
      native[field] = approved;
    }
    const workerPin = process.env.PHASE30_WORKER_BROKER_SHA256;
    if (!workerPin || !/^[a-f0-9]{64}$/.test(workerPin))
      throw Error("NATIVE_SQL_MISSING_WORKER_PIN");
    const worker = await verifyWorkerPackage(
        path.join(dist, "processors/worker"),
        workerPin,
      ),
      bytes = await readFile(worker.binaryPath);
    if (hash(bytes) !== workerPin) throw Error("NATIVE_SQL_WORKER_PIN");
    await put("brokers/phase30-worker-custodian", bytes, 0o555);
    const startup: WholeVideoJobStartup = {
      worker: {
        workerRoot: graph,
        brokerDirectory: brokers,
        temporaryRoot: scratch,
        nodeSha256: await hashOriginalNativeSqlFile(owned, process.execPath),
        workerSha256:
          members["compiled/video-processing/whole-video-worker.js"],
        brokerSha256: workerPin,
        graphSha256: Object.fromEntries(
          WHOLE_VIDEO_WORKER_GRAPH.map((file) => [
            file,
            members["compiled/" + file],
          ]),
        ),
      },
      native: native as unknown as WholeVideoJobStartup["native"],
    };
    const processor = new ControlledVideoProcessor(startup);
    return {
      processor,
      members: Object.freeze({ ...members }),
      scratch,
      close: async () => {
        // The caller must first join genuine manager retirement. Never erase a retained original's scratch.
        if ((await readdir(scratch)).length)
          throw Error("NATIVE_SQL_ORIGINAL_SCRATCH_RETAINED");
        await owned.closeRetired();
      },
    };
  });
}
