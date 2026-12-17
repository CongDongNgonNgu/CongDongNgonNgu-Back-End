import { AttachmentInitiationUnavailable as Leaf } from "./attachment-initiation-error";
import { AttachmentInitiationUnavailable as Compatibility } from "./attachment-initiation-repository";
it("preserves the exact original unavailable constructor through the repository compatibility export", () => {
  expect(Leaf).toBe(Compatibility);
  const error = new Leaf();
  expect(error).toBeInstanceOf(Compatibility);
  expect(error).toMatchObject({
    code: "ATTACHMENTS_UNAVAILABLE",
    status: 503,
    message: "Attachments unavailable",
  });
});
