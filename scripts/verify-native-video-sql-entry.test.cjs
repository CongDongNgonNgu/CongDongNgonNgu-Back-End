"use strict";
const { test } = require("node:test"),
  assert = require("node:assert/strict"),
  fs = require("node:fs/promises"),
  path = require("node:path"),
  os = require("node:os"),
  crypto = require("node:crypto");
const { compile } = require("./compile-native-video-sql-proof.cjs"),
  { verify } = require("./verify-native-video-sql-entry.cjs");
const sha = (b) => crypto.createHash("sha256").update(b).digest("hex");
for (const scenario of [
  "valid",
  "tamper",
  "extra",
  "missing",
  "copied-entry",
  "source-pin",
  "member-extra",
  "entry-path",
  "copied-root",
])
  test("compiled native SQL bootstrap " + scenario, async () => {
    const entry = await compile(process.cwd(), os.tmpdir()),
      root = path.resolve(entry, "../../.."),
      manifestFile = path.join(root, "manifest.json");
    let pin = sha(await fs.readFile(manifestFile));
    try {
      let selected = entry;
      if (scenario === "tamper") {
        await fs.chmod(entry, 0o644);
        await fs.appendFile(entry, '\nthrow Error("TAMPERED");');
        await fs.chmod(entry, 0o444);
      }
      if (scenario === "extra")
        await fs.writeFile(
          path.join(root, "unexpected.js"),
          'throw Error("EXTRA");',
          { mode: 0o444 },
        );
      if (scenario === "missing")
        await fs.rm(path.join(root, "test/phase30/fixture-cleanup-debt.ts.js"));
      if (scenario === "copied-entry") {
        await fs.chmod(entry, 0o644);
        await fs.copyFile(
          path.join(root, "test/phase30/pinned-plan-fixture.ts.js"),
          entry,
        );
        await fs.chmod(entry, 0o444);
      }
      if (scenario === "source-pin" || scenario === "member-extra") {
        const m = JSON.parse(await fs.readFile(manifestFile, "utf8"));
        if (scenario === "source-pin")
          m.members["test/phase30/native-video-sql.entry.ts"].sourceSha256 =
            "a".repeat(64);
        else m.members["../../outside.ts"] = {};
        await fs.chmod(manifestFile, 0o644);
        await fs.writeFile(manifestFile, JSON.stringify(m));
        await fs.chmod(manifestFile, 0o444);
        pin = sha(await fs.readFile(manifestFile));
      }
      if (scenario === "copied-root") {
        const copy = root + "-copy";
        await fs.cp(root, copy, { recursive: true });
        selected = path.join(copy, "test/phase30/native-video-sql.entry.ts.js");
      }
      if (scenario === "entry-path")
        selected = path.join(root, "test/phase30/pinned-plan-fixture.ts.js");
      if (scenario === "valid")
        assert.equal(await verify(selected, pin), entry);
      else await assert.rejects(verify(selected, pin));
    } finally {
      assert.equal(path.dirname(root), await fs.realpath(os.tmpdir()));
      assert.ok(path.basename(root).startsWith("phase30-native-sql-entry-"));
      await fs.rm(root, { recursive: true });
      if (scenario === "copied-root")
        await fs.rm(root + "-copy", { recursive: true, force: true });
    }
  });
