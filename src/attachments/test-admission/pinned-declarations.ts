import type {VpsTestIdentity} from './diagnostic-runtime-identity';
import { captureColdInputs } from "./cold-inputs";
import {
  validateSourceCleanupDeclarations,
  validateThumbnailCleanupDeclarations,
  validateNormalizedCleanupDeclarations,
  type NormalizedCleanupDeclaration,
  type SourceCleanupDeclaration,
} from "./source-cleanup-declarations";
import {
  validatePinnedLiteral,
  validateColdPinnedLiteral,
  type ColdActivationInputs,
  type ColdPinnedLiteral,
  validateEnvelopeValue,
  type ActivationInputs,
  type ActivationEnvelope,
} from "./guard";
import {
  validateFixtureInventory,
  type FixtureInventory,
} from "./fixture-inventory";
import {
  validateOperationDeclarations,
  type OperationDeclaration,
} from "./operation-declarations";
import {
  validateAllocationReferences,
  type AllocationReferences,
} from "./allocation-references";
import {
  validateObjectIdentities,
  type ObjectIdentityTuple,
} from "./object-identities";
import { type RequestCatalogue } from "./request-catalogue";
import { compileConservativeReadCatalogue } from "./read-ceilings";

export type StructuralPinnedDeclarations = Omit<
  PinnedDeclarations,
  "deploymentId"
>;
export interface PinnedDeclarations {
  readonly runtimeIdentity?:Readonly<VpsTestIdentity>;
  readonly sourceSha: string;
  readonly deploymentId: string;
  readonly manifestSha256: string;
  readonly envelope: ActivationEnvelope;
  readonly inventory: FixtureInventory;
  readonly operations: readonly OperationDeclaration[];
  readonly allocations: AllocationReferences;
  readonly objectIdentities: readonly ObjectIdentityTuple[];
  readonly catalogue: RequestCatalogue;
  readonly internalCleanup?: readonly SourceCleanupDeclaration[];
  readonly normalizedCleanup?: readonly NormalizedCleanupDeclaration[];
  readonly thumbnailCleanup?: readonly NormalizedCleanupDeclaration[];
}
const fields = [
  "schema",
  "envelope",
  "inventory",
  "operations",
  "allocationSlots",
  "objectIdentities",
] as const;
const fail = (): never => {
  throw Error("TEST_ADMISSION_DECLARATIONS");
};
function root(
  value: unknown,
): Record<
  | (typeof fields)[number]
  | "internalCleanup"
  | "normalizedCleanup"
  | "thumbnailCleanup",
  unknown
> {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(value))
  )
    return fail();
  const keys = Reflect.ownKeys(value);
  if (
    keys.length < fields.length ||
    keys.length > fields.length + 3 ||
    keys.some(
      (key) =>
        typeof key !== "string" ||
        (!fields.includes(key as (typeof fields)[number]) &&
          key !== "internalCleanup" &&
          key !== "normalizedCleanup" &&
          key !== "thumbnailCleanup"),
    )
  )
    return fail();
  const result = Object.create(null) as Record<
    (typeof fields)[number],
    unknown
  >;
  for (const key of fields) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !descriptor.enumerable || !("value" in descriptor))
      return fail();
    result[key] = descriptor.value;
  }
  if (result.schema !== 1) return fail();
  const internal = Object.getOwnPropertyDescriptor(value, "internalCleanup");
  if (internal && (!internal.enumerable || !("value" in internal)))
    return fail();
  const normalized = Object.getOwnPropertyDescriptor(
    value,
    "normalizedCleanup",
  );
  if (normalized && (!normalized.enumerable || !("value" in normalized)))
    return fail();
  const thumbnail = Object.getOwnPropertyDescriptor(value, "thumbnailCleanup");
  if (thumbnail && (!thumbnail.enumerable || !("value" in thumbnail)))
    return fail();
  return {
    ...result,
    thumbnailCleanup: thumbnail === undefined ? [] : thumbnail.value,
    normalizedCleanup: normalized === undefined ? [] : normalized.value,
    internalCleanup: internal === undefined ? [] : internal.value,
  };
}
/** Pure declarations for complete planned source/derivative identities.
 * All sections come from one identity-checked literal.
 * Read declarations must cover frozen full derivative caps, including HEAD/ranges.
 * No independently supplied snapshots are accepted. This is not a complete
 * executable manifest or proof of actual object/HEAD bytes, role cardinality,
 * attempt/allocation compatibility, internal cleanup, provider/source provenance,
 * boot activation or request authority. No ledger preparation, I/O or runtime
 * wiring. Legacy envelope-only guard behavior remains unchanged. */
export function validatePinnedDeclarations(
  options?: ActivationInputs,
): PinnedDeclarations | null {
  try {
    const pinned = validatePinnedLiteral(options);
    if (pinned === null) return null;
    const declarations = validateStructure(pinned);
    return Object.freeze({
      ...declarations,
      deploymentId: pinned.deploymentId,
    });
  } catch {
    return fail();
  }
}

