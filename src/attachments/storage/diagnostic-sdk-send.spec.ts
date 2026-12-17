import { S3Client } from "@aws-sdk/client-s3";
const mockSend = jest.fn();
jest.mock("@aws-sdk/client-s3", () => {
  const actual = jest.requireActual("@aws-sdk/client-s3");
  return {
    ...actual,
    S3Client: class {
      send(...args: unknown[]) {
        return mockSend(...args);
      }
      destroy() {}
    },
  };
});
import { createDiagnosticR2AttachmentStorage } from "./diagnostic-r2-storage";
const config = {
  endpoint: "https://4f351f7ca844a641384440a09b1b2ba0.r2.cloudflarestorage.com",
  bucket: "congdongngonngu",
  accessKeyId: "PRIVATE_KEY",
  secretAccessKey: "PRIVATE_SECRET",
};
const locator = {
  attachmentId: "11111111-1111-4111-8111-111111111111",
  attemptId: "22222222-2222-4222-8222-222222222222",
  objectId: "33333333-3333-4333-8333-333333333333",
  kind: "source" as const,
};
it("observes actual captured SDK dispatch after full settlement, and never consults a later replaced send", async () => {
  mockSend.mockResolvedValue({
    ContentLength: 1,
    ETag: '"version"',
    Metadata: {
      "attachment-id": locator.attachmentId,
      "attempt-id": locator.attemptId,
      "object-id": locator.objectId,
      kind: "source",
      sha256: "a".repeat(64),
    },
  });
  const a = createDiagnosticR2AttachmentStorage(config),
    b = createDiagnosticR2AttachmentStorage(config),
    original = S3Client.prototype.send;
  try {
    (S3Client.prototype as any).send = () => {
      throw Error("REPLACED_SECRET");
    };
    const before = a.observation.snapshot();
    expect(await a.storage.head(locator)).toMatchObject({ sizeBytes: 1 });
    expect(before.sdk.total).toBe(0);
    expect(a.observation.snapshot()).toMatchObject({
      sdk: { total: 1, head: 1 },
      operations: { pendingTasks: 0 },
    });
    expect(b.observation.snapshot().sdk.total).toBe(0);
    expect(JSON.stringify(a.observation.snapshot())).not.toMatch(
      /PRIVATE|version|attachment-id/,
    );
  } finally {
    S3Client.prototype.send = original;
    a.observation.sealAndAbort();
    b.observation.sealAndAbort();
  }
  const receipt = await a.observation.observeOriginalSettlement();
  expect(a.observation.inspectReceipt(receipt)).toBe(
    "KNOWN_R2_SDK_AND_TRANSPORT_TASKS_CLOSED",
  );
  expect(() => b.observation.inspectReceipt(receipt)).toThrow();
});
