"use strict";
const { test } = require("node:test"),
  assert = require("node:assert/strict"),
  fs = require("node:fs/promises"),
  path = require("node:path"),
  os = require("node:os"),
  { spawnSync } = require("node:child_process");
const { compile, files } = require("./compile-native-video-sql-proof.cjs");
test("compiled neutral SQL lifecycle loads actual built product without runtime compiler, Jest, mock WholeJob or staged dependencies", async () => {
  const entry = await compile(process.cwd(), os.tmpdir()),
    root = path.resolve(entry, "../../..");
  try {
    const helper = path.join(
      root,
      "test/phase30/controlled-media-finalize.fixture.ts.js",
    );
    const program = `const assert=require('node:assert/strict');const fixture=require(${JSON.stringify(helper)});const harness=fixture.createControlledMediaSqlHarness('VIDEO');assert.equal(typeof harness.open,'function');assert.equal(typeof harness.pipeline,'function');assert.equal(typeof harness.close,'function');assert.equal(typeof global.jest,'undefined');assert.equal(typeof global.beforeAll,'undefined');for(const file of Object.keys(require.cache)){assert.ok(!/[\\\\/]typescript[\\\\/]|[\\\\/]jest[^\\\\/]*[\\\\/]|controlled-video-job.fixture/.test(file),file);}console.log('LEAN_NATIVE_SQL_IMPORT_PASS');`;
    const result = spawnSync(process.execPath, ["-e", program], {
      cwd: process.cwd(),
      encoding: "utf8",
      timeout: 15000,
      windowsHide: true,
    });
    assert.equal(result.error, undefined);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /LEAN_NATIVE_SQL_IMPORT_PASS/);
    const manifest = JSON.parse(
      await fs.readFile(path.join(root, "manifest.json"), "utf8"),
    );
    assert.deepEqual(Object.keys(manifest.members).sort(), [...files].sort());
    for (const pin of Object.values(manifest.members)) {
      assert.match(pin.sourceSha256, /^[a-f0-9]{64}$/);
      assert.match(pin.compiledSha256, /^[a-f0-9]{64}$/);
    }
    await assert.rejects(fs.lstat(path.join(root, "node_modules")), {
      code: "ENOENT",
    });
  } finally {
    assert.equal(path.dirname(root), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(root).startsWith("phase30-native-sql-entry-"));
    await fs.rm(root, { recursive: true });
  }
});
