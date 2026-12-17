"use strict";
const { test } = require("node:test"),
  assert = require("node:assert/strict"),
  { spawnSync } = require("node:child_process");
test("host watchdog bounds an original process that ignores TERM without claiming product quiet", () => {
  assert.equal(
    process.platform,
    "linux",
    "NOT_RUN_LINUX: GNU signal containment requires Linux",
  );
  const timeout = "/usr/bin/timeout";
  const bash = "/bin/bash";
  const began = performance.now(),
    result = spawnSync(
      timeout,
      [
        "--signal=TERM",
        "--kill-after=0.2s",
        "0.2s",
        bash,
        "-c",
        'trap "" TERM; for n in 1 2 3 4 5 6 7 8 9 10; do sleep 1; done',
      ],
      { encoding: "utf8", timeout: 5000, windowsHide: true },
    );
  assert.equal(result.error, undefined);
  assert.ok(
    result.status === 137 || result.signal === "SIGKILL",
    JSON.stringify({
      status: result.status,
      signal: result.signal,
      stderr: result.stderr,
    }),
  );
  assert.ok(performance.now() - began < 4500);
});
