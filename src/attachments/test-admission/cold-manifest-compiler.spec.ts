import { createHash } from "node:crypto";
import { compileColdPinnedManifest } from "./cold-manifest-compiler";
import { validateColdPinnedLiteral } from "./guard";
import { validatePinnedDeclarations } from "./pinned-declarations";
import { lowerPinnedRequestPlan } from "./request-plan-lowering";
import { createControlledImagePlanRoot } from "../../../test/phase30/pinned-image-plan-fixture";
import { createControlledVideoPlanRoot } from "../../../test/phase30/pinned-video-plan-fixture";
import { createPinnedPlanOptions } from "../../../test/phase30/pinned-plan-fixture";
jest.mock("node:http", () => {
  throw Error("COLD_IMPORT_HTTP");
});
jest.mock("node:https", () => {
  throw Error("COLD_IMPORT_HTTPS");
});
jest.mock("node:net", () => {
  throw Error("COLD_IMPORT_NET");
});
jest.mock("../processing/image-processor", () => {
  throw Error("COLD_IMPORT_PROCESSOR");
});
jest.mock("pg", () => {
  throw Error("COLD_IMPORT_DATABASE");
});
jest.mock("node:child_process", () => {
  throw Error("COLD_IMPORT_NATIVE");
});
jest.mock("../attachment-runtime", () => {
  throw Error("COLD_IMPORT_RUNTIME");
});
jest.mock("../storage/r2-attachment-storage", () => {
  throw Error("COLD_IMPORT_PROVIDER");
});
jest.mock("../../auth/session/session.service", () => {
  throw Error("COLD_IMPORT_SESSION");
});
const api = compileColdPinnedManifest as any;
function input(root: any = createControlledImagePlanRoot(true)) {
  const bound = createPinnedPlanOptions(root),
    { receipt, ...rest } = bound;
  return {
    ...rest,
    activation: {
      expectedSourceSha: bound.activation.expectedSourceSha,
      expectedManifestSha256: bound.activation.expectedManifestSha256,
    },
  };
}
it.each(["IMAGE", "VIDEO"])(
  "compiles complete configured %s without inventing deployment/boot/receipt",
  (format) => {
    const root = (
        format === "VIDEO"
          ? createControlledVideoPlanRoot
          : createControlledImagePlanRoot
      )(true),
      cold = api(input(root));
    const full = validatePinnedDeclarations(createPinnedPlanOptions(root))!,
      { deploymentId, ...structural } = full;
    expect(cold.declarations).toEqual(structural);
    expect(cold.lowered).toEqual(lowerPinnedRequestPlan(full));
    expect(cold.declarations).not.toHaveProperty("deploymentId");
    expect(cold).not.toHaveProperty("bootId");
    expect(cold).not.toHaveProperty("receipt");
    expect(Object.isFrozen(cold)).toBe(true);
    expect(Object.isFrozen(cold.lowered.prepared.bindings.operations)).toBe(
      true,
    );
  },
);
it("keeps missing activation cold without observing unrelated getters", () => {
  const raw = Object.defineProperty({ activation: undefined }, "manifest", {
    get() {
      throw Error("OBSERVED_DISABLED");
    },
  });
  expect(api()).toBeNull();
  expect(api(raw)).toBeNull();
});
it.each([
  "inventory",
  "operations",
  "allocationSlots",
  "objectIdentities",
  "internalCleanup",
  "normalizedCleanup",
  "thumbnailCleanup",
])(
  "rejects malformed full section %s accepted by literal-only cold guard",
  (field) => {
    const root: any = createControlledImagePlanRoot();
    root[field] = null;
    const options = input(root);
    expect(validateColdPinnedLiteral(options)).not.toBeNull();
    expect(() => api(options)).toThrow("TEST_ADMISSION_DECLARATIONS");
  },
);
it.each([
  "missing-owner",
  "missing-thumb-job",
  "wrong-sha",
  "json-under-cap",
  "many-allocating-attempts",
  "duplicate-id",
])("rejects shared structural/lowering invariant %s", (mode) => {
  const r: any = createControlledImagePlanRoot();
  if (mode === "missing-owner") {
    const s = r.allocationSlots.find((s: any) => s.role === "PROCESSING_OWNER");
    r.allocationSlots = r.allocationSlots.filter((v: any) => v !== s);
    r.operations.find((o: any) => o.key === "finalize").slotKeys = r.operations
      .find((o: any) => o.key === "finalize")
      .slotKeys.filter((k: string) => k !== s.key);
  }
  if (mode === "missing-thumb-job") r.thumbnailCleanup = [];
  if (mode === "wrong-sha")
    r.operations.find((o: any) => o.kind === "UPLOAD").inputSha256 = "f".repeat(
      64,
    );
  if (mode === "json-under-cap")
    r.operations.find((o: any) => o.kind === "INITIATE").charges.ingressBytes =
      102399;
  if (mode === "many-allocating-attempts")
    r.operations
      .find((o: any) => o.kind === "FINALIZE")
      .attemptKeys.push("second");
  if (mode === "duplicate-id")
    r.allocationSlots[1].id = r.allocationSlots[0].id;
  const options = input(r);
  expect(validateColdPinnedLiteral(options)).not.toBeNull();
  expect(() => api(options)).toThrow("TEST_ADMISSION_DECLARATIONS");
});
it.each(["expired", "hash", "source", "flags", "loader", "oversized"])(
  "rejects original cold identity/window bound %s",
  (mode) => {
    const options: any = input();
    if (mode === "expired")
      options.nowMs = Date.parse("2026-11-26T00:00:00.000Z");
    if (mode === "hash")
      options.activation.expectedManifestSha256 = "f".repeat(64);
    if (mode === "source") options.env.RENDER_GIT_COMMIT = "b".repeat(40);
    if (mode === "flags") options.env.ATTACHMENTS_ENABLED = "true";
    if (mode === "loader") options.execArgv = ["--inspect"];
    if (mode === "oversized") {
      options.manifest = Buffer.alloc(65537, 32);
      options.activation.expectedManifestSha256 = createHash("sha256")
        .update(options.manifest)
        .digest("hex");
    }
    expect(() => api(options)).toThrow("TEST_ADMISSION_DECLARATIONS");
  },
);
it("does not execute accessors or accept inherited independently supplied compiler inputs", () => {
  for (const key of ["activation", "manifest", "env"]) {
    let calls = 0;
    const options = input();
    Object.defineProperty(options, key, {
      enumerable: true,
      get() {
        calls++;
        throw Error("ACCESSOR");
      },
    });
    expect(() => api(options)).toThrow("TEST_ADMISSION_DECLARATIONS");
    expect(calls).toBe(0);
  }
  const inherited = Object.create(input());
  expect(() => api(inherited)).toThrow("TEST_ADMISSION_DECLARATIONS");
  const options: any = input();
  options.declarations = {};
  expect(() => api(options)).toThrow("TEST_ADMISSION_DECLARATIONS");
});
it("detaches all output from original buffers and refuses to use a compiler result/copy as receipt input", () => {
  const options = input(),
    cold = api(options),
    before = JSON.stringify(cold);
  options.manifest.fill(32);
  expect(JSON.stringify(cold)).toBe(before);
  expect(() => {
    cold.lowered.prepared.slots.push({});
  }).toThrow();
  expect(() => {
    cold.declarations.inventory.attachments[0].sourceSha256 = "f";
  }).toThrow();
  expect(api({ ...cold })).toBeNull();
  expect(validatePinnedDeclarations({ ...cold } as any)).toBeNull();
});
it("compiles one mixed TEXT/IMAGE/VIDEO manifest through the same structural body and lowering", () => {
  const image: any = createControlledImagePlanRoot(true),
    video: any = createControlledVideoPlanRoot(false),
    text: any = createControlledImagePlanRoot(false);
  const thumb = text.objectIdentities.find(
      (o: any) => o.variant === "thumbnail",
    ),
    remove = new Set([thumb.objectId, thumb.putClaimId, thumb.supervisionId]);
  text.objectIdentities = text.objectIdentities.filter((o: any) => o !== thumb);
  text.allocationSlots = text.allocationSlots.filter(
    (s: any) => !remove.has(s.id) && s.key !== "thumb-job",
  );
  const retained = new Set(text.allocationSlots.map((s: any) => s.key));
  for (const o of text.operations)
    o.slotKeys = o.slotKeys.filter((k: string) => retained.has(k));
  text.thumbnailCleanup = [];
  Object.assign(text.inventory.attachments[0].initiation, {
    filename: "source.txt",
    mime: "text/plain",
    bytes: 3,
  });
  for (const o of text.operations) {
    if (o.kind === "INITIATE")
      o.body = text.inventory.attachments[0].initiation;
    if (o.kind === "UPLOAD")
      Object.assign(o, {
        contentType: "text/plain",
        contentLength: 3,
        transmittedBytes: 3,
        charges: { ...o.charges, ingressBytes: 3 },
      });
  }
  function rename(r: any, prefix: string) {
    const all = new Set<string>();
    for (const o of r.operations) {
      all.add(o.key);
      for (const k of o.attemptKeys) all.add(k);
    }
    for (const s of r.allocationSlots) {
      all.add(s.key);
      all.add(s.operationKey);
    }
    return JSON.parse(
      JSON.stringify(r, (_k, v) =>
        typeof v === "string" && all.has(v) ? prefix + v : v,
      ),
    );
  }
  const roots = [rename(image, "i."), rename(video, "v."), rename(text, "t.")],
    mixed = {
      ...roots[0],
      inventory: {
        actors: roots.flatMap((r) => r.inventory.actors),
        attachments: roots.flatMap((r) => r.inventory.attachments),
      },
      operations: roots.flatMap((r) => r.operations),
      allocationSlots: roots.flatMap((r) => r.allocationSlots),
      objectIdentities: roots.flatMap((r) => r.objectIdentities),
      internalCleanup: roots.flatMap((r) => r.internalCleanup),
      normalizedCleanup: roots.flatMap((r) => r.normalizedCleanup),
      thumbnailCleanup: roots.flatMap((r) => r.thumbnailCleanup),
    };
  for (const r of roots) {
    const d = validatePinnedDeclarations(createPinnedPlanOptions(r))!;
    expect(lowerPinnedRequestPlan(d)).toBeTruthy();
  }
  const bound = validatePinnedDeclarations(createPinnedPlanOptions(mixed))!,
    options = input(mixed),
    out = api(options);
  expect(
    out.declarations.inventory.attachments
      .map((a: any) => a.initiation.format)
      .sort(),
  ).toEqual(["IMAGE", "TEXT", "VIDEO"]);
  expect(out.lowered).toEqual(lowerPinnedRequestPlan(bound));
  expect(out.lowered.prepared.internalCleanup).toHaveLength(8);
});
it("rejects proxy inputs without executing their traps", () => {
  let calls = 0;
  const raw = new Proxy(input(), {
    getPrototypeOf() {
      calls++;
      throw Error("PROXY");
    },
  });
  expect(() => api(raw)).toThrow("TEST_ADMISSION_DECLARATIONS");
  expect(calls).toBe(0);
});
it("cold compilation does not observe receipt/deployment/boot data and cannot refresh a mutated hash", () => {
  const options: any = input();
  let observed = 0;
  for (const k of ["receipt", "deploymentId", "bootId"])
    Object.defineProperty(options, k, {
      get() {
        observed++;
        throw Error("FOREIGN_AUTHORITY");
      },
    });
  expect(() => api(options)).toThrow("TEST_ADMISSION_DECLARATIONS");
  expect(observed).toBe(0);
  const valid: any = input();
  valid.manifest[valid.manifest.length - 2] ^= 1;
  expect(() => api(valid)).toThrow("TEST_ADMISSION_DECLARATIONS");
});
it("performs no allocation-ID generation or scheduling while compiling structural data", () => {
  const options = input(),
    crypto = require("node:crypto"),
    uuid = jest.spyOn(crypto, "randomUUID"),
    timer = jest.spyOn(global, "setTimeout");
  try {
    expect(api(options)).toBeTruthy();
    expect(uuid).not.toHaveBeenCalled();
    expect(timer).not.toHaveBeenCalled();
  } finally {
    uuid.mockRestore();
    timer.mockRestore();
  }
});
it.each(["activation", "config", "env"] as const)(
  "rejects nested accessors in %s without executing them",
  (key) => {
    const options: any = input();
    let calls = 0;
    const field =
      key === "activation"
        ? "expectedManifestSha256"
        : key === "config"
          ? "attachments"
          : "NODE_ENV";
    Object.defineProperty(options[key], field, {
      enumerable: true,
      get() {
        calls++;
        throw Error("NESTED_ACCESSOR");
      },
    });
    expect(() => api(options)).toThrow("TEST_ADMISSION_DECLARATIONS");
    expect(calls).toBe(0);
  },
);

