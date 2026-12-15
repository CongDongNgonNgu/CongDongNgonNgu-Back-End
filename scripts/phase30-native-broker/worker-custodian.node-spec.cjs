"use strict";
/* Real owned-Linux fixtures. Namespace teardown is containment, never original closure. */
const fs = require("node:fs"),
  fsp = require("node:fs/promises"),
  path = require("node:path"),
  os = require("node:os"),
  crypto = require("node:crypto");
const { spawnSync, spawn } = require("node:child_process");
const hash = (b) => crypto.createHash("sha256").update(b).digest("hex");
const ENV = Object.freeze({
  PATH: "/usr/sbin:/usr/bin:/sbin:/bin",
  LANG: "C",
  LC_ALL: "C",
});
const modes = [
  "short-original-read",
  "slow-worker-admission",
  "worker-admission-expiry",
  "source",
  "nonroot-source",
  "worker-stderr",
  "setid-broker",
  "late-completion",
  "eof-barrier",
  "deny-broker",
  "deny-worker",
  "abort",
  "pending-gate",
  "pending-handle-close",
  "descendant-stdio",
  "descendant-closed-stdio",
];
const names = [
  "video/mp4.js",
  "video/binary.js",
  "video/avc.js",
  "video/aac.js",
  "video/sample-tables.js",
  "video/metadata.js",
  "validation/metadata.js",
  "validation/validation-error.js",
];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(predicate) {
  const end = performance.now() + 5000;
  while (!predicate()) {
    if (performance.now() >= end) throw Error("OBSERVATION_TIMEOUT");
    await sleep(5);
  }
}
async function init(args) {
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
    () => finish(false, { error: "OWN_NAMESPACE_TIMEOUT" }),
    10000,
  );
  try {
    const [root, hostNs, mode, manifestHash] = args;
    if (
      args.length !== 4 ||
      process.platform !== "linux" ||
      process.getuid() !== 0 ||
      process.pid !== 1 ||
      !modes.includes(mode) ||
      fs.readlinkSync("/proc/self/ns/pid") === hostNs ||
      !/^pid:\[\d+\]$/.test(hostNs)
    )
      throw Error("NAMESPACE_GUARD");
    if (
      fs.realpathSync(root) !== root ||
      path.dirname(root) !== fs.realpathSync(os.tmpdir()) ||
      !path.basename(root).startsWith("phase30-worker-observation-")
    )
      throw Error("OWN_ROOT");
    const wire = fs.readFileSync(path.join(root, "fixture.json"));
    if (hash(wire) !== manifestHash) throw Error("FIXTURE_HASH");
    const manifest = JSON.parse(wire);
    const assert = require("node:assert/strict");
    for (const [relative, pin] of Object.entries(manifest.members)) {
      const file = path.join(root, relative);
      assert.equal(fs.realpathSync(file), file);
      assert.equal(hash(fs.readFileSync(file)), pin);
      assert.ok(!(fs.statSync(file).mode & 0o222));
    }
    const parentFile = path.resolve(
      __dirname,
      "../../dist/attachments/video-processing/controlled-video-worker-custody.js",
    );
    assert.equal(hash(fs.readFileSync(parentFile)), manifest.parentSha256);
    assert.equal(hash(fs.readFileSync(path.join(path.dirname(parentFile), "owned-preflight-scratch.js"))), manifest.parentScratchSha256);
    assert.equal(hash(fs.readFileSync(path.join(path.dirname(parentFile), "diagnostic-parent-profile.js"))), manifest.parentProfileSha256);
    const { createControlledVideoWorkerCustody } = require(
      path.resolve(
        __dirname,
        "../../dist/attachments/video-processing/controlled-video-worker-custody.js",
      ),
    );
    const workerRoot = path.join(root, "graphs", mode),
      config = {
        workerRoot,
        brokerDirectory:
          mode === "setid-broker" ? path.join(root, "setid-broker") : root,
        temporaryRoot: root,
        nodeSha256: manifest.nodeSha256,
        workerSha256:
          manifest.members[
            "graphs/" + mode + "/video-processing/controlled-video-worker.js"
          ],
        brokerSha256:
          manifest.members[
            mode === "setid-broker"
              ? "setid-broker/phase30-worker-custodian"
              : "phase30-worker-custodian"
          ],
        graphSha256: Object.fromEntries(
          names.map((name) => [
            name,
            manifest.members["graphs/" + mode + "/" + name],
          ]),
        ),
      };
    if (mode === "eof-barrier") {
      const handles = [
        process.execPath,
        path.join(workerRoot, "video-processing/controlled-video-worker.js"),
        workerRoot,
        path.join(root, "source.mp4"),
      ].map((p) => fs.openSync(p, "r"));
      const child = spawn(path.join(root, "worker-eof-test"), [], {
        env: ENV,
        stdio: [
          "pipe",
          "pipe",
          "pipe",
          handles[0],
          handles[1],
          "pipe",
          "pipe",
          handles[2],
          handles[3],
          "ignore", "pipe", "pipe",
        ],
      });
      child.stdio[10].end(); child.stdio[11].resume();
      let frames = "",
        terminal,
        ready = false,
        challenge;
      let out = "",
        err = "";
      child.stdio[5].on("data", (b) => {
        out += b;
      });
      child.stdio[6].on("data", (b) => {
        err += b;
      });
      child.stdout.on("data", (b) => {
        frames += b;
        let end;
        while ((end = frames.indexOf("\n")) >= 0) {
          const r = JSON.parse(frames.slice(0, end));
          frames = frames.slice(end + 1);
          if (r.status === "CHALLENGE") {
            challenge = r;
            child.stdin.write(
              "PERMIT 0 " + r.nonce + " " + (r.clockUs + 1000000) + "\n",
            );
          } else if (r.status === "PREFORK_EOF_READY") {
            ready = true;
            child.stdin.end();
          } else terminal = r;
        }
      });
      await new Promise((resolve, reject) => {
        child.once("error", reject);
        child.once("close", (code, signal) =>
          code === 0 && !signal ? resolve() : reject(Error("EOF_BROKER_CLOSE")),
        );
      });
      for (const fd of handles) fs.closeSync(fd);
      assert.equal(ready, true);
      assert.equal(terminal.status, "STOPPED_NO_FORK");
      assert.equal(terminal.nonce, challenge.nonce);
      assert.equal(out, "");
      assert.equal(err, "");
      finish(true, { mode, originalObserved: true, actualReceivedEOF: true });
      return;
    }
    if (mode === "nonroot-source") {
      fs.chownSync(root, 65534, 65534);
      process.setgid(65534);
      process.setuid(65534);
      assert.equal(process.getuid(), 65534);
    }

    if (mode === "setid-broker") {
      const fixture = fs.statSync(
          path.join(config.brokerDirectory, "phase30-worker-custodian"),
        ),
        base = fs.statSync(path.join(root, "phase30-worker-custodian"));
      assert.equal(fixture.mode & 0o6000, 0o4000);
      assert.equal(base.mode & 0o6000, 0);
      assert.notEqual(fixture.ino, base.ino);
    }
    const originalOpen = fsp.open;
    let originalReadCalls=0,maximumReadRequest=0;
    if(mode === "short-original-read") fsp.open=async function(file,...rest){const handle=await originalOpen.call(this,file,...rest);if(file===process.execPath){const read=handle.read.bind(handle);handle.read=(buffer,offset,length,position)=>{originalReadCalls++;maximumReadRequest=Math.max(maximumReadRequest,length);return read(buffer,offset,Math.min(length,32768),position);};}return handle;};
    let releaseClose,
      actualHandleClose = false,
      closeSeen = false;
    const closeGate = new Promise((r) => {
      releaseClose = r;
    });
    if (mode === "pending-handle-close")
      fsp.open = async function (file, ...rest) {
        const handle = await originalOpen.call(this, file, ...rest);
        if (file === path.join(root, "phase30-worker-custodian")) {
          const originalClose = handle.close.bind(handle);
          handle.close = async () => {
            closeSeen = true;
            await closeGate;
            await originalClose();
            actualHandleClose = true;
          };
        }
        return handle;
      };
    const manager = createControlledVideoWorkerCustody(config),
      controller = new AbortController();
    let brokerGates = 0,
      workerGates = 0,
      releaseGate;
    const gate = new Promise((r) => {
      releaseGate = r;
    });
    const deadline = performance.now() + (mode === "slow-worker-admission" ? 4000 : mode === "worker-admission-expiry" ? 1000 : 2500);
    const h = manager.prepare(Buffer.from(manifest.source, "base64"), {
      owner: {},
      signal: controller.signal,
      deadline,
      admitBroker: async () => {
        brokerGates++;
        if (mode === "deny-broker") throw Error("DENIED");
        return deadline;
      },
      admitWorker: async () => {
        workerGates++;
        if (["slow-worker-admission", "worker-admission-expiry"].includes(mode)) await sleep(1800);
        if (mode === "deny-worker" || mode === "pending-handle-close")
          throw Error("DENIED");
        if (mode === "pending-gate") await gate;
        if (mode === "abort") controller.abort();
        return deadline;
      },
    });
    let result,
      failed = false,
      foreground = false,
      observed = false;
    manager.observeOriginal(h).then(() => {
      observed = true;
    });
    const run = manager.run(h).then(
      (value) => {
        result = value;
        foreground = true;
      },
      () => {
        failed = true;
        foreground = true;
      },
    );
    if (mode === "pending-gate") {
      await until(() => workerGates === 1);
      controller.abort();
      await until(() => foreground);
      await sleep(60);
      assert.equal(observed, false);
      assert.equal(manager.hasUnsettled(h), true);
      releaseGate();
    }
    if (mode === "worker-admission-expiry") {
      await until(() => workerGates === 1); await until(() => foreground);
      assert.equal(observed, false); assert.equal(manager.hasUnsettled(h), true);
    }
    if (mode === "pending-handle-close") {
      await until(() => closeSeen && workerGates === 1);
      await sleep(80);
      assert.equal(observed, false);
      assert.equal(actualHandleClose, false);
      releaseClose();
    }
    if (mode.startsWith("descendant-")) {
      await sleep(200);
      assert.equal(observed, false);
      assert.equal(manager.hasUnsettled(h), true);
    }
    await run;
    const receipt = await manager.observeOriginal(h),
      closure = manager.inspectClosure(h, receipt);
    assert.equal(manager.hasUnsettled(h), false);
    if (["source", "nonroot-source", "slow-worker-admission", "short-original-read"].includes(mode)) {
      assert.equal(failed, false);
      assert.equal(result.state, "SOURCE_VALIDATED_PENDING_NATIVE");
      assert.equal(result.next, "SOURCE_PROBE");
      assert.equal(
        result.sourceBytes,
        Buffer.from(manifest.source, "base64").length,
      );
      assert.equal(closure, "OWNED_WORKER_REAPED");
    } else {
      assert.equal(failed, true);
      assert.equal(result, undefined);
      if (mode === "deny-broker" || mode === "setid-broker") {
        assert.equal(workerGates, 0);
        assert.equal(closure, "NO_BROKER_DISPATCH");
      } else if (
        [
          "deny-worker",
          "worker-admission-expiry",
          "pending-handle-close",
          "pending-gate",
          "abort",
        ].includes(mode)
      )
        assert.equal(closure, "NO_WORKER_FORK");
      else assert.equal(closure, "OWNED_WORKER_REAPED");
    }
    if(mode === "short-original-read"){assert.ok(originalReadCalls>=Math.ceil(fs.statSync(process.execPath).size/32768)+1);assert.ok(maximumReadRequest>32768&&maximumReadRequest<=1048576);}
    if (mode === "pending-handle-close") assert.equal(actualHandleClose, true);
    assert.deepEqual(
      fs
        .readdirSync(root, { withFileTypes: true })
        .filter(
          (entry) =>
            entry.isDirectory() && entry.name.startsWith("phase30-worker-"),
        )
        .map((entry) => entry.name),
      [],
    );
    fsp.open = originalOpen;

    finish(true, {
      mode,
      closure,
      failed,
      brokerGates,
      workerGates, originalReadCalls, maximumReadRequest,
      originalObserved: true,
      parentSha256: manifest.parentSha256,
      role: "NODE_WORKER_SOURCE_VALIDATION",
    });
  } catch (e) {
    finish(false, { error: e.message });
  }
}
if (process.argv[2] === "--namespace-init") void init(process.argv.slice(3));
else {
  const { test, before, after } = require("node:test"),
    assert = require("node:assert/strict");
  let root, hostNs, pin;
  before(async () => {
    assert.equal(
      process.platform,
      "linux",
      "NOT_RUN_LINUX: actual Linux pidfd/subreaper/close_range proof required",
    );
    assert.equal(
      process.getuid(),
      0,
      "NOT_RUN_ROOT: invoke whole reviewed harness using sudo/env-cleared",
    );
    const {
      verifyWorkerPackage,
    } = require("../package-phase30-worker-custodian.cjs");
    const dist = path.resolve(__dirname, "../../dist/attachments");
    const artifact = await verifyWorkerPackage(
      path.join(dist, "processors", "worker"),
      process.env.PHASE30_WORKER_BROKER_SHA256,
    );
    console.log("WORKER_PACKAGE_VERIFIED=" + JSON.stringify(artifact.manifest));
    root = fs.mkdtempSync(
      path.join(os.tmpdir(), "phase30-worker-observation-"),
    );
    fs.chmodSync(root, 0o700);
    hostNs = fs.readlinkSync("/proc/self/ns/pid");
    const members = {};
    function put(relative, bytes, mode = 0o444) {
      const target = path.join(root, relative);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, bytes, { flag: "wx", mode });
      members[relative] = hash(bytes);
    }
    put(
      "phase30-worker-custodian",
      fs.readFileSync(artifact.binaryPath),
      0o555,
    );
    // Exclusive setid fixture: failure cannot mutate the shared approved broker.
    put(
      "setid-broker/phase30-worker-custodian",
      fs.readFileSync(path.join(root, "phase30-worker-custodian")),
      0o4555,
    );
    fs.chmodSync(
      path.join(root, "setid-broker/phase30-worker-custodian"),
      0o4555,
    );
    const cc = spawnSync(
      "/usr/bin/cc",
      [
        "-std=c11",
        "-D_FORTIFY_SOURCE=2",
        "-O2",
        "-Wall",
        "-Wextra",
        "-Werror",
        "-Wpedantic",
        "-DWORKER_CUSTODY_TEST_EOF_BARRIER",
        path.join(__dirname, "worker-custodian.c"),
        "-o",
        path.join(root, "worker-eof-test"),
      ],
      {
        env: ENV,
        encoding: "utf8",
        timeout: 10000,
        killSignal: "SIGKILL",
        maxBuffer: 16384,
      },
    );
    assert.equal(cc.error, undefined);
    assert.equal(cc.status, 0, cc.stderr);
    fs.chmodSync(path.join(root, "worker-eof-test"), 0o555);
    members["worker-eof-test"] = hash(
      fs.readFileSync(path.join(root, "worker-eof-test")),
    );
    const entry = fs.readFileSync(
      path.join(dist, "video-processing/controlled-video-worker.js"),
    );
    for (const mode of modes) {
      for (const name of names)
        put(
          "graphs/" + mode + "/" + name,
          fs.readFileSync(path.join(dist, name)),
        );
      let main = entry;
      if (mode === "slow-worker-admission") main = Buffer.concat([Buffer.from("setTimeout(()=>{},1000);\n"), entry]);
      if (mode === "worker-stderr")
        main = Buffer.concat([
          Buffer.from('process.stderr.write("diagnostic");\n'),
          entry,
        ]);
      if (mode === "late-completion")
        main = Buffer.concat([
          Buffer.from("setTimeout(()=>{},10000);\n"),
          entry,
        ]);
      // Closed test-only staged scripts exercise actual descendant ownership. These hashes are NOT approved app-code pins.
      if (mode.startsWith("descendant-")) {
        const stdio =
          mode === "descendant-stdio" ? "['ignore',1,2]" : "'ignore'";
        main = Buffer.concat([
          Buffer.from(
            "require('node:child_process').spawn(process.execPath,['-e','setTimeout(()=>{},30000)'],{stdio:" +
              stdio +
              "}).unref();\n",
          ),
          entry,
        ]);
      }
      put(
        "graphs/" + mode + "/video-processing/controlled-video-worker.js",
        main,
      );
    }
    const { syntheticMp4 } = require(
      path.join(dist, "video/synthetic-fixtures.js"),
    );
    put("source.mp4", Buffer.from(syntheticMp4.videoOnly.base64, "base64"));
    const manifest = {
      members,
      nodeSha256: hash(fs.readFileSync(process.execPath)),
      parentScratchSha256: hash(fs.readFileSync(path.join(dist, "video-processing/owned-preflight-scratch.js"))),
      parentProfileSha256: hash(fs.readFileSync(path.join(dist, "video-processing/diagnostic-parent-profile.js"))),
      parentSha256: hash(
        fs.readFileSync(
          path.join(
            dist,
            "video-processing/controlled-video-worker-custody.js",
          ),
        ),
      ),
      source: syntheticMp4.videoOnly.base64,
    };
    const bytes = Buffer.from(JSON.stringify(manifest));
    fs.writeFileSync(path.join(root, "fixture.json"), bytes, {
      flag: "wx",
      mode: 0o444,
    });
    pin = hash(bytes);
  });
  after(() => {
    if (root) {
      assert.equal(path.dirname(root), fs.realpathSync(os.tmpdir()));
      assert.ok(path.basename(root).startsWith("phase30-worker-observation-"));
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
  for (const mode of modes)
    test("original controlled worker " + mode, () => {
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
          root,
          hostNs,
          mode,
          pin,
        ],
        {
          env: ENV,
          shell: false,
          encoding: "utf8",
          timeout: 12000,
          killSignal: "SIGKILL",
          maxBuffer: 16384,
        },
      );
      assert.equal(r.error, undefined);
      assert.equal(r.signal, null);
      assert.equal(r.status, 0, r.stdout + " " + r.stderr);
      assert.equal(r.stderr, "");
      const rows = r.stdout.trim().split("\n");
      assert.equal(rows.length, 1);
      const result = JSON.parse(rows[0]);
      assert.equal(result.originalObserved, true);
      assert.equal(result.mode, mode);
    });
}
