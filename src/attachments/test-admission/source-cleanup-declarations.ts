import type { FixtureInventory } from "./fixture-inventory";
import type { OperationDeclaration } from "./operation-declarations";
export interface SourceCleanupDeclaration {
  readonly key: string;
  readonly sourceOperationKey: string;
  readonly retirementOperationKey?: string;
  readonly attachmentId: string;
  readonly objectId: string;
  readonly jobSlotKey: string;
}
export interface NormalizedCleanupDeclaration {
  readonly key: string;
  readonly creatorOperationKey: string;
  readonly attachmentId: string;
  readonly objectId: string;
  readonly jobSlotKey: string;
}
const fail = (): never => {
  throw Error("TEST_ADMISSION_SOURCE_CLEANUP");
};
function records(
  value: unknown,
  names: string[],
  optional: string[] = [],
): Record<string, string>[] {
  if (
    !Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Array.prototype ||
    value.length > 4 ||
    Reflect.ownKeys(value).length !== value.length + 1
  )
    return fail();
  return Array.from({ length: value.length }, (_, i) => {
    const item = Object.getOwnPropertyDescriptor(value, String(i));
    if (!item || !item.enumerable || !("value" in item)) return fail();
    const raw = item.value;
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
    const out: Record<string, string> = Object.create(null);
    for (const k of keys as string[]) {
      const d = Object.getOwnPropertyDescriptor(raw, k);
      if (!d || !d.enumerable || !("value" in d) || typeof d.value !== "string")
        return fail();
      out[k] = d.value;
    }
    return out;
  });
}
const key = (v: string) => /^[a-z0-9][a-z0-9._-]{0,79}$/.test(v);
const uuid = (v: string) =>
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(
    v,
  );
function common(
  r: Record<string, string>,
  creator: string,
  inventory: FixtureInventory,
  operations: readonly OperationDeclaration[],
) {
  if (
    ![r.key, r[creator], r.jobSlotKey].every(key) ||
    ![r.attachmentId, r.objectId].every(uuid) ||
    !inventory.attachments.some((a) => a.id === r.attachmentId) ||
    operations.some((o) => o.key === r.key || o.slotKeys.includes(r.jobSlotKey))
  )
    return fail();
}
function configuredFinalizer(
  k: string,
  attachmentId: string,
  inventory: FixtureInventory,
  operations: readonly OperationDeclaration[],
) {
  const op = operations.find((o) => o.key === k);
  if (
    !op ||
    !key(k) ||
    op.kind !== "FINALIZE" ||
    op.attachmentId !== attachmentId ||
    (op.attemptKeys.length !== 1 && op.producerAttemptKey === undefined) ||
    (op.producerAttemptKey !== undefined &&
      (!op.attemptKeys.includes(op.producerAttemptKey) ||
        op.attemptKeys.length < 2 ||
        !op.statusCharges)) ||
    op.charges.processingAttempts !== 1 ||
    !["TEXT", "IMAGE", "VIDEO"].includes(
      inventory.attachments.find((a) => a.id === attachmentId)?.initiation
        .format ?? "",
    )
  )
    return fail();
}
/** Declaration links only. No process proof, allocation, cleanup or provider grant. */
export function validateSourceCleanupDeclarations(
  value: unknown,
  inventory: FixtureInventory,
  operations: readonly OperationDeclaration[],
): readonly SourceCleanupDeclaration[] {
  try {
    const used = new Set<string>();
    const out = records(
      value,
      ["key", "sourceOperationKey", "attachmentId", "objectId", "jobSlotKey"],
      ["retirementOperationKey"],
    ).map((r) => {
      common(r, "sourceOperationKey", inventory, operations);
      const op = operations.find((o) => o.key === r.sourceOperationKey);
      if (
        !op ||
        op.kind !== "UPLOAD" ||
        (op.case !== "COMPLETE" &&
          !(
            op.case === "INTERRUPTED" &&
            inventory.attachments.find((a) => a.id === op.attachmentId)
              ?.initiation.format === "TEXT" &&
            op.assertion === "EXPECTED_DENIAL" &&
            op.attemptKeys.length === 1 &&
            op.creatorAttemptKey === undefined
          )) ||
        (op.attemptKeys.length !== 1 && op.creatorAttemptKey === undefined) ||
        op.attachmentId !== r.attachmentId
      )
        return fail();
      if ("retirementOperationKey" in r)
        configuredFinalizer(
          r.retirementOperationKey,
          r.attachmentId,
          inventory,
          operations,
        );
      for (const v of [
        r.key,
        r.sourceOperationKey,
        r.objectId,
        r.jobSlotKey,
        ...("retirementOperationKey" in r ? [r.retirementOperationKey] : []),
      ]) {
        if (used.has(v)) return fail();
        used.add(v);
      }
      return Object.freeze({ ...r }) as unknown as SourceCleanupDeclaration;
    });
    return Object.freeze(
      out.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)),
    );
  } catch {
    return fail();
  }
}
export function validateNormalizedCleanupDeclarations(
  value: unknown,
  inventory: FixtureInventory,
  operations: readonly OperationDeclaration[],
  sources: readonly SourceCleanupDeclaration[],
): readonly NormalizedCleanupDeclaration[] {
  try {
    const used = new Set(
      sources.flatMap((s) => [s.key, s.objectId, s.jobSlotKey]),
    );
    const creators = new Set<string>();
    const out = records(value, [
      "key",
      "creatorOperationKey",
      "attachmentId",
      "objectId",
      "jobSlotKey",
    ]).map((r) => {
      common(r, "creatorOperationKey", inventory, operations);
      configuredFinalizer(
        r.creatorOperationKey,
        r.attachmentId,
        inventory,
        operations,
      );
      if (
        creators.has(r.creatorOperationKey) ||
        sources.filter(
          (s) =>
            s.retirementOperationKey === r.creatorOperationKey &&
            s.attachmentId === r.attachmentId,
        ).length !== 1
      )
        return fail();
      creators.add(r.creatorOperationKey);
      for (const v of [r.key, r.objectId, r.jobSlotKey]) {
        if (used.has(v)) return fail();
        used.add(v);
      }
      return Object.freeze({ ...r }) as unknown as NormalizedCleanupDeclaration;
    });
    if (
      sources.some(
        (s) =>
          s.retirementOperationKey && !creators.has(s.retirementOperationKey),
      )
    )
      return fail();
    return Object.freeze(
      out.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)),
    );
  } catch {
    return fail();
  }
}

