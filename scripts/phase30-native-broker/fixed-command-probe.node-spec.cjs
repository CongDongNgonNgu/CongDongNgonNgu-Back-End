"use strict";
/* Real-kernel experiment only: Linux execution is NOT_RUN on Windows. */
const fs = require("node:fs"),
  path = require("node:path"),
  os = require("node:os"),
  crypto = require("node:crypto");
const { spawn, spawnSync } = require("node:child_process");
const modes = Object.freeze([
  "normal",
  "nonzero-root",
  "held-stdout",
  "closed-stdio",
  "parent-eof",
  "expired-permit",
  "delayed-reply",
  "starved-parent",
  "delayed-transit",
  "wrong-nonce",
  "worker-done",
  "fork-unknown",
  "pidfd-unknown",
  "pipe-unknown",
]);
const env = Object.freeze({
  PATH: "/usr/sbin:/usr/bin:/sbin:/bin",
  LANG: "C",
  LC_ALL: "C",
});
const hash = (p) =>
  crypto.createHash("sha256").update(fs.readFileSync(p)).digest("hex");
function init(args) {
  const [binary, digest, root, hostNS, mode] = args;
  let done = false;
  const finish = (ok, value) => {
    if (done) return;
    done = true;
    clearTimeout(watchdog);
    process.stdout.write(JSON.stringify(value) + "\n", () =>
      process.exit(ok ? 0 : 1),
    );
  };
  const watchdog = setTimeout(
    () => finish(false, { harnessError: "OWNED_NAMESPACE_TIMEOUT" }),
    5000,
  );
  try {
    if (
      args.length !== 5 ||
      process.platform !== "linux" ||
      process.getuid() !== 0 ||
      process.pid !== 1 ||
      !modes.includes(mode) ||
      !/^pid:\[\d+\]$/.test(hostNS) ||
      fs.readlinkSync("/proc/self/ns/pid") === hostNS
    )
      throw Error("namespace");
    const real = fs.realpathSync(root),
      file = fs.realpathSync(binary);
    if (
      real !== root ||
      path.dirname(real) !== fs.realpathSync(os.tmpdir()) ||
      !path.basename(real).startsWith("phase30-fixed-command-") ||
      file !== path.join(real, "fixed-command-probe") ||
      !fs.lstatSync(file).isFile() ||
      !/^[a-f0-9]{64}$/.test(digest) ||
      hash(file) !== digest
    )
      throw Error("binary");
    const budget = [
      "expired-permit",
      "delayed-reply",
      "starved-parent",
      "delayed-transit",
    ].includes(mode)
      ? 120
      : 700;
    const originalDeadline = performance.now() + budget;
    const child = spawn(file, [mode], {
      cwd: root,
      env,
      shell: false,
      stdio: ["pipe", "pipe", "pipe"],
    });
    let buffer = "",
      bytes = 0,
      errors = "",
      challenge,
      permitLimit,
      terminal,
      held,
      started = false,
      ended = false;
    child.on("error", () => finish(false, { harnessError: "ORIGINAL_SPAWN" }));
    child.stdin.on("error", (error) => {
      if (error.code !== "EPIPE")
        finish(false, { harnessError: "CONTROL_WRITE" });
    });
    child.stderr.on("data", (chunk) => {
      errors += chunk;
      if (errors.length > 1024) finish(false, { harnessError: "STDERR_BOUND" });
    });
    function onLine(line) {
      if (line.startsWith("CHALLENGE ")) {
        if (challenge) throw Error("duplicate challenge");
        const fields = line.split(" ");
        if (
          fields.length !== 4 ||
          fields[0] !== "CHALLENGE" ||
          fields[1] !== "0" ||
          !/^[a-f0-9]{64}$/.test(fields[2]) ||
          !/^[1-9][0-9]{0,15}$/.test(fields[3])
        )
          throw Error("challenge");
        const cb = Number(fields[3]);
        if (!Number.isSafeInteger(cb)) throw Error("clock");
        // P1 is captured before intentionally delayed handling. No timeOrigin assumption.
        const p1 = performance.now();
        challenge = { nonce: fields[2], cb, p1 };
        const send = () => {
          const now = performance.now();
          const mapped = Math.floor(
            cb + Math.max(0, originalDeadline - now) * 1000 - 2000,
          );
          permitLimit = Math.max(
            1,
            Math.min(
              mapped,
              Math.floor(cb + (originalDeadline - p1) * 1000 - 2000),
            ),
          );
          const frame =
            mode === "worker-done"
              ? "DONE 0 " + fields[2] + " 1\n"
              : "PERMIT 0 " +
                (mode === "wrong-nonce"
                  ? (fields[2][0] === "0" ? "1" : "0") + fields[2].slice(1)
                  : fields[2]) +
                " " +
                (mode === "expired-permit" ? cb : permitLimit) +
                "\n";
          if (mode === "delayed-transit")
            setTimeout(() => child.stdin.write(frame), 180);
          else child.stdin.write(frame);
        };
        if (mode === "starved-parent") {
          const until = performance.now() + 180;
          while (performance.now() < until) {}
          send();
        } else if (mode === "delayed-reply") setTimeout(send, 180);
        else send();
        return;
      }
      const record = JSON.parse(line);
      if (!record || typeof record !== "object") throw Error("record");
      if (
        challenge &&
        (record.sequence !== 0 || record.nonce !== challenge.nonce)
      )
        throw Error("status identity");
      if (record.status === "STARTED") {
        if (started || terminal) throw Error("started");
        started = true;
        if (mode === "parent-eof") {
          ended = true;
          child.stdin.end();
        }
        return;
      }
      if (record.status === "HELD") {
        if (held || terminal || !started) throw Error("held");
        held = record;
        ended = true;
        child.stdin.end();
        return;
      }
      if (terminal) throw Error("duplicate terminal");
      terminal = record;
      if (record.status === "UNKNOWN")
        setTimeout(() => {
          if (child.exitCode !== null || child.signalCode !== null)
            return finish(false, { harnessError: "UNKNOWN_EXITED" });
          finish(true, {
            terminal,
            held,
            started,
            retainedOriginal: true,
            namespaceTeardown: true,
            challenge,
            permitLimit,
          });
        }, 30);
      else if (
        ![
          "FIXED_COMMAND_REAPED",
          "STOPPED_FIXTURE_REAPED",
          "DENIED_UNDISPATCHED",
        ].includes(record.status)
      )
        throw Error("status");
    }
    child.stdout.on("data", (chunk) => {
      try {
        bytes += chunk.length;
        if (bytes > 8192) throw Error("status bound");
        buffer += chunk.toString("ascii");
        let at;
        while ((at = buffer.indexOf("\n")) >= 0) {
          const line = buffer.slice(0, at);
          buffer = buffer.slice(at + 1);
          if (line.length > 511) throw Error("frame bound");
          onLine(line);
        }
        if (buffer.length > 511) throw Error("partial bound");
      } catch {
        finish(false, { harnessError: "STATUS_PROTOCOL" });
      }
    });
    child.on("close", (code, signal) => {
      if (terminal?.status === "UNKNOWN")
        return finish(false, { harnessError: "UNKNOWN_EXITED" });
      if (code !== 0 || signal !== null || errors || buffer || !terminal)
        return finish(false, { harnessError: "ORIGINAL_BROKER_CLOSE" });
      finish(true, { terminal, held, started, ended, challenge, permitLimit });
    });
  } catch {
    finish(false, { harnessError: "NAMESPACE_INIT_GUARD" });
  }
}
if (process.argv[2] === "--namespace-init") init(process.argv.slice(3));
else {
  const { test, before, after } = require("node:test"),
    assert = require("node:assert/strict");
  let root, binary, digest, hostNS;
  before(() => {
    assert.equal(
      process.platform,
      "linux",
      "NOT_RUN_LINUX: real Linux >=5.4 kernel proof required; Windows node --check only",
    );
    assert.equal(
      process.getuid(),
      0,
      "NOT_RUN_ROOT: whole reviewed harness must run as root",
    );
    hostNS = fs.readlinkSync("/proc/self/ns/pid");
    root = fs.mkdtempSync(path.join(os.tmpdir(), "phase30-fixed-command-"));
    fs.chmodSync(root, 0o755);
    binary = path.join(root, "fixed-command-probe");
    const result = spawnSync(
      "cc",
      [
        "-std=c11",
        "-D_FORTIFY_SOURCE=2",
        "-O2",
        "-Wall",
        "-Wextra",
        "-Werror",
        "-Wpedantic",
        path.join(__dirname, "fixed-command-probe.c"),
        "-o",
        binary,
      ],
      {
        env,
        shell: false,
        encoding: "utf8",
        timeout: 10000,
        maxBuffer: 16384,
        killSignal: "SIGKILL",
      },
    );
    assert.equal(result.error, undefined);
    assert.equal(result.status, 0, result.stderr);
    fs.chmodSync(binary, 0o755);
    digest = hash(binary);
  });
  after(() => {
    if (root) {
      assert.equal(path.dirname(root), fs.realpathSync(os.tmpdir()));
      assert.ok(path.basename(root).startsWith("phase30-fixed-command-"));
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
  function run(mode) {
    assert.ok(modes.includes(mode));
    const r = spawnSync(
      "unshare",
      [
        "--pid",
        "--fork",
        "--mount-proc",
        "--kill-child=SIGKILL",
        "--",
        process.execPath,
        __filename,
        "--namespace-init",
        binary,
        digest,
        root,
        hostNS,
        mode,
      ],
      {
        env,
        shell: false,
        encoding: "utf8",
        timeout: 9000,
        maxBuffer: 16384,
        killSignal: "SIGKILL",
      },
    );
    assert.equal(r.error, undefined);
    assert.equal(r.status, 0, r.stdout + " " + r.stderr);
    assert.equal(r.stderr, "");
    const lines = r.stdout.trim().split("\n");
    assert.equal(lines.length, 1);
    return JSON.parse(lines[0]);
  }
  test("actual single fixed command requires root reap, both pipe EOF and authoritative ECHILD", () => {
    const r = run("normal");
    assert.equal(r.terminal.status, "FIXED_COMMAND_REAPED");
    assert.equal(r.terminal.rootReaped, true);
    assert.equal(r.terminal.stdoutEof, true);
    assert.equal(r.terminal.stderrEof, true);
    assert.equal(r.terminal.records, 1);
    assert.equal(r.terminal.rootResult, "EXITED");
    assert.equal(r.terminal.rootCode, 0);
    assert.equal(r.terminal.rootSignal, 0);
    assert.equal(r.started, true);
  });
  test("nonzero original command exit7 is closure evidence, not processing success", () => {
    const r = run("nonzero-root");
    assert.equal(r.terminal.status, "FIXED_COMMAND_REAPED");
    assert.equal(r.terminal.rootResult, "EXITED");
    assert.equal(r.terminal.rootCode, 7);
    assert.equal(r.terminal.rootSignal, 0);
    assert.equal(r.terminal.rootReaped, true);
  });
  for (const mode of ["held-stdout", "closed-stdio"])
    test("actual original descendant blocks closure despite " + mode, () => {
      const r = run(mode);
      assert.equal(r.held.rootReaped, true);
      assert.equal(r.held.stdoutEof, mode === "closed-stdio");
      assert.equal(r.held.stderrEof, true);
      assert.equal(r.held.echild, false);
      assert.ok(r.held.records >= 2);
      assert.equal(r.terminal.status, "STOPPED_FIXTURE_REAPED");
      assert.equal(r.terminal.stdoutEof, true);
      assert.equal(r.terminal.stderrEof, true);
    });
  test("private parent EOF permanently seals and drains only original command subtree", () => {
    const r = run("parent-eof");
    assert.equal(r.terminal.status, "STOPPED_FIXTURE_REAPED");
    assert.equal(r.started, true);
  });
  for (const mode of [
    "expired-permit",
    "delayed-reply",
    "starved-parent",
    "delayed-transit",
  ])
    test("immutable deadline does not renew on " + mode, () => {
      const r = run(mode);
      assert.equal(r.terminal.status, "DENIED_UNDISPATCHED");
      assert.equal(r.started, false);
      assert.equal(r.terminal.records, 0);
      if (mode !== "expired-permit")
        assert.ok(r.permitLimit <= r.challenge.cb + 120000);
    });
  for (const mode of [
    "wrong-nonce",
    "worker-done",
    "fork-unknown",
    "pidfd-unknown",
    "pipe-unknown",
  ])
    test("retains UNKNOWN without fabricated closure for " + mode, () => {
      const r = run(mode);
      assert.equal(r.terminal.status, "UNKNOWN");
      const reasons = {
        "wrong-nonce": "CONTROL_IDENTITY",
        "worker-done": "CONTROL_IDENTITY",
        "fork-unknown": "SCRIPTED_FORK_ACK_UNKNOWN",
        "pidfd-unknown": "SCRIPTED_PIDFD_ACK_UNKNOWN",
        "pipe-unknown": "SCRIPTED_PIPE_ACK_UNKNOWN",
      };
      assert.equal(r.terminal.reason, reasons[mode]);
      assert.equal(r.retainedOriginal, true);
      assert.equal(r.namespaceTeardown, true);
      if (["wrong-nonce", "worker-done", "pipe-unknown"].includes(mode))
        assert.equal(r.started, false);
    });
}
