import { resolve } from "node:path";
import * as native from "./native-source-observer";
import * as admission from "./time-version-admission";
const config = () => ({ processorsDirectory: resolve("/owned/processors"), brokerDirectory: resolve("/owned/brokers"), brokerSha256: "a".repeat(64) });
it("exports fixed thumbnail commands and full original ten-command admission", () => {
  for (const name of ["createThumbnailObserver", "createThumbnailDecodeObserver"]) expect(typeof (native as any)[name]).toBe("function");
  expect(typeof (admission as any).createVideoNativeChecksAdmission).toBe("function");
});
it.each(["createThumbnailObserver", "createThumbnailDecodeObserver"])("rejects invented/caller copied artifact authority before native dispatch: %s", name => {
  const factory = (native as any)[name]; expect(typeof factory).toBe("function");
  const artifact = { normalized: Buffer.from("fake"), thumbnail: Buffer.from("fake"), normalizedSha256: "b".repeat(64), thumbnailSha256: "b".repeat(64) };
  expect(() => factory({ ...config(), [name === "createThumbnailObserver" ? "normalization" : "thumbnail"]: artifact })).toThrow();
});
