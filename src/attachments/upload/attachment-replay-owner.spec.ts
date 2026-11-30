import { randomUUID } from "node:crypto";
import { AttachmentUploadLedger } from "./attachment-upload-ledger";
function fixture() {
  const ledger = new AttachmentUploadLedger(),
    id = randomUUID(),
    actor = randomUUID();
  const query = jest.fn(async (sql: string, _values?: unknown[]) =>
    sql.includes("SELECT byte_count")
      ? {
          rows: [
            {
              byte_count: "3",
              put_claim: randomUUID(),
              put_settled_at: new Date(),
              put_uncertain: false,
              etag: '"settled"',
              sha256: "a".repeat(64),
            },
          ],
          rowCount: 1,
        }
      : { rows: [], rowCount: 0 },
  );
  const internals = ledger as any;
  internals.locked = jest.fn(async () => ({
    id,
    state: "PENDING",
    source_object_id: randomUUID(),
    upload_slot_held: false,
    expected_bytes: "3",
  }));
  internals.quotas.changeCapacity = jest.fn(async () => {});
  return { ledger, id, actor, query, internals };
}
it("uses the exact planned REPLAY_OWNER without UUID fallback for controlled intake", async () => {
  const f = fixture(),
    owner = randomUUID();
  const result = await (f.ledger.beginReplay as any)(
    { query: f.query },
    f.actor,
    f.id,
    { owner },
  );
  expect(result).toEqual({ attachmentId: f.id, owner, expectedBytes: 3 });
  expect(f.query).toHaveBeenCalledWith(
    expect.stringContaining("INSERT INTO attachment_upload_replay_leases"),
    [f.id, owner, expect.any(Number)],
  );
  expect(f.internals.quotas.changeCapacity).toHaveBeenCalledTimes(1);
});
it("preserves ordinary random replay ownership when the optional planned argument is omitted", async () => {
  const f = fixture();
  const result = await f.ledger.beginReplay(
    { query: f.query } as any,
    f.actor,
    f.id,
  );
  expect(result.owner).toMatch(/^[a-f0-9]{8}-/);
});
it.each([
  undefined,
  null,
  {},
  { owner: undefined },
  { owner: "invalid" },
  { owner: randomUUID(), extra: true },
])(
  "rejects explicit malformed planned replay owner before any SQL/capacity: %p",
  async (planned) => {
    const f = fixture();
    await expect(
      (f.ledger.beginReplay as any)({ query: f.query }, f.actor, f.id, planned),
    ).rejects.toThrow();
    expect(f.query).not.toHaveBeenCalled();
    expect(f.internals.locked).not.toHaveBeenCalled();
    expect(f.internals.quotas.changeCapacity).not.toHaveBeenCalled();
  },
);
it("does not evaluate a planned-owner getter", async () => {
  const f = fixture(),
    get = jest.fn(() => randomUUID()),
    plan = {};
  Object.defineProperty(plan, "owner", { enumerable: true, get });
  await expect(
    (f.ledger.beginReplay as any)({ query: f.query }, f.actor, f.id, plan),
  ).rejects.toThrow();
  expect(get).not.toHaveBeenCalled();
  expect(f.query).not.toHaveBeenCalled();
});
