import type {
  RunSlot,
  CanonicalCleanupPreparation,
  BindingPreparation,
} from "./run-ledger";
const fail = (): never => {
  throw Error("TEST_ADMISSION_LEDGER");
};
const key = (v: unknown): v is string =>
  typeof v === "string" && /^[a-z0-9][a-z0-9._-]{0,79}$/.test(v);
const uuid = (v: unknown): v is string =>
  typeof v === "string" &&
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(
    v,
  );
function closed(raw: unknown, names: string[], optional: string[] = []) {
  if (
    !raw ||
    typeof raw !== "object" ||
    Array.isArray(raw) ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(raw))
  )
    return fail();
  const keys = Reflect.ownKeys(raw);
  if (
    names.some((k) => !keys.includes(k)) ||
    keys.some(
      (k) => typeof k !== "string" || ![...names, ...optional].includes(k),
    )
  )
    return fail();
  const out: Record<string, unknown> = Object.create(null);
  for (const k of keys as string[]) {
    const d = Object.getOwnPropertyDescriptor(raw, k);
    if (!d || !d.enumerable || !("value" in d)) return fail();
    out[k] = d.value;
  }
  return out;
}
/** Closed compatibility normalization only. No process truth or cleanup grant. */
export function parseCleanupPreparation(
  value: unknown,
  slots: RunSlot[],
): CanonicalCleanupPreparation[] {
  if (
    !Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Array.prototype ||
    value.length > 8 ||
    Reflect.ownKeys(value).length !== value.length + 1
  )
    return fail();
  const seen = new Set<string>(),
    out: CanonicalCleanupPreparation[] = [];
  for (let i = 0; i < value.length; i++) {
    const item = Object.getOwnPropertyDescriptor(value, String(i));
    if (!item || !item.enumerable || !("value" in item)) return fail();
    const raw = item.value,
      kindDescriptor =
        raw && typeof raw === "object"
          ? Object.getOwnPropertyDescriptor(raw, "kind")
          : undefined;
    let r: Record<string, unknown>;
    const base = [
      "key",
      "attachmentId",
      "objectId",
      "attemptId",
      "claimId",
      "supervisionId",
      "jobSlotKey",
    ];
    if (!kindDescriptor) {
      const legacy = closed(raw, [
        ...base,
        "sourceOperationKey",
        "sha256",
        "byteCount",
      ]);
      r = {
        ...legacy,
        kind: "SOURCE",
        creatorOperationKey: legacy.sourceOperationKey,
      };
      delete r.sourceOperationKey;
    } else {
      if (!kindDescriptor.enumerable || !("value" in kindDescriptor))
        return fail();
      if (kindDescriptor.value === "SOURCE")
        r = closed(
          raw,
          [...base, "kind", "creatorOperationKey", "sha256", "byteCount"],
          ["retirementOperationKey"],
        );
      else if (kindDescriptor.value === "NORMALIZED")
        r = closed(raw, [...base, "kind", "format", "creatorOperationKey"]);
      else return fail();
    }
    if (
      ![r.key, r.creatorOperationKey, r.jobSlotKey].every(key) ||
      ![
        r.attachmentId,
        r.objectId,
        r.attemptId,
        r.claimId,
        r.supervisionId,
      ].every(uuid)
    )
      return fail();
    if (r.kind === "SOURCE") {
      if (
        typeof r.sha256 !== "string" ||
        !/^[a-f0-9]{64}$/.test(r.sha256) ||
        !Number.isSafeInteger(r.byteCount) ||
        Number(r.byteCount) < 1 ||
        Number(r.byteCount) > 4194304 ||
        ("retirementOperationKey" in r && !key(r.retirementOperationKey))
      )
        return fail();
    } else if (r.format !== "TEXT") return fail();
    const slot = slots.find((s) => s.key === r.jobSlotKey);
    if (
      !slot ||
      slot.role !== "CLEANUP_JOB" ||
      slot.operationKey !== r.key ||
      slot.attachmentId !== r.attachmentId
    )
      return fail();
    for (const v of [r.key, r.creatorOperationKey, r.objectId, r.jobSlotKey]) {
      if (seen.has(String(v))) return fail();
      seen.add(String(v));
    }
    out.push(r as unknown as CanonicalCleanupPreparation);
  }
  if (
    out.filter((e) => e.kind === "SOURCE").length > 4 ||
    out.filter((e) => e.kind === "NORMALIZED").length > 4
  )
    return fail();
  return out.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}
export function validateCleanupPreparation(
  entries: CanonicalCleanupPreparation[],
  bindings: BindingPreparation | undefined,
  slots: RunSlot[],
  controlled: boolean,
): void {
  for (const e of entries) {
    const op = bindings?.operations.find(
        (o) => o.key === e.creatorOperationKey,
      ),
      mapped = slots.filter((s) => s.operationKey === e.creatorOperationKey),
      source = e.kind === "SOURCE",
      roles = source
        ? [
            "UPLOAD_OWNER",
            "SOURCE_OBJECT",
            "SOURCE_ATTEMPT",
            "PUT_CLAIM",
            "PUT_SUPERVISION",
          ]
        : [
            "PROCESSING_OWNER",
            "NORMALIZED_OBJECT",
            "DERIVATIVE_ATTEMPT",
            "PUT_CLAIM",
            "PUT_SUPERVISION",
          ];
    if (
      !controlled ||
      !op ||
      op.attachmentId !== e.attachmentId ||
      op.processingAttempts !== (source ? 0 : 1) ||
      (source && op.ingressBytes < e.byteCount) ||
      (!source && op.ingressBytes !== 0) ||
      mapped.length !== 5 ||
      roles.some((r) => mapped.filter((s) => s.role === r).length !== 1) ||
      mapped.find(
        (s) => s.role === (source ? "SOURCE_OBJECT" : "NORMALIZED_OBJECT"),
      )?.id !== e.objectId ||
      mapped.find(
        (s) => s.role === (source ? "SOURCE_ATTEMPT" : "DERIVATIVE_ATTEMPT"),
      )?.id !== e.attemptId ||
      mapped.find((s) => s.role === "PUT_CLAIM")?.id !== e.claimId ||
      mapped.find((s) => s.role === "PUT_SUPERVISION")?.id !==
        e.supervisionId ||
      bindings!.operations.some((o) => o.key === e.key)
    )
      return fail();
    if (source && e.retirementOperationKey) {
      if (
        entries.filter(
          (n) =>
            n.kind === "NORMALIZED" &&
            n.creatorOperationKey === e.retirementOperationKey &&
            n.attachmentId === e.attachmentId,
        ).length !== 1
      )
        return fail();
    }
    if (
      !source &&
      entries.filter(
        (n) =>
          n.kind === "SOURCE" &&
          n.retirementOperationKey === e.creatorOperationKey &&
          n.attachmentId === e.attachmentId,
      ).length !== 1
    )
      return fail();
  }
}
