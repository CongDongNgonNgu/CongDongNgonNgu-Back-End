/** Capture cold inputs without invoking caller accessors; no I/O/authority. */
import { types } from "node:util";
import type { ColdActivationInputs } from "./guard";
// Captured intrinsics read/copy typed-array storage without caller length/valueOf/iterator hooks.
const typedArrayLength = Object.getOwnPropertyDescriptor(
  Object.getPrototypeOf(Uint8Array.prototype),
  "length",
)!.get!;
const typedArraySet = Uint8Array.prototype.set;
const allocate = Buffer.alloc;
const fail = (): never => {
  throw Error("TEST_ADMISSION_DECLARATIONS");
};
function plain(v: unknown): v is Record<string, unknown> {
  return (
    !!v &&
    typeof v === "object" &&
    !types.isProxy(v) &&
    [Object.prototype, null].includes(Object.getPrototypeOf(v))
  );
}
function data(v: unknown, allowed: readonly string[]): Record<string, unknown> {
  if (
    !plain(v) ||
    Reflect.ownKeys(v).some(
      (k) => typeof k !== "string" || !allowed.includes(k),
    )
  )
    return fail();
  const out: Record<string, unknown> = {};
  for (const k of Reflect.ownKeys(v) as string[]) {
    const d = Object.getOwnPropertyDescriptor(v, k);
    if (!d?.enumerable || !("value" in d)) return fail();
    out[k] = d.value;
  }
  return out;
}
export function captureColdInputs(
  raw?: ColdActivationInputs,
): ColdActivationInputs | null {
  if (raw === undefined || raw === null) return null;
  if (!plain(raw)) return fail();
  const a = Object.getOwnPropertyDescriptor(raw, "activation");
  if (a && (!a.enumerable || !("value" in a))) return fail();
  if (!a || a.value === undefined) return null;
  const r = data(raw, [
    "activation",
    "env",
    "config",
    "platform",
    "arch",
    "execArgv",
    "manifest",
    "nowMs",
  ]);
  r.activation = data(a.value, ["expectedSourceSha", "expectedManifestSha256"]);
  const envKeys = [
    "NODE_ENV",
    "PHASE30_TEST_RUNTIME",
    "PHASE30_TEST_ARTIFACT_SHA",
    "INVOCATION_ID",
    "RENDER_SERVICE_ID",
    "RENDER_GIT_BRANCH",
    "RENDER_GIT_COMMIT",
    "NODE_OPTIONS",
    "NODE_PATH",
    "LD_PRELOAD",
    "LD_LIBRARY_PATH",
    "ATTACHMENTS_ENABLED",
    "ATTACHMENTS_IMAGE_ENABLED",
    "ATTACHMENTS_VIDEO_ENABLED",
    "ATTACHMENTS_TEXT_ENABLED",
  ];
  if (!plain(r.env)) return fail();
  const env: Record<string, unknown> = {};
  for (const key of envKeys) {
    const d = Object.getOwnPropertyDescriptor(r.env, key);
    if (!d) continue;
    if (
      !d.enumerable ||
      !("value" in d) ||
      (d.value !== undefined && typeof d.value !== "string")
    )
      return fail();
    env[key] = d.value;
  }
  r.env = env;
  const config = data(r.config, ["environment", "attachments"]);
  config.attachments = data(config.attachments, [
    "enabled",
    "image",
    "video",
    "text",
  ]);
  r.config = config;
  if (
    types.isProxy(r.execArgv) ||
    !Array.isArray(r.execArgv) ||
    Object.getPrototypeOf(r.execArgv) !== Array.prototype ||
    r.execArgv.length !== 0
  )
    return fail();
  r.execArgv = [];
  if (
    types.isProxy(r.manifest) ||
    !Buffer.isBuffer(r.manifest) ||
    Object.getPrototypeOf(r.manifest) !== Buffer.prototype
  )
    return fail();
  const original = r.manifest as Buffer;
  const length = typedArrayLength.call(original) as number;
  if (!Number.isSafeInteger(length) || length < 1 || length > 65536)
    return fail();
  // A genuine Buffer may still own caller accessors/methods. Only its canonical
  // byte-index DATA descriptors are admitted, before any copy or direct length read.
  const keys = Reflect.ownKeys(original);
  if (keys.length !== length) return fail();
  for (let index = 0; index < length; index++) {
    if (keys[index] !== String(index)) return fail();
    const descriptor = Object.getOwnPropertyDescriptor(original, String(index));
    if (
      !descriptor?.enumerable ||
      !("value" in descriptor) ||
      !Number.isInteger(descriptor.value) ||
      descriptor.value < 0 ||
      descriptor.value > 255
    )
      return fail();
  }
  const captured = allocate(length);
  typedArraySet.call(captured, original);
  r.manifest = captured;
  // The unchanged receipt/local guard hashes its own copy of this detached capture.
  return r as unknown as ColdActivationInputs;
}
