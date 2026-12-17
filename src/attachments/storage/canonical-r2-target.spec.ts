import { isCanonicalAttachmentR2Target } from "./canonical-r2-target";
const origin =
  "https://4f351f7ca844a641384440a09b1b2ba0.r2.cloudflarestorage.com";
it.each([
  [origin, "congdongngonngu"],
  [origin + "/", "congdongngonngu"],
  [origin + ":443", "congdongngonngu"],
  [origin + "/foreign", "congdongngonngu"],
  [origin + "?q=1", "congdongngonngu"],
  [origin + "#x", "congdongngonngu"],
  [origin, "other"],
  [
    "https://00000000000000000000000000000000.r2.cloudflarestorage.com",
    "congdongngonngu",
  ],
  [origin.replace("https://", "https://u:p@"), "congdongngonngu"],
])(
  "preserves the exact existing runtime target predicate (%s,%s)",
  (value, bucket) => {
    const endpoint = new URL(value);
    const previous = !(
      endpoint.origin !== origin ||
      endpoint.pathname !== "/" ||
      endpoint.search ||
      endpoint.hash ||
      endpoint.username ||
      endpoint.password ||
      bucket !== "congdongngonngu"
    );
    expect(isCanonicalAttachmentR2Target(endpoint, bucket)).toBe(previous);
  },
);
