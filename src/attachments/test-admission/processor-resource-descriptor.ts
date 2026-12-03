import { createHash } from "node:crypto";
import { types } from "node:util";
import { WHOLE_VIDEO_WORKER_GRAPH } from "../video-processing/controlled-video-worker-custody";
import { MINIMAL_NATIVE } from "../video-processing/native-identity";
import { NATIVE_TIME } from "../video-processing/native-time";
export const RESOURCE_BROKERS = Object.freeze({
  timeBrokerSha256: "native-time-broker",
  ffmpegVersionBrokerSha256: "native-ffmpeg-version-broker",
  ffprobeVersionBrokerSha256: "native-ffprobe-version-broker",
  sourceProbeBrokerSha256: "native-source-probe-broker",
  sourceDecodeBrokerSha256: "native-source-decode-broker",
  normalizeBrokerSha256: "native-normalize-video-broker",
  normalizeAudioBrokerSha256: "native-normalize-audio-broker",
  outputProbeBrokerSha256: "native-output-probe-broker",
  outputDecodeBrokerSha256: "native-output-decode-broker",
  thumbnailBrokerSha256: "native-thumbnail-broker",
  thumbnailDecodeBrokerSha256: "native-thumbnail-decode-broker",
});
export const RESOURCE_GRAPH = Object.freeze([
  "video-processing/whole-video-worker.js",
  ...WHOLE_VIDEO_WORKER_GRAPH,
]);
export const RESOURCE_IMAGE = "processing/image-worker.js";
export const RESOURCE_DISTRIBUTIONS = Object.freeze({
  ffmpeg: MINIMAL_NATIVE.ffmpeg.sha256,
  ffprobe: MINIMAL_NATIVE.ffprobe.sha256,
  time: NATIVE_TIME.sha256,
});
export interface ResourceFile {
  readonly bytes: number;
  readonly sha256: string;
}
export interface ProcessorResourceDescriptor {
  readonly format: 1;
  readonly sourceSha: string;
  readonly node: ResourceFile;
  readonly image: {
    readonly entry: typeof RESOURCE_IMAGE;
    readonly sharpVersion: "0.35.5";
    readonly lockSha256: string;
    readonly file: ResourceFile;
  };
  readonly graph: Readonly<Record<string, ResourceFile>>;
  readonly workerBroker: ResourceFile;
  readonly nativeBrokers: Readonly<
    Record<keyof typeof RESOURCE_BROKERS, ResourceFile>
  >;
  readonly distributions: typeof RESOURCE_DISTRIBUTIONS;
}
const originalLength = Object.getOwnPropertyDescriptor(
    Object.getPrototypeOf(Uint8Array.prototype),
    "length",
  )!.get!,
  copyTyped = Uint8Array.prototype.set;
const fail = (): never => {
  throw Error("DIAGNOSTIC_PROCESSOR_RESOURCES");
};
function record(
  value: unknown,
  keys: readonly string[],
): Record<string, unknown> {
  if (
    !value ||
    typeof value !== "object" ||
    types.isProxy(value) ||
    Object.getPrototypeOf(value) !== Object.prototype
  )
    return fail();
  const descriptors = Object.getOwnPropertyDescriptors(value);
  if (
    Reflect.ownKeys(descriptors).length !== keys.length ||
    keys.some(
      (key) => !descriptors[key]?.enumerable || !("value" in descriptors[key]),
    )
  )
    return fail();
  return Object.fromEntries(keys.map((key) => [key, descriptors[key].value]));
}
function pin(value: unknown, max: number): ResourceFile {
  const p = record(value, ["bytes", "sha256"]);
  if (
    !Number.isSafeInteger(p.bytes) ||
    (p.bytes as number) < 1 ||
    (p.bytes as number) > max ||
    typeof p.sha256 !== "string" ||
    !/^[a-f0-9]{64}$/.test(p.sha256)
  )
    return fail();
  return Object.freeze(p) as unknown as ResourceFile;
}
/** Integrity parser only; expected hash/source are independent trusted startup inputs, never self-approval. */
export function parseProcessorResourceDescriptor(
  bytes: Buffer,
  expectedSha256: string,
  sourceSha: string,
): ProcessorResourceDescriptor {
  if (
    types.isProxy(bytes) ||
    !Buffer.isBuffer(bytes) ||
    Object.getPrototypeOf(bytes) !== Buffer.prototype ||
    typeof expectedSha256 !== "string" ||
    typeof sourceSha !== "string"
  )
    return fail();
  const length = originalLength.call(bytes);
  if (length < 1 || length > 65536) return fail();
  for (const key of Reflect.ownKeys(bytes))
    if (
      typeof key !== "string" ||
      !/^(0|[1-9][0-9]*)$/.test(key) ||
      Number(key) >= length ||
      !("value" in Object.getOwnPropertyDescriptor(bytes, key)!)
    )
      return fail();
  const captured = Buffer.alloc(length);
  copyTyped.call(captured, bytes);
  bytes = captured;
  if (
    !/^[a-f0-9]{64}$/.test(expectedSha256) ||
    !/^[a-f0-9]{40}$/.test(sourceSha) ||
    createHash("sha256").update(bytes).digest("hex") !== expectedSha256
  )
    return fail();
  let parsed: unknown;
  try {
    parsed = JSON.parse(bytes.toString("utf8"));
  } catch {
    return fail();
  }
  const root = record(parsed, [
    "format",
    "sourceSha",
    "node",
    "image",
    "graph",
    "workerBroker",
    "nativeBrokers",
    "distributions",
  ]);
  if (root.format !== 1 || root.sourceSha !== sourceSha) return fail();
  const image = record(root.image, [
    "entry",
    "sharpVersion",
    "lockSha256",
    "file",
  ]);
  if (
    image.entry !== RESOURCE_IMAGE ||
    image.sharpVersion !== "0.35.5" ||
    typeof image.lockSha256 !== "string" ||
    !/^[a-f0-9]{64}$/.test(image.lockSha256)
  )
    return fail();
  const graph = record(root.graph, RESOURCE_GRAPH),
    brokers = record(root.nativeBrokers, Object.keys(RESOURCE_BROKERS)),
    distributions = record(
      root.distributions,
      Object.keys(RESOURCE_DISTRIBUTIONS),
    );
  for (const key of Object.keys(
    distributions,
  ) as (keyof typeof RESOURCE_DISTRIBUTIONS)[])
    if (distributions[key] !== RESOURCE_DISTRIBUTIONS[key]) return fail();
  return Object.freeze({
    format: 1,
    sourceSha,
    node: pin(root.node, 128 * 1024 * 1024),
    image: Object.freeze({ ...image, file: pin(image.file, 1024 * 1024) }),
    graph: Object.freeze(
      Object.fromEntries(
        RESOURCE_GRAPH.map((name) => [name, pin(graph[name], 1024 * 1024)]),
      ),
    ),
    workerBroker: pin(root.workerBroker, 1024 * 1024),
    nativeBrokers: Object.freeze(
      Object.fromEntries(
        Object.keys(RESOURCE_BROKERS).map((name) => [
          name,
          pin(brokers[name], 1024 * 1024),
        ]),
      ),
    ),
    distributions: RESOURCE_DISTRIBUTIONS,
  }) as ProcessorResourceDescriptor;
}
