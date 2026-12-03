import { success } from "../../common/http/api-response";
import {
  metadataProjectionEnvelope,
  METADATA_PROJECTION_BYTES,
} from "./controlled-metadata-projection";
const dto = () => ({
  id: "11111111-1111-4111-8111-111111111111",
  state: "READY",
  format: "IMAGE",
  expectedBytes: 4194304,
  filename: "source.png",
  caption: "",
  alt: "",
  metadataVersion: 0,
  expiresAt: "2026-12-03T00:00:00.000Z",
});
it("checks the exact ApiSuccess serialization while preserving Unicode, escaping and nullable projected captions", () => {
  const input = {
    ...dto(),
    filename: "😀".repeat(176) + ".png",
    caption: '"\\\t😀'.repeat(125),
    alt: null,
  };
  const result = metadataProjectionEnvelope(input, input.id, "IMAGE");
  expect(result.serialized).toBe(JSON.stringify(success(input)));
  expect(JSON.parse(result.serialized).data).toEqual(input);
  expect(result.bytes).toBe(Buffer.byteLength(result.serialized, "utf8"));
  expect(result.bytes).toBeLessThanOrEqual(METADATA_PROJECTION_BYTES);
  expect(Object.isFrozen(result.data)).toBe(true);
});
it("derives a fixed output ceiling from the longest frozen schema fields and actual envelope, not a manifest egress budget", () => {
  const longest = {
    ...dto(),
    state: "UPLOADING",
    filename: "\0".repeat(180),
    caption: "\0".repeat(500),
    alt: "\0".repeat(300),
    metadataVersion: Number(9223372036854775807n),
    expiresAt: "+275760-09-13T00:00:00.000Z",
  };
  const result = metadataProjectionEnvelope(longest, longest.id, "IMAGE");
  expect(result.bytes).toBe(METADATA_PROJECTION_BYTES);
  expect(() =>
    metadataProjectionEnvelope(
      { ...longest, caption: "\0".repeat(501) },
      longest.id,
      "IMAGE",
    ),
  ).toThrow();
});
it("rejects getter/prototype/foreign/extra-field projections without invoking callbacks", () => {
  const input = dto();
  let reads = 0;
  const getter = Object.defineProperty({ ...input }, "caption", {
    enumerable: true,
    get() {
      reads++;
      return "secret";
    },
  });
  for (const value of [
    getter,
    Object.create(input),
    { ...input, providerKey: "secret" },
    { ...input, id: "22222222-2222-4222-8222-222222222222" },
    { ...input, format: "VIDEO" },
  ])
    expect(() =>
      metadataProjectionEnvelope(value, input.id, "IMAGE"),
    ).toThrow();
  expect(reads).toBe(0);
});