it.each(["length", "valueOf", "iterator", "custom-accessor", "toString"])(
  "rejects Buffer own override %s before any caller callback executes",
  (mode) => {
    const options: any = input();
    let calls = 0;
    if (mode === "length" || mode === "custom-accessor")
      Object.defineProperty(
        options.manifest,
        mode === "length" ? "length" : "custom",
        {
          get() {
            calls++;
            throw Error("BUFFER_ACCESSOR_EXECUTED");
          },
        },
      );
    else
      Object.defineProperty(
        options.manifest,
        mode === "iterator" ? Symbol.iterator : mode,
        {
          value() {
            calls++;
            throw Error("BUFFER_CALLBACK_EXECUTED");
          },
        },
      );
    expect(() => api(options)).toThrow("TEST_ADMISSION_DECLARATIONS");
    expect(calls).toBe(0);
  },
);

import { captureColdInputs } from "./cold-inputs";
it("captures exact original bytes into a detached trusted Buffer before caller mutation", () => {
  const options: any = input(),
    original = Buffer.from(options.manifest),
    captured = captureColdInputs(options)!;
  expect(captured.manifest).not.toBe(options.manifest);
  expect(captured.manifest).toEqual(original);
  options.manifest.fill(0);
  expect(captured.manifest).toEqual(original);
  expect(api(captured)).toBeTruthy();
});
it("captures a SharedArrayBuffer-backed manifest into ordinary detached bytes before hashing", () => {
  const options: any = input(),
    shared = new SharedArrayBuffer(options.manifest.length),
    original = Buffer.from(options.manifest);
  options.manifest = Buffer.from(shared);
  original.copy(options.manifest);
  const captured = captureColdInputs(options)!;
  expect(captured.manifest!.buffer).not.toBe(shared);
  options.manifest.fill(0);
  expect(captured.manifest).toEqual(original);
  expect(api(captured)).toBeTruthy();
});