function validateStructure(
  pinned: Pick<
    ColdPinnedLiteral,
    "sourceSha" | "manifestSha256" | "nowMs" | "value" | "runtimeIdentity"
  >,
): StructuralPinnedDeclarations {
  const raw = root(pinned.value);
  const envelope = validateEnvelopeValue(raw.envelope, pinned.nowMs);
  const inventory = validateFixtureInventory(raw.inventory, envelope);
  const operations = validateOperationDeclarations(
    raw.operations,
    inventory,
    envelope,
  );
  const internalCleanup = validateSourceCleanupDeclarations(
    raw.internalCleanup,
    inventory,
    operations,
  );
  const normalizedCleanup = validateNormalizedCleanupDeclarations(
    raw.normalizedCleanup,
    inventory,
    operations,
    internalCleanup,
  );
  const thumbnailCleanup = validateThumbnailCleanupDeclarations(
    raw.thumbnailCleanup,
    inventory,
    operations,
    internalCleanup,
    normalizedCleanup,
  );
  const refs = operations.map((operation) => ({
    operationKey: operation.key,
    attachmentId: operation.attachmentId,
    slotKeys: operation.slotKeys,
  }));
  const allocations = validateAllocationReferences(
    raw.allocationSlots,
    inventory,
    envelope,
    [
      ...refs,
      ...[...internalCleanup, ...normalizedCleanup, ...thumbnailCleanup].map(
        (e) => ({
          operationKey: e.key,
          attachmentId: e.attachmentId,
          slotKeys: [e.jobSlotKey],
        }),
      ),
    ],
  );
  const objectIdentities = validateObjectIdentities(
    raw.objectIdentities,
    inventory,
    allocations,
  );
  for (const entry of internalCleanup) {
    const object = objectIdentities.find(
        (o) =>
          o.variant === "source" &&
          o.operationKey === entry.sourceOperationKey &&
          o.attachmentId === entry.attachmentId,
      ),
      slot = allocations.slots.find((s) => s.key === entry.jobSlotKey);
    if (
      !object ||
      object.objectId !== entry.objectId ||
      !slot ||
      slot.role !== "CLEANUP_JOB" ||
      slot.operationKey !== entry.key ||
      slot.attachmentId !== entry.attachmentId
    )
      return fail();
  }
  for (const e of [...normalizedCleanup, ...thumbnailCleanup]) {
    const object = objectIdentities.find(
        (o) =>
          o.variant ===
            (thumbnailCleanup.includes(e) ? "thumbnail" : "normalized") &&
          o.operationKey === e.creatorOperationKey &&
          o.attachmentId === e.attachmentId,
      ),
      slot = allocations.slots.find((s) => s.key === e.jobSlotKey);
    if (
      !object ||
      object.objectId !== e.objectId ||
      !slot ||
      slot.role !== "CLEANUP_JOB" ||
      slot.operationKey !== e.key ||
      slot.attachmentId !== e.attachmentId
    )
      return fail();
  }
  const byKey = new Map(
    operations.map((operation) => [operation.key, operation]),
  );
  for (const identity of objectIdentities) {
    const operation = byKey.get(identity.operationKey);
    if (
      !operation ||
      operation.attachmentId !== identity.attachmentId ||
      operation.kind !== (identity.variant === "source" ? "UPLOAD" : "FINALIZE")
    )
      return fail();
  }
  for (const slot of allocations.slots) {
    if (slot.role !== "ATTACHMENT") continue;
    const operation = byKey.get(slot.operationKey);
    if (
      !operation ||
      operation.kind !== "INITIATE" ||
      operation.attachmentId !== slot.attachmentId
    )
      return fail();
  }
  // Revalidate the same frozen raw records. Parsed INITIATE bodies are not raw DTOs.
  const { catalogue } = compileConservativeReadCatalogue(
    raw.operations,
    inventory,
    envelope,
  );
  return Object.freeze({
    sourceSha: pinned.sourceSha,
    ...(pinned.runtimeIdentity?{runtimeIdentity:pinned.runtimeIdentity}:{}),
    manifestSha256: pinned.manifestSha256,
    envelope,
    inventory,
    operations,
    allocations,
    objectIdentities,
    catalogue,
    ...(internalCleanup.length ? { internalCleanup } : {}),
    ...(normalizedCleanup.length ? { normalizedCleanup } : {}),
    ...(thumbnailCleanup.length ? { thumbnailCleanup } : {}),
  });
}

/** Complete cold structural data only; receipt-bound callers must revalidate original inputs. */
export function validateColdPinnedDeclarations(
  options?: ColdActivationInputs,
): StructuralPinnedDeclarations | null {
  try {
    const input = captureColdInputs(options);
    if (input === null) return null;
    const pinned = validateColdPinnedLiteral(input);
    if (pinned === null) return null;
    return validateStructure(pinned);
  } catch {
    return fail();
  }
}
