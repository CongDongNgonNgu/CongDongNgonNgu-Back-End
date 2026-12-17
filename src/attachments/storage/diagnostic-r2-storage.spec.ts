import { createDiagnosticR2AttachmentStorage } from "./diagnostic-r2-storage";
import { createOwnedSdkHttpTransport } from "./owned-sdk-http-transport";
const configuration = {
  endpoint: "https://4f351f7ca844a641384440a09b1b2ba0.r2.cloudflarestorage.com",
  bucket: "congdongngonngu",
  accessKeyId: "fixture-key",
  secretAccessKey: "fixture-secret",
};
it("pairs only its genuine SDK/storage operation observer with its original transport owner", async () => {
  const a = createDiagnosticR2AttachmentStorage(configuration),
    b = createDiagnosticR2AttachmentStorage(configuration);
  a.observation.sealAndAbort();
  b.observation.sealAndAbort();
  const receipt = await a.observation.observeOriginalSettlement();
  expect(a.observation.inspectReceipt(receipt)).toBe(
    "KNOWN_R2_SDK_AND_TRANSPORT_TASKS_CLOSED",
  );
  expect(() => b.observation.inspectReceipt(receipt)).toThrow();
  expect(() => a.observation.inspectReceipt({ ...receipt })).toThrow();
  const internal = createOwnedSdkHttpTransport("https://localhost");
  internal.observation.sealAndAbort();
  const loopbackReceipt =
    await internal.observation.observeOriginalSettlement();
  expect(() => a.observation.inspectReceipt(loopbackReceipt as any)).toThrow();
});
it("rejects foreign account/bucket/extra transport and accessor configuration without executing accessors", () => {
  let reads = 0;
  for (const config of [
    {
      ...configuration,
      endpoint:
        "https://00000000000000000000000000000000.r2.cloudflarestorage.com",
    },
    { ...configuration, bucket: "other" },
    { ...configuration, transport: {} },
    {
      ...configuration,
      get accessKeyId() {
        reads++;
        return "bad";
      },
    },
  ])
    expect(() => createDiagnosticR2AttachmentStorage(config as any)).toThrow();
  expect(reads).toBe(0);
});

it("rejects unsafe process TLS before constructing any diagnostic transport", () => {
  const previous = process.env.NODE_TLS_REJECT_UNAUTHORIZED;
  try {
    process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";
    expect(() => createDiagnosticR2AttachmentStorage(configuration)).toThrow();
    expect(() => createOwnedSdkHttpTransport("https://localhost")).toThrow();
  } finally {
    if (previous === undefined) delete process.env.NODE_TLS_REJECT_UNAUTHORIZED;
    else process.env.NODE_TLS_REJECT_UNAUTHORIZED = previous;
  }
});
