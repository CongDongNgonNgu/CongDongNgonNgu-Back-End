import type { ColdActivationInputs } from "./guard";
import {
  validateColdPinnedDeclarations,
  type StructuralPinnedDeclarations,
} from "./pinned-declarations";
import {
  lowerPinnedRequestPlan,
  type LoweredRequestPlan,
} from "./request-plan-lowering";
type DeepReadonly<T> = T extends object
  ? { readonly [K in keyof T]: DeepReadonly<T[K]> }
  : T;
export interface ColdManifestCompilation {
  readonly declarations: StructuralPinnedDeclarations;
  readonly lowered: DeepReadonly<LoweredRequestPlan>;
}
function freeze<T>(value: T): DeepReadonly<T> {
  if (value !== null && typeof value === "object") {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value as DeepReadonly<T>;
}
/** Structural data only, never a receipt/boot/context/ledger/resource grant. */
export function compileColdPinnedManifest(
  options?: ColdActivationInputs,
): ColdManifestCompilation | null {
  try {
    const declarations = validateColdPinnedDeclarations(options);
    if (declarations === null) return null;
    return freeze({
      declarations,
      lowered: lowerPinnedRequestPlan(declarations),
    }) as ColdManifestCompilation;
  } catch {
    throw Error("TEST_ADMISSION_DECLARATIONS");
  }
}