/** Closed IMAGE/VIDEO thumbnail declaration links, not an allocation/cleanup grant. */
export function validateThumbnailCleanupDeclarations(
  value: unknown,
  inventory: FixtureInventory,
  operations: readonly OperationDeclaration[],
  sources: readonly SourceCleanupDeclaration[],
  normalized: readonly NormalizedCleanupDeclaration[],
): readonly NormalizedCleanupDeclaration[] {
  try {
    const used = new Set(
        [...sources, ...normalized].flatMap((e) => [
          e.key,
          e.objectId,
          e.jobSlotKey,
        ]),
      ),
      creators = new Set<string>();
    const out = records(value, [
      "key",
      "creatorOperationKey",
      "attachmentId",
      "objectId",
      "jobSlotKey",
    ]).map((r) => {
      common(r, "creatorOperationKey", inventory, operations);
      configuredFinalizer(
        r.creatorOperationKey,
        r.attachmentId,
        inventory,
        operations,
      );
      if (
        !["IMAGE", "VIDEO"].includes(inventory.attachments.find((a) => a.id === r.attachmentId)?.initiation.format ?? "") ||
        creators.has(r.creatorOperationKey) ||
        normalized.filter(
          (n) =>
            n.creatorOperationKey === r.creatorOperationKey &&
            n.attachmentId === r.attachmentId,
        ).length !== 1
      )
        return fail();
      creators.add(r.creatorOperationKey);
      for (const k of [r.key, r.objectId, r.jobSlotKey]) {
        if (used.has(k)) return fail();
        used.add(k);
      }
      return Object.freeze({ ...r }) as unknown as NormalizedCleanupDeclaration;
    });
    if (
      normalized.some(
        (n) =>
          ["IMAGE", "VIDEO"].includes(inventory.attachments.find((a) => a.id === n.attachmentId)?.initiation.format ?? "") && !creators.has(n.creatorOperationKey),
      )
    )
      return fail();
    return Object.freeze(
      out.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)),
    );
  } catch {
    return fail();
  }
}
