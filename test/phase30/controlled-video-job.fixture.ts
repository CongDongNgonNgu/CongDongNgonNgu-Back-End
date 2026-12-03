import { createHash } from "node:crypto";
import sharp from "sharp";
import * as jobs from "../../src/attachments/video-processing/whole-video-job";
import { ControlledVideoProcessor } from "../../src/attachments/video-processing/controlled-video-processor";
import { validateMp4Structure } from "../../src/attachments/video/mp4";
import { stripImageMetadata } from "../../src/attachments/processing/strip-image-metadata";
export interface GateTrace {
  readonly index: number;
  readonly phase: string;
  readonly ticket?: object;
  readonly request?: Readonly<{
    kind: string;
    sequence: number;
    nonce: string;
  }>;
  readonly limit: number;
}
export interface SqlVideoOptions {
  beforeGate?: (gate: GateTrace) => Promise<void>;
  afterGate?: (gate: GateTrace) => Promise<void>;
  holdOriginal?: boolean;
}
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
/** Explicit module-only native/job boundary: real consumer+SQL, no native/resource acceptance. */
export async function createSqlVideoProcessor(
  input: Buffer,
  options: SqlVideoOptions = {},
) {
  const image = stripImageMetadata(
      await sharp({
        create: { width: 2, height: 2, channels: 3, background: "red" },
      })
        .jpeg()
        .toBuffer(),
      "jpeg",
    ).bytes,
    metadata = validateMp4Structure(input, {
      filename: "source.mp4",
      mime: "video/mp4",
    });
  let preparation!: jobs.WholeVideoJobPreparation,
    observed = false,
    closed = false,
    release!: () => void;
  const handle = Object.freeze({}),
    receipt = Object.freeze({}),
    original = new Promise<any>((resolve) => {
      release = () => {
        closed = true;
        resolve(receipt);
      };
    });
  const gates: GateTrace[] = [],
    result = Object.freeze({
      normalized: Buffer.from(input),
      thumbnail: Buffer.from(image),
      sourceSha256: sha(input),
      normalizedSha256: sha(input),
      thumbnailSha256: sha(image),
      width: metadata.width,
      height: metadata.height,
      durationSeconds: metadata.durationSeconds,
      thumbnailWidth: 2,
      thumbnailHeight: 2,
      resourceAcceptance: "OBSERVED_LIMITS_VERIFIED" as const,
      observedPeakRssBytes: 1048576,
      scratchReservationBytes: 8192,
    });
  const gate = async (
    phase: string,
    call: () => Promise<number>,
    ticket?: object,
    request?: any,
  ) => {
    const entry = Object.freeze({
      index: gates.length,
      phase,
      ticket,
      request,
      limit: preparation.deadline,
    });
    gates.push(entry);
    await options.beforeGate?.(entry);
    const bound = await call();
    await options.afterGate?.(entry);
    return bound;
  };
  const job = {
    prepare: (_bytes: Buffer, p: jobs.WholeVideoJobPreparation) => {
      preparation = p;
      return handle;
    },
    observeOriginal: () => {
      observed = true;
      return original;
    },
    run: async () => {
      if (!observed) throw Error("MISSING_ORIGINAL_OBSERVER");
      try {
        await gate("WORKER_BROKER", () => preparation.admitWorkerBroker());
        await gate("WORKER", () => preparation.admitWorker());
        const kinds = [
          "TIME_VERSION",
          "FFMPEG_VERSION",
          "FFPROBE_VERSION",
          "SOURCE_PROBE",
          "SOURCE_DECODE",
          "NORMALIZE",
          "OUTPUT_PROBE",
          "OUTPUT_DECODE",
          "THUMBNAIL",
          "THUMBNAIL_DECODE",
        ];
        for (let sequence = 0; sequence < 10; sequence++) {
          const ticket = Object.freeze({}) as any,
            request = Object.freeze({
              kind: kinds[sequence],
              sequence,
              nonce: "a".repeat(64),
            }) as any;
          await gate(
            "NATIVE_BROKER",
            () =>
              preparation.admitNativeBroker(
                ticket,
                request,
                preparation.deadline,
              ),
            ticket,
            request,
          );
          await gate(
            "NATIVE_COMMAND",
            () =>
              preparation.admitNativeCommand(
                ticket,
                request,
                preparation.deadline,
              ),
            ticket,
            request,
          );
        }
        return result;
      } finally {
        if (!options.holdOriginal) release();
      }
    },
    retire: () => {
      if (!options.holdOriginal) release();
    },
    hasUnsettled: () => !closed,
    inspectClosure: (h: any, r: any) => {
      if (h !== handle || r !== receipt || !closed)
        throw Error("FOREIGN_ORIGINAL");
      return "OWNED_JOB_CLOSED" as const;
    },
    inspectResult: (h: any, r: any, value: any) => {
      if (
        h !== handle ||
        r !== receipt ||
        value !== result ||
        !closed ||
        sha(value.normalized) !== result.normalizedSha256 ||
        sha(value.thumbnail) !== result.thumbnailSha256
      )
        throw Error("FOREIGN_RESULT");
      return {
        sourceSha256: result.sourceSha256,
        normalizedSha256: result.normalizedSha256,
        thumbnailSha256: result.thumbnailSha256,
        observedPeakRssBytes: result.observedPeakRssBytes,
        scratchReservationBytes: result.scratchReservationBytes,
      };
    },
  };
  const spy = jest
      .spyOn(jobs, "createWholeVideoJob")
      .mockReturnValue(job as any),
    processor = new ControlledVideoProcessor({} as any);
  spy.mockRestore();
  return { processor, gates, releaseOriginal: release, result };
}
