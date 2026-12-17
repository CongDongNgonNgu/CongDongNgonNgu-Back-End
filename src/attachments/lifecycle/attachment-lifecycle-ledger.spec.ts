import type { PoolClient } from "pg";
import { AttachmentLifecycleLedger } from "./attachment-lifecycle-ledger";
const actor = "11111111-1111-4111-8111-111111111111",
  id = "22222222-2222-4222-8222-222222222222";
describe("opaque owner deletion failures", () => {
  it.each(["missing", "foreign", "malformed"] as const)(
    "normalizes %s attachment identifiers before granting owner deletion",
    async (scenario) => {
      const query = jest.fn(async (sql: string) => ({
        rows:
          scenario === "foreign" && sql.startsWith("SELECT * FROM attachments")
            ? [{ uploader_id: "33333333-3333-4333-8333-333333333333" }]
            : [],
        rowCount: 0,
      }));
      await expect(
        new AttachmentLifecycleLedger().deleteOwned(
          { query } as unknown as PoolClient,
          actor,
          scenario === "malformed" ? "invalid" : id,
        ),
      ).rejects.toMatchObject({ code: "ATTACHMENT_UNAVAILABLE", status: 404 });
    },
  );
});
import type { AttachmentQuotaLedger } from "../attachment-quota-ledger";

describe("retirement of original deferred media objects", () => {
  const owner = "33333333-3333-4333-8333-333333333333",
    source = "44444444-4444-4444-8444-444444444444",
    normalized = "55555555-5555-4555-8555-555555555555",
    thumbnail = "66666666-6666-4666-8666-666666666666",
    extra = "77777777-7777-4777-8777-777777777777";
  function fixture(format: "TEXT" | "IMAGE" | "VIDEO", objects: string[]) {
    const row = {
      id,
      uploader_id: actor,
      scope: "COMMUNITY",
      scope_id: actor,
      scope_generation: null,
      init_fingerprint: "x",
      format,
      state: "PENDING",
      lease_owner: owner,
      pending_slot_held: true,
    };
    const changeCapacity = jest.fn(async () => {}),
      quotas = { changeCapacity } as unknown as AttachmentQuotaLedger;
    const query = jest.fn(async (sql: string) => {
      let rows: any[] = [];
      if (
        sql.startsWith("SELECT * FROM attachments") ||
        sql.startsWith("SELECT *,expires_at")
      )
        rows = [row];
      else if (sql.startsWith("SELECT id FROM attachment_objects"))
        rows = objects.map((id) => ({ id }));
      else if (sql.startsWith("SELECT owner,attachment_id"))
        rows = [{ owner, attachment_id: id }];
      return {
        rows,
        rowCount: sql.startsWith("SELECT * FROM attachment_bindings")
          ? 0
          : rows.length || 1,
      };
    });
    return {
      query,
      changeCapacity,
      client: { query } as unknown as PoolClient,
      ledger: new AttachmentLifecycleLedger(quotas),
    };
  }
  it.each(["IMAGE", "VIDEO"] as const)(
    "retains exactly source/normalized/thumbnail from %s rejection for the original closure owner",
    async (format) => {
      const originals = [source, normalized, thumbnail],
        f = fixture(format, originals);
      await expect(
        f.ledger.rejectProcessing(
          f.client,
          id,
          owner,
          "PROCESSING_FAILED",
          originals,
        ),
      ).resolves.toBeUndefined();
      expect(
        f.query.mock.calls.some(([sql]) =>
          sql.startsWith(
            "UPDATE attachment_objects SET status='DELETE_PENDING'",
          ),
        ),
      ).toBe(true);
      expect(f.changeCapacity).toHaveBeenCalledWith(f.client, actor, {
        pendingDelta: -1,
      });
      expect(
        f.query.mock.calls.some(([sql]) =>
          sql.includes("INSERT INTO attachment_cleanup_jobs"),
        ),
      ).toBe(false);
      expect(
        f.query.mock.calls.some(
          ([sql]) =>
            sql.startsWith("UPDATE attachment_processing_lease") ||
            sql.includes("lease_owner=NULL"),
        ),
      ).toBe(false);
    },
  );
  it.each(["IMAGE", "VIDEO"] as const)(
    "rejects a fourth deferred object for %s before altering object retention",
    async (format) => {
      const originals = [source, normalized, thumbnail, extra],
        f = fixture(format, originals);
      await expect(
        f.ledger.rejectProcessing(
          f.client,
          id,
          owner,
          "PROCESSING_FAILED",
          originals,
        ),
      ).rejects.toThrow("ATTACHMENT_LIFECYCLE_CONFLICT");
      expect(f.changeCapacity).not.toHaveBeenCalled();
      expect(
        f.query.mock.calls.some(([sql]) =>
          sql.startsWith("UPDATE attachment_objects"),
        ),
      ).toBe(false);
    },
  );
  it("keeps TEXT at two originals and rejects a third", async () => {
    const allowed = fixture("TEXT", [source, normalized]);
    await expect(
      allowed.ledger.rejectProcessing(
        allowed.client,
        id,
        owner,
        "PROCESSING_FAILED",
        [source, normalized],
      ),
    ).resolves.toBeUndefined();
    const denied = fixture("TEXT", [source, normalized, thumbnail]);
    await expect(
      denied.ledger.rejectProcessing(
        denied.client,
        id,
        owner,
        "PROCESSING_FAILED",
        [source, normalized, thumbnail],
      ),
    ).rejects.toThrow("ATTACHMENT_LIFECYCLE_CONFLICT");
  });
  it("rejects an unlisted actual original object even when VIDEO count is within three", async () => {
    const f = fixture("VIDEO", [extra]);
    await expect(
      f.ledger.rejectProcessing(f.client, id, owner, "PROCESSING_FAILED", [
        source,
        normalized,
        thumbnail,
      ]),
    ).rejects.toThrow("ATTACHMENT_LIFECYCLE_CONFLICT");
    expect(f.changeCapacity).not.toHaveBeenCalled();
  });
});
