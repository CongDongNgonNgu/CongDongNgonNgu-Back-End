/** Pure shared error identity; no service/runtime imports. */
export class AttachmentInitiationUnavailable extends Error {
  readonly code = "ATTACHMENTS_UNAVAILABLE";
  readonly status = 503;
  constructor() {
    super("Attachments unavailable");
  }
}
