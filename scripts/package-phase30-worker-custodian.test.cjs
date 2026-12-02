"use strict";
const { test } = require("node:test"),
  assert = require("node:assert/strict"),
  fs = require("node:fs"),
  fsp = require("node:fs/promises"),
  path = require("node:path"),
  os = require("node:os"),
  crypto = require("node:crypto");
const worker = require("./package-phase30-worker-custodian.cjs");
const { FLAGS } = require("./package-phase30-native-broker.cjs");
const PINS = require("./phase30-native-broker/worker-source-pins.json");
const hash = (b) => crypto.createHash("sha256").update(b).digest("hex");
async function fixture(work) {
  const root = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), "phase30-worker-package-test-")),
    ),
    dir = path.join(root, "dist", "attachments", "processors", "worker");
  fs.mkdirSync(path.join(dir, "source"), { recursive: true });
  const bytes = Buffer.alloc(64);
  Buffer.from("7f454c460201", "hex").copy(bytes);
  bytes.writeUInt16LE(3, 16);
  bytes.writeUInt16LE(62, 18);
  const binary = path.join(dir, "phase30-worker-custodian");
  fs.writeFileSync(binary, bytes, { mode: 0o555 });
  for (const p of PINS)
    fs.writeFileSync(
      path.join(dir, "source", p.file),
      fs
        .readFileSync(
          path.join(__dirname, "phase30-native-broker", p.file),
          "utf8",
        )
        .replace(/\r\n/g, "\n"),
      { mode: 0o444 },
    );
  const manifest = {
    format: 1,
    role: "NODE_WORKER_CUSTODIAN",
    binary: {
      path: "phase30-worker-custodian",
      bytes: bytes.length,
      sha256: hash(bytes),
    },
    sources: PINS,
    abi: {
      needed: ["libc.so.6"],
      interpreter: "/lib64/ld-linux-x86-64.so.2",
      maximumGlibc: "2.34",
      observedVersions: ["GLIBC_2.2.5", "GLIBC_2.34"],
    },
    compiler: {
      path: "/usr/bin/cc",
      version: "12.3.0",
      sha256: "b".repeat(64),
      flags: FLAGS,
    },
    runtimeApproval: false,
  };
  const save = () => {
    const file = path.join(dir, "worker-manifest.json");
    if (fs.existsSync(file)) fs.chmodSync(file, 0o644);
    fs.writeFileSync(file, JSON.stringify(manifest), { mode: 0o444 });
    fs.chmodSync(file, 0o444);
  };
  save();
  const original = fsp.lstat;
  if (process.platform === "win32")
    fsp.lstat = async function (file, ...rest) {
      const st = await original.call(this, file, ...rest);
      if (file === binary) {
        const copy = Object.create(st);
        Object.defineProperty(copy, "mode", {
          value: (st.mode | 0o111) & ~0o6222,
        });
        return copy;
      }
      return st;
    };
  try {
    return await work({ root, dir, manifest, save, binary, pin: hash(bytes) });
  } finally {
    fsp.lstat = original;
    fs.rmSync(root, { recursive: true, force: true });
  }
}
test("worker verifier requires a separate valid pin before filesystem access", async () => {
  assert.equal(typeof worker.verifyWorkerPackage, "function");
  for (const pin of [undefined, null, "", "a".repeat(63), "G".repeat(64)])
    await assert.rejects(
      worker.verifyWorkerPackage(path.resolve("/missing"), pin),
      /WORKER_APPROVED_PIN_REQUIRED/,
    );
});
test("verifies a synthetic read-only package without compiling or writing", async () => {
  await fixture(async ({ dir, pin, binary }) => {
    const before = fs.readFileSync(binary),
      r = await worker.verifyWorkerPackage(dir, pin);
    assert.equal(r.brokerSha256, pin);
    assert.equal(r.manifest.role, "NODE_WORKER_CUSTODIAN");
    assert.deepEqual(fs.readFileSync(binary), before);
  });
});
for (const [name, patch] of [
  ["role", (m) => (m.role = "TIME_VERSION_BROKER")],
  [
    "source pin",
    (m) =>
      (m.sources = m.sources.map((p, i) =>
        i ? p : { ...p, sha256: "0".repeat(64) },
      )),
  ],
  ["ABI", (m) => (m.abi.observedVersions = ["GLIBC_2.38"])],
  ["flags", (m) => (m.compiler.flags = ["-O0"])],
  ["compiler", (m) => (m.compiler.path = "/tmp/cc")],
  ["self approval", (m) => (m.runtimeApproval = true)],
  ["unknown field", (m) => (m.extra = true)],
])
  test("rejects worker manifest " + name, async () => {
    await fixture(async ({ dir, pin, manifest, save }) => {
      patch(manifest);
      save();
      await assert.rejects(
        worker.verifyWorkerPackage(dir, pin),
        /WORKER_PACKAGE_/,
      );
    });
  });
test("a manifest pin cannot replace an independent approved binary pin", async () => {
  await fixture(async ({ dir }) => {
    await assert.rejects(
      worker.verifyWorkerPackage(dir, "c".repeat(64)),
      /WORKER_PACKAGE_/,
    );
  });
});
test("changed source bytes reject the existing package", async () => {
  await fixture(async ({ dir, pin }) => {
    const p = path.join(dir, "source", PINS[0].file);
    fs.chmodSync(p, 0o644);
    fs.appendFileSync(p, " ");
    await assert.rejects(worker.verifyWorkerPackage(dir, pin), /WORKER_/);
  });
});
test("existing worker output is never overwritten before compiler access", async () => {
  await fixture(async ({ root, binary }) => {
    const original = Object.getOwnPropertyDescriptor(process, "platform");
    Object.defineProperty(process, "platform", { value: "linux" });
    try {
      await assert.rejects(worker.packageWorker(root), /WORKER_PACKAGE_EXISTS/);
      assert.equal(fs.readFileSync(binary).length, 64);
    } finally {
      Object.defineProperty(process, "platform", original);
    }
  });
});

test("writable manifest is rejected without modifying it", async () => {
  await fixture(async ({ dir, pin }) => {
    const file = path.join(dir, "worker-manifest.json");
    fs.chmodSync(file, 0o644);
    await assert.rejects(
      worker.verifyWorkerPackage(dir, pin),
      /WORKER_PACKAGE_MANIFEST/,
    );
  });
});
