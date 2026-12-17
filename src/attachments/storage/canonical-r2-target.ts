/** Pure existing target predicate; location matching is not an ACL/credential attestation. */
export function isCanonicalAttachmentR2Target(
  endpoint: URL,
  bucket: unknown,
): bucket is string {
  return (
    endpoint.origin ===
      "https://4f351f7ca844a641384440a09b1b2ba0.r2.cloudflarestorage.com" &&
    endpoint.pathname === "/" &&
    !endpoint.search &&
    !endpoint.hash &&
    !endpoint.username &&
    !endpoint.password &&
    bucket === "congdongngonngu"
  );
}
