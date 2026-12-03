"use strict";
const { test } = require("node:test"),
  assert = require("node:assert/strict"),
  fs = require("node:fs"),
  yaml = require("js-yaml");
test("actual native SQL proof consumes the original packaged graph before Nest deletes dist", () => {
  const steps = yaml.load(fs.readFileSync(".github/workflows/ci.yml", "utf8"))
    .jobs.quality.steps;
  assert.equal(
    JSON.parse(fs.readFileSync("nest-cli.json", "utf8")).compilerOptions
      .deleteOutDir,
    true,
  );
  let packages = false,
    worker = false,
    postgres = false,
    proofs = 0;
  for (const step of steps) {
    const run = step.run || "";
    if (/npm run build:attachments\b/.test(run)) packages = true;
    if (run.includes("packageWorker().then")) worker = true;
    if (step.name === "Prepare ephemeral PostgreSQL18 baseline extensions")
      postgres = true;
    if (/npm run build(?:\s|$)/.test(run)) {
      packages = false;
      worker = false;
    }
    if (
      step.name ===
      "Owned PostgreSQL18 with actual pinned VIDEO native originals"
    ) {
      proofs++;
      assert.equal(
        packages,
        true,
        "native SQL must precede the Nest dist invalidation",
      );
      assert.equal(
        worker,
        true,
        "original worker package must remain available",
      );
      assert.equal(
        postgres,
        true,
        "owned PostgreSQL extensions must be prepared",
      );
      assert.match(run, /compile-native-video-sql-proof\.cjs/);
      assert.doesNotMatch(run, /jest\/bin|ts-jest/);
      assert.match(run, /for mode in positive revoked/);
      assert.match(
        run,
        /timeout --signal=TERM --kill-after=5s 90s sudo -n unshare/,
      );
      assert.match(run, /verify-native-video-sql-entry\.cjs/);
      assert.match(run, /\"\$manifest_pin\"/);
      assert.match(run, /env -i/);
      assert.match(run, /--kill-child=SIGKILL/);
      assert.match(
        run,
        /PHASE22_TEST_DATABASE_URL=postgresql:\/\/postgres@localhost:5432\/congdongngonngu_phase22_ci/,
      );
    }
  }
  assert.equal(proofs, 1);
});
