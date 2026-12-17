import { success } from "../../common/http/api-response";
import type { AttachmentDraftStatus } from "../initiation/attachment-draft-repository";
import type { AttachmentFormat } from "../attachment-policy";
import { snapshotFinalizationData } from "./media-finalization-profile";
const maximumVersion = Number(9223372036854775807n);
const fields = [
  "id",
  "state",
  "format",
  "expectedBytes",
  "filename",
  "caption",
  "alt",
  "metadataVersion",
  "expiresAt",
] as const;
// Six bytes covers every JSON escape per codepoint; fixed scalar maxima include
// PostgreSQL bigint -> existing Number projection and the longest JS ISO date.
// This is a trusted schema output limit, not a manifest or charged egress budget.
export const METADATA_PROJECTION_BYTES = Buffer.byteLength(
  JSON.stringify(
    success({
      id: "11111111-1111-4111-8111-111111111111",
      state: "UPLOADING",
      format: "IMAGE",
      expectedBytes: 4194304,
      filename: "\0".repeat(180),
      caption: "\0".repeat(500),
      alt: "\0".repeat(300),
      metadataVersion: maximumVersion,
      expiresAt: "+275760-09-13T00:00:00.000Z",
    }),
  ),
  "utf8",
);
const fail = (): never => {
  throw Error("TEST_ADMISSION_METADATA_PROJECTION");
};
/** Detached own-data only. Do not trim, normalize or replace stored projection values. */
export function metadataProjectionEnvelope(
  value: unknown,
  attachmentId: string,
  format: AttachmentFormat,
) {
  const data = snapshotFinalizationData(value) as Record<string, unknown>;
  if (
    !data ||
    typeof data !== "object" ||
    Array.isArray(data) ||
    Reflect.ownKeys(data).length !== fields.length ||
    fields.some((key) => !Object.prototype.hasOwnProperty.call(data, key)) ||
    data.id !== attachmentId ||
    !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(
      attachmentId,
    ) ||
    data.format !== format ||
    !["TEXT", "IMAGE", "VIDEO"].includes(format) ||
    ![
      "TEMPORARY",
      "UPLOADING",
      "PENDING",
      "READY",
      "REJECTED",
      "DELETED",
    ].includes(data.state as string)
  )
    return fail();
  for (const [field, maximum, nullable] of [
    ["filename", 180, false],
    ["caption", 500, true],
    ["alt", 300, true],
  ] as const) {
    const text = data[field];
    if (nullable && text === null) continue;
    if (
      typeof text !== "string" ||
      Array.from(text).length > maximum ||
      (field === "filename" && (!text || Buffer.byteLength(text, "utf8") > 720))
    )
      return fail();
  }
  const maximumBytes =
    format === "TEXT" ? 65536 : format === "VIDEO" ? 3145728 : 4194304;
  if (
    typeof data.expectedBytes !== "number" ||
    !Number.isInteger(data.expectedBytes) ||
    data.expectedBytes < 1 ||
    data.expectedBytes > maximumBytes ||
    typeof data.metadataVersion !== "number" ||
    !Number.isInteger(data.metadataVersion) ||
    data.metadataVersion < 0 ||
    data.metadataVersion > maximumVersion ||
    typeof data.expiresAt !== "string" ||
    !Number.isFinite(Date.parse(data.expiresAt)) ||
    new Date(data.expiresAt).toISOString() !== data.expiresAt
  )
    return fail();
  const serialized = JSON.stringify(success(data)),
    bytes = Buffer.byteLength(serialized, "utf8");
  if (bytes > METADATA_PROJECTION_BYTES) return fail();
  return Object.freeze({
    data: Object.freeze(data) as unknown as Readonly<AttachmentDraftStatus>,
    serialized,
    bytes,
  });
}
