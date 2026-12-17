"use strict";
// Real compiled source port + original C child only. No injected quiet promise.
const fs = require("node:fs"), path = require("node:path"), os = require("node:os"), crypto = require("node:crypto");
const childProcess = require("node:child_process");
const { spawn, spawnSync } = childProcess;
const modes = Object.freeze(["ffmpeg-audit-backpressure-abort", "binding-copy-abort", "binding-audit-abort", "binding-copy-expiry", "binding-audit-expiry", "slow-broker-admission", "slow-command-admission", "broker-gate-expiry", "command-gate-expiry", "starved-command-expiry", "delayed-challenge", "one-second-native-cap", "widen-command", "nonfinite-command", "success", "unprivileged", "broker-denied", "command-denied", "pending-gate-abort", "native-abort", "native-deadline", "late-original", "unknown-original", "wrong-broker-pin", "binding-success", "binding-denied", "binding-pending-gate-abort", "ffmpeg-version", "ffprobe-version", "ffmpeg-denied", "ffprobe-denied", "ffmpeg-cross-kind", "ffprobe-cross-kind", "broker-close-pending", "sequence-success", "sequence-denied-ffmpeg", "sequence-denied-ffprobe", "sequence-time-late"]);
const compileFlags = Object.freeze({ "one-second-native-cap": "NATIVE_TIME_TEST_HOLD_EXEC", "native-abort": "NATIVE_TIME_TEST_HOLD_EXEC", "native-deadline": "NATIVE_TIME_TEST_HOLD_EXEC", "late-original": "NATIVE_TIME_TEST_LATE_COMPLETION", "unknown-original": "NATIVE_TIME_TEST_FORK_ACK_UNKNOWN", "sequence-time-late": "NATIVE_TIME_TEST_LATE_COMPLETION" });
const environment = Object.freeze({ PATH: "/usr/sbin:/usr/bin:/sbin:/bin", LANG: "C", LC_ALL: "C" });
const hash = bytes => crypto.createHash("sha256").update(bytes).digest("hex");
const moduleFile = path.resolve(__dirname, "../../dist/attachments/video-processing/native-time-observer.js");
const timeFile = path.resolve(__dirname, "../../dist/attachments/video-processing/native-time.js");
async function namespaceInit(args, supervisor = false) {
  let done = false;
  const finish = (ok, value) => { if (done) return; done = true; clearTimeout(watchdog); process.stdout.write(JSON.stringify(value) + "\n", () => process.exit(ok ? 0 : 1)); };
  const watchdog = setTimeout(() => finish(false, { harnessError: "OWNED_NAMESPACE_TIMEOUT" }), 5000);
  try {
    const [root, hostNs, mode, brokerHash] = args;
    const uid = supervisor ? 65534 : 0;
    if (args.length !== 4 || process.platform !== "linux" || process.getuid() !== uid ||
        (supervisor ? process.pid <= 1 || process.ppid !== 1 : process.pid !== 1) || !modes.includes(mode) ||
        !/^pid:\[\d+\]$/.test(hostNs) || fs.readlinkSync("/proc/self/ns/pid") === hostNs ||
        !/^[a-f0-9]{64}$/.test(brokerHash)) throw Error("NAMESPACE");
    if (fs.realpathSync(root) !== root || path.dirname(root) !== fs.realpathSync(os.tmpdir()) || !path.basename(root).startsWith("phase30-time-parent-")) throw Error("ROOT");
    const tool = mode.startsWith("ffmpeg-") ? "ffmpeg" : mode.startsWith("ffprobe-") ? "ffprobe" : "time";
    const brokerDirectory = path.join(root, tool !== "time" ? mode.endsWith("cross-kind") ? mode : tool : compileFlags[mode] ? mode : "base");
    const executable = path.join(brokerDirectory, tool === "time" ? "native-time-broker" : "native-" + tool + "-version-broker");
    if (!fs.lstatSync(executable).isFile() || fs.realpathSync(executable) !== executable || hash(fs.readFileSync(executable)) !== brokerHash) throw Error("BROKER");
    const sourceReceipt = JSON.parse(fs.readFileSync(path.join(root, "source-receipt.json"), "utf8"));
    const sourceNames = ["observer-harness.cjs", "source/video-resource-observation.js", "source/diagnostic-parent-profile.js", "source/owned-preflight-scratch.js", "source/job-archival-verification.js", "source/native-time-observer.js", "source/native-time.js", "source/native-memory.js", "source/time-version-admission.js", "source/video-command-admission.js", "source/native-identity.js", "source/native-distribution.js", "version-broker-pins.json"];
    if (Object.keys(sourceReceipt).length !== sourceNames.length) throw Error("STAGED_SOURCE_RECEIPT");
    for (const name of sourceNames) { if (!/^[a-f0-9]{64}$/.test(sourceReceipt[name]) || hash(fs.readFileSync(path.join(root, name))) !== sourceReceipt[name]) throw Error("STAGED_SOURCE_HASH"); }
    if (mode === "unprivileged" && !supervisor) {
      const child = spawn(process.execPath, [path.join(root, "observer-harness.cjs"), "--observer-init", ...args], { cwd: root, env: environment, uid: 65534, gid: 65534, shell: false, stdio: ["ignore", "pipe", "pipe"] });
      let output = "", diagnostic = "";
      child.on("error", () => finish(false, { harnessError: "SUPERVISOR_SPAWN" }));
      child.stdout.on("data", b => { output += b.toString("utf8"); if (output.length > 32768) finish(false, { harnessError: "SUPERVISOR_BOUND" }); });
      child.stderr.on("data", b => { diagnostic += b.toString("utf8"); if (diagnostic.length > 1024) finish(false, { harnessError: "SUPERVISOR_STDERR" }); });
      child.on("close", (code, signal) => { try { if (code !== 0 || signal !== null || diagnostic || output.trim().split("\n").length !== 1) throw Error("SUPERVISOR"); finish(true, JSON.parse(output)); } catch { let cause = diagnostic.match(/\b(?:MODULE_NOT_FOUND|EACCES|ENOENT|ERR_[A-Z_]+)\b/)?.[0]; try { const inner = JSON.parse(output); if (typeof inner.harnessError === "string" && /^[A-Z_]{1,80}$/.test(inner.harnessError)) cause = inner.harnessError; } catch {} finish(false, { harnessError: "SUPERVISOR_RESULT", childCode: code, childSignal: signal, cause: cause || "UNCLASSIFIED" }); } });
      return;
    }
    const { createNativeTimeObserver, createFfmpegVersionObserver, createFfprobeVersionObserver } = require(path.join(root, "source", "native-time-observer.js"));
    // Legacy synchronous native verification may not be called by this source port.
    childProcess.spawnSync = () => { throw Error("FORBIDDEN_SYNC_NATIVE"); };
    if (mode.startsWith("binding-")) {
      const { createTimeVersionAdmission } = require(path.join(root, "source", "time-version-admission.js"));
      const heldPreparation = ["binding-copy-expiry", "binding-audit-expiry", "binding-copy-abort", "binding-audit-abort"].includes(mode);
      const abortPreparation = heldPreparation && mode.endsWith("-abort");
      const channel = {}, calls = [], abort = new AbortController(), deadline = performance.now() + (abortPreparation ? 5000 : heldPreparation ? 500 : 800);
      let releasePreparation, preparationBlocked = false;
      if (heldPreparation) {
        const originalSpawn = childProcess.spawn;
        childProcess.spawn = (...args) => {
          const child = originalSpawn(...args);
          if (args[0] === "/proc/self/fd/7") {
            if (mode.startsWith("binding-copy-")) {
              const input = child.stdio[3], originalEnd = input.end.bind(input);
              input.end = (...values) => { preparationBlocked=true; releasePreparation=()=>originalEnd(...values); return input; };
            } else {
              const audit = child.stdio[4], originalResume = audit.resume.bind(audit);
              audit.pause(); audit.resume=()=>audit; preparationBlocked=true;
              releasePreparation=()=>{audit.resume=originalResume; return originalResume();};
            }
          }
          return child;
        };
      }
      let originalTicket, originalRequest, releaseGate;
      const pending = new Promise(resolve => { releaseGate = resolve; });
      const fresh = (phase, ticket, request) => {
        if (ticket !== originalTicket || request.kind !== "TIME_VERSION" || request.sequence !== 0 || request.nonce !== originalRequest.nonce) throw Error("BOUND_TICKET_REQUEST");
        calls.push(phase);
        if (mode === "binding-denied" && phase === "COMMAND") throw Error("DENIED");
        if (mode === "binding-pending-gate-abort" && phase === "COMMAND") return pending;
        return Promise.resolve(deadline);
      };
      const manager = createTimeVersionAdmission({ owner: {}, channel, signal: abort.signal, deadline,
        configuration: { processorsDirectory: path.join(root, "processors"), brokerDirectory, brokerSha256: brokerHash },
        admitBroker: (ticket, request) => fresh("BROKER", ticket, request),
        admitCommand: (ticket, request) => fresh("COMMAND", ticket, request) });
      const offer = manager.offerTime(); originalTicket = offer.ticket; originalRequest = offer.request;
      const original = manager.observeOriginal(offer.ticket);
      let settled = false; void original.then(() => { settled = true; });
      await manager.request(channel, offer.request);
      if (heldPreparation) {
        if(abortPreparation){const until=performance.now()+1000;while(!preparationBlocked){if(performance.now()>=until)throw Error("PREPARATION_BARRIER");await new Promise(resolve=>setTimeout(resolve,1));}abort.abort();}
        const result=await manager.result(offer.ticket).then(()=>({ok:true}),e=>({ok:false,code:e.message}));
        await new Promise(resolve=>setTimeout(resolve,30));
        const retainedAfterForeground=preparationBlocked&&!settled&&manager.hasUnsettled(offer.ticket);
        let successorDenied=false;try{manager.offerTime();}catch{successorDenied=true;}
        if(typeof releasePreparation!=="function")throw Error("PREPARATION_NOT_HELD");
        releasePreparation();const receipt=await original;
        return finish(true,{result,retainedAfterForeground,successorDenied,calls,kind:manager.inspectClosure(offer.ticket,receipt),unsettled:manager.hasUnsettled(offer.ticket)});
      }
      if (mode === "binding-pending-gate-abort") {
        const bound = performance.now() + 500;
        while (!calls.includes("COMMAND")) { if (performance.now() >= bound) throw Error("BOUND_GATE_TIMEOUT"); await new Promise(resolve => setTimeout(resolve, 1)); }
        abort.abort();
        const result = await manager.result(offer.ticket).then(() => ({ ok: true }), e => ({ ok: false, code: e.message }));
        await new Promise(resolve => setTimeout(resolve, 30));
        const retainedPendingGate = !settled && manager.hasUnsettled(offer.ticket);
        releaseGate(deadline);
        const receipt = await original; await Promise.resolve(); await Promise.resolve();
        return finish(true, { result, retainedPendingGate, kind: manager.inspectClosure(offer.ticket, receipt), state: manager.state, calls, unsettled: manager.hasUnsettled(offer.ticket) });
      }
      const result = await manager.result(offer.ticket).then(value => ({ ok: true, version: value.version }), e => ({ ok: false, code: e.message }));
      const receipt = await original;
      await Promise.resolve(); await Promise.resolve();
      let foreignRejected = false; try { manager.inspectClosure(offer.ticket, { ...receipt }); } catch { foreignRejected = true; }
      return finish(true, { result, kind: manager.inspectClosure(offer.ticket, receipt), state: manager.state, calls, foreignRejected, unsettled: manager.hasUnsettled(offer.ticket) });
    }
    if (mode.startsWith("sequence-")) {
      const { createVideoVersionAdmission } = require(path.join(root, "source", "time-version-admission.js"));
      const pins = JSON.parse(fs.readFileSync(path.join(root, "version-broker-pins.json"), "utf8"));
      if (Object.keys(pins).length !== 4 || !["time", "ffmpeg", "ffprobe", "lateTime"].every(key => /^[a-f0-9]{64}$/.test(pins[key]))) throw Error("VERSION_PINS");
      const channel = {}, signal = new AbortController().signal, deadline = performance.now() + 5000, calls = [], results = [], originals = [];
      let current;
      const fresh = (phase, ticket, request, limit) => {
        if (!current || ticket !== current.ticket || request !== current.request || !["TIME_VERSION", "FFMPEG_VERSION", "FFPROBE_VERSION"].includes(request.kind) || request.sequence !== results.length || !Number.isFinite(limit) || limit > deadline || limit <= performance.now()) throw Error("SEQUENCE_GATE");
        const previous = calls.find(value => value.sequence === request.sequence); if (previous && previous.limit !== limit) throw Error("SEQUENCE_GATE_RENEWAL");
        calls.push({ phase, kind: request.kind, sequence: request.sequence, nonce: request.nonce, limit });
        if (phase === "COMMAND" && (mode === "sequence-denied-ffmpeg" && request.sequence === 1 || mode === "sequence-denied-ffprobe" && request.sequence === 2)) throw Error("DENIED");
        return Promise.resolve(limit);
      };
      const manager = createVideoVersionAdmission({ owner: {}, channel, signal, deadline,
        configuration: { processorsDirectory: path.join(root, "processors"), brokerDirectory: path.join(root, mode === "sequence-time-late" ? mode : "version-sequence"), timeBrokerSha256: mode === "sequence-time-late" ? pins.lateTime : pins.time, ffmpegVersionBrokerSha256: pins.ffmpeg, ffprobeVersionBrokerSha256: pins.ffprobe },
        admitBroker: (ticket, request, limit) => fresh("BROKER", ticket, request, limit),
        admitCommand: (ticket, request, limit) => fresh("COMMAND", ticket, request, limit) });
      let retainedAfterForeground = false, successorDeniedBeforeOriginal = false;
      for (let sequence = 0; sequence < 3; sequence++) {
        const offer = manager.offerNextVersion(); current = offer;
        if (offer.request.kind !== ["TIME_VERSION", "FFMPEG_VERSION", "FFPROBE_VERSION"][sequence] || offer.request.sequence !== sequence) throw Error("SEQUENCE_OFFER");
        const original = manager.observeOriginal(offer.ticket); await manager.request(channel, offer.request);
        const result = await manager.result(offer.ticket).then(value => ({ ok: true, version: value.version }), e => ({ ok: false, code: e.message }));
        if (!result.ok) { retainedAfterForeground = manager.hasUnsettled(offer.ticket); try { manager.offerNextVersion(); } catch { successorDeniedBeforeOriginal = true; } }
        const receipt = await original; originals.push({ ticket: offer.ticket, receipt });
        results.push({ result, kind: manager.inspectClosure(offer.ticket, receipt), unsettled: manager.hasUnsettled(offer.ticket) });
        if (!result.ok) break;
      }
      let unsupportedDenied = false, foreignReceiptDenied = false; try { manager.offerNextVersion(); } catch { unsupportedDenied = true; }
      if (originals.length > 1) try { manager.inspectClosure(originals[0].ticket, originals[1].receipt); } catch { foreignReceiptDenied = true; }
      return finish(true, { results, calls, foreignReceiptDenied, versionsComplete: manager.versionsComplete, state: manager.state, unsupportedDenied, retainedAfterForeground, successorDeniedBeforeOriginal });
    }
    let releaseBrokerClose, brokerCloseReached = false, brokerHasClosed = false;
    if (mode === "broker-close-pending") {
      const promises = require("node:fs/promises"), originalOpen = promises.open, originalSpawn = childProcess.spawn;
      const heldClose = new Promise(resolve => { releaseBrokerClose = resolve; });
      promises.open = async (...args) => {
        const handle = await originalOpen(...args);
        if (args[0] === executable) {
          const originalClose = handle.close.bind(handle);
          handle.close = () => { brokerCloseReached = true; return heldClose.then(() => originalClose()); };
        }
        return handle;
      };
      childProcess.spawn = (...args) => {
        const child = originalSpawn(...args);
        if (args[0] === "/proc/self/fd/7") child.once("close", () => { brokerHasClosed = true; });
        return child;
      };
    }
    if (mode === "delayed-challenge") {
      const originalSpawn = childProcess.spawn;
      childProcess.spawn = (...args) => {
        const child = originalSpawn(...args);
        if (args[0] === "/proc/self/fd/7") { child.stdout.pause(); setTimeout(() => child.stdout.resume(), 1200); }
        return child;
      };
    }
    let heldAudit,releaseAudit,auditBytes=0,auditEnd=false,auditChildClosed=false;
    const auditDigest=crypto.createHash('sha256');
    if(mode==='ffmpeg-audit-backpressure-abort'){
      const originalSpawn=childProcess.spawn;
      childProcess.spawn=(...args)=>{const child=originalSpawn(...args);if(args[0]==='/proc/self/fd/7'){
        heldAudit=child.stdio[4];const resume=heldAudit.resume.bind(heldAudit);heldAudit.pause();heldAudit.resume=()=>heldAudit;
        heldAudit.on('data',chunk=>{auditBytes+=chunk.length;auditDigest.update(chunk);});heldAudit.once('end',()=>{auditEnd=true;});
        releaseAudit=()=>{heldAudit.resume=resume;resume();};heldAudit.read(0);child.once('close',()=>{auditChildClosed=true;});
      }return child;};
    }
    const factory = tool === "time" ? createNativeTimeObserver : tool === "ffmpeg" ? createFfmpegVersionObserver : createFfprobeVersionObserver;
    const observer = factory({ processorsDirectory: path.join(root, "processors"), brokerDirectory, brokerSha256: mode === "wrong-broker-pin" ? "0".repeat(64) : brokerHash });
    const extended = ["ffmpeg-audit-backpressure-abort", "slow-broker-admission", "slow-command-admission", "delayed-challenge", "one-second-native-cap", "widen-command", "nonfinite-command"].includes(mode);
    const expiresInGate = ["broker-gate-expiry", "command-gate-expiry", "starved-command-expiry"].includes(mode);
    const abort = new AbortController(), deadline = performance.now() + (mode === "native-deadline" ? 150 : extended ? 5000 : expiresInGate ? 500 : 800);
    let brokerCalls = 0, commandCalls = 0, releaseGate;
    const pending = new Promise(resolve => { releaseGate = resolve; });
    const invocation = observer.prepare({
      signal: abort.signal, deadline,
      admitBroker: async () => { brokerCalls++; if (mode === "broker-denied") throw Error("DENIED"); if (["slow-broker-admission", "broker-gate-expiry"].includes(mode)) await new Promise(resolve => setTimeout(resolve, 1200)); return mode === "widen-command" ? deadline - 100 : deadline; },
      admitCommand: async () => { commandCalls++; if (mode === "command-denied" || mode === "broker-close-pending" || mode.endsWith("-denied")) throw Error("DENIED"); if (mode === "pending-gate-abort") return pending; if (["slow-command-admission", "command-gate-expiry"].includes(mode)) await new Promise(resolve => setTimeout(resolve,1200)); if (mode === "starved-command-expiry") { const until=performance.now()+1000; while(performance.now()<until) {} } return mode === "nonfinite-command" ? Infinity : deadline; },
    });
    const original = observer.observeOriginal(invocation);
    let originalSettled = false;
    void original.then(() => { originalSettled = true; });
    const foreground = observer.run(invocation).then(value => ({ ok: true, version: value.version }), e => ({ ok: false, code: e.message }));
    const until = async state => { const bound = performance.now() + 500; while (observer.state(invocation) !== state) { if (performance.now() >= bound) throw Error("STATE_" + state); await new Promise(resolve => setTimeout(resolve, 1)); } };
    let retainedPendingGate = false, retainedAfterForeground = false;
    if(mode==='ffmpeg-audit-backpressure-abort'){
      const bound=performance.now()+1500;while(!heldAudit||heldAudit.readableLength===0){if(performance.now()>=bound)throw Error('AUDIT_NOT_BUFFERED');await new Promise(resolve=>setTimeout(resolve,1));}
      await new Promise(resolve=>setTimeout(resolve,40));const bufferedBytes=heldAudit.readableLength;abort.abort();const result=await foreground;
      await new Promise(resolve=>setTimeout(resolve,30));const retainedAfterForeground=!originalSettled&&!auditChildClosed&&observer.hasUnsettled(invocation);
      releaseAudit();const receipt=await original,pin=require(path.join(root,'source/native-identity.js')).MINIMAL_NATIVE.ffmpeg;
      const completeAudit=auditEnd&&auditBytes===pin.bytes&&auditDigest.digest('hex')===pin.sha256;
      return finish(true,{result,bufferedBytes,retainedAfterForeground,completeAudit,kind:observer.inspectClosure(invocation,receipt),brokerCalls,commandCalls,unsettled:observer.hasUnsettled(invocation)});
    }
    if (mode === "pending-gate-abort") {
      await until("COMMAND_GATE"); abort.abort();
      const result = await foreground;
      await new Promise(resolve => setTimeout(resolve, 30));
      retainedPendingGate = !originalSettled && observer.hasUnsettled(invocation);
      releaseGate(deadline);
      const closure = await original;
      return finish(true, { result, kind: observer.inspectClosure(invocation, closure), retainedPendingGate, brokerCalls, commandCalls, unsettled: observer.hasUnsettled(invocation) });
    }
    if (mode === "native-abort") { await until("COMMAND_STARTED"); abort.abort(); }
    const result = await foreground;
    if (mode === "broker-close-pending") {
      const bound = performance.now() + 500;
      while (!brokerHasClosed) { if (performance.now() >= bound) throw Error("BROKER_CLOSE_TIMEOUT"); await new Promise(resolve => setTimeout(resolve, 1)); }
      await new Promise(resolve => setTimeout(resolve, 30));
      const retainedOriginalClose = brokerCloseReached && !originalSettled && observer.hasUnsettled(invocation);
      releaseBrokerClose();
      const closure = await original;
      return finish(true, { result, brokerHasClosed, retainedOriginalClose, kind: observer.inspectClosure(invocation, closure), unsettled: observer.hasUnsettled(invocation) });
    }
    if (mode === "unknown-original" || mode.endsWith("cross-kind")) {
      await new Promise(resolve => setTimeout(resolve, 30));
      if (originalSettled || !observer.hasUnsettled(invocation) || observer.state(invocation) !== "UNKNOWN") throw Error("UNKNOWN_RELEASED");
      return finish(true, { result, retainedOriginal: true, namespaceTeardown: true, brokerCalls, commandCalls });
    }
    if (["late-original", "broker-gate-expiry", "command-gate-expiry"].includes(mode)) retainedAfterForeground = !originalSettled && observer.hasUnsettled(invocation);
    const closure = await original;
    let resources;if(result.ok){resources=observer.resourceObservation(invocation,closure);const scratch=observer.scratchObservation(invocation,closure);if(scratch.nativeBytes<1||Object.values(scratch).reduce((a,b)=>a+b,0)>67108864)throw Error("SCRATCH_OBSERVATION");if(resources.selfPeakBytes<1||resources.rootPeakBytes<1)throw Error("RESOURCE_POSITIVE");}
    finish(true, { resources, result, kind: observer.inspectClosure(invocation, closure), retainedAfterForeground, brokerCalls, commandCalls, unsettled: observer.hasUnsettled(invocation), uid: process.getuid(), parentPid: process.pid });
  } catch (e) {
    finish(false, { harnessError: typeof e?.message === "string" && /^(?:STATE_|AUDIT_)[A-Z_]+$/.test(e.message) ? e.message : "ORIGINAL_PARENT_OBSERVER" });
  }
}
if (process.argv[2] === "--namespace-init" || process.argv[2] === "--observer-init") namespaceInit(process.argv.slice(3), process.argv[2] === "--observer-init");
else {
  const { test, before, after } = require("node:test"), assert = require("node:assert/strict");
  let root, hostNs, binaries;
  before(async () => {
    assert.equal(process.platform, "linux", "NOT_RUN_LINUX: actual original observer tests require Linux");
    assert.equal(process.getuid(), 0, "Whole owned namespace harness must be root");
    assert.ok(process.env.PHASE30_PROCESSOR_DIR, "Authenticated processor directory required");
    assert.ok(fs.existsSync(moduleFile), "Build actual source port before kernel tests");
    const policy = require(timeFile), source = fs.realpathSync(process.env.PHASE30_PROCESSOR_DIR);
    policy.verifyNativeTimeFiles(source);
    assert.match(process.env.PHASE30_BROKER_SHA256 || "", /^[a-f0-9]{64}$/, "Explicit build-observed broker pin required");
    const packaged = await require("../package-phase30-native-broker.cjs").verifyPackage(source, process.env.PHASE30_BROKER_SHA256);
    hostNs = fs.readlinkSync("/proc/self/ns/pid");
    root = fs.mkdtempSync(path.join(os.tmpdir(), "phase30-time-parent-")); fs.chmodSync(root, 0o755);
    fs.mkdirSync(path.join(root, "source"), { mode: 0o755 });
    const staged = { "source/owned-preflight-scratch.js":path.join(path.dirname(timeFile),"owned-preflight-scratch.js"), "source/diagnostic-parent-profile.js":path.join(path.dirname(timeFile),"diagnostic-parent-profile.js"), "source/video-resource-observation.js":path.join(path.dirname(timeFile),"video-resource-observation.js"), "observer-harness.cjs": __filename, "source/job-archival-verification.js":path.join(path.dirname(timeFile),"job-archival-verification.js"), "source/native-time-observer.js": moduleFile, "source/native-time.js": timeFile, "source/native-memory.js": path.join(path.dirname(timeFile), "native-memory.js"), "source/time-version-admission.js": path.join(path.dirname(timeFile), "time-version-admission.js"), "source/video-command-admission.js": path.join(path.dirname(timeFile), "video-command-admission.js"), "source/native-identity.js": path.join(path.dirname(timeFile), "native-identity.js"), "source/native-distribution.js": path.join(path.dirname(timeFile), "native-distribution.js") };
    const receipt = {};
    for (const [relative, original] of Object.entries(staged)) {
      const bytes = fs.readFileSync(original); receipt[relative] = hash(bytes);
      fs.writeFileSync(path.join(root, relative), bytes, { flag: "wx", mode: 0o444 });
    }
    const processors = path.join(root, "processors");
    fs.mkdirSync(path.join(processors, "bin"), { recursive: true, mode: 0o755 });
    fs.mkdirSync(path.join(processors, "source", "time"), { recursive: true, mode: 0o755 });
    for (const relative of ["time-manifest.json", "bin/time", ...policy.NATIVE_TIME_DISTRIBUTION.map(p => "source/time/" + p.file)]) {
      const destination = path.join(processors, relative);
      fs.copyFileSync(path.join(source, relative), destination);
      fs.chmodSync(destination, relative === "bin/time" ? 0o555 : 0o444);
    }
    const distribution = require(path.join(path.dirname(timeFile), "native-distribution.js"));
    for (const relative of ["manifest.json", "bin/ffmpeg", "bin/ffprobe", ...distribution.MINIMAL_NATIVE_DISTRIBUTION.map(p => p.file)]) {
      const destination = path.join(processors, relative);
      assert.ok(path.resolve(destination).startsWith(processors + path.sep));
      fs.mkdirSync(path.dirname(destination), { recursive: true, mode: 0o755 });
      fs.copyFileSync(path.join(source, relative), destination);
      fs.chmodSync(destination, relative.startsWith("bin/") ? 0o555 : 0o444);
    }
    binaries = {};
    const packagedTools = {};
    for (const tool of ["ffmpeg", "ffprobe"]) {
      const kind = tool === "ffmpeg" ? "FFMPEG_VERSION" : "FFPROBE_VERSION";
      const pin = process.env["PHASE30_" + kind + "_BROKER_SHA256"];
      assert.match(pin || "", /^[a-f0-9]{64}$/);
      const artifact = await require("../package-phase30-native-broker.cjs").verifyPackage(source, pin, kind);
      packagedTools[tool] = artifact;
      const directory = path.join(root, tool); fs.mkdirSync(directory, { mode: 0o755 });
      const executable = path.join(directory, "native-" + tool + "-version-broker");
      fs.copyFileSync(artifact.binaryPath, executable); fs.chmodSync(executable, 0o555); binaries[tool] = hash(fs.readFileSync(executable)); assert.equal(binaries[tool], pin);
    }
    await assert.rejects(require("../package-phase30-native-broker.cjs").verifyPackage(source, binaries.ffmpeg, "FFPROBE_VERSION"), /BROKER_PACKAGE_MANIFEST/);
    for (const tool of ["ffmpeg", "ffprobe"]) {
      const other = tool === "ffmpeg" ? "ffprobe" : "ffmpeg", directory = path.join(root, tool + "-cross-kind"); fs.mkdirSync(directory, { mode: 0o755 });
      const executable = path.join(directory, "native-" + tool + "-version-broker"); fs.copyFileSync(packagedTools[other].binaryPath, executable); fs.chmodSync(executable, 0o555);
      binaries[tool + "-cross-kind"] = hash(fs.readFileSync(executable));
    }
    for (const mode of ["base", ...Object.keys(compileFlags)]) {
      const directory = path.join(root, mode); fs.mkdirSync(directory, { mode: 0o755 });
      const executable = path.join(directory, "native-time-broker");
      if (mode === "base") { fs.copyFileSync(packaged.binaryPath, executable); fs.chmodSync(executable, 0o555); binaries[mode] = hash(fs.readFileSync(executable)); assert.equal(binaries[mode], process.env.PHASE30_BROKER_SHA256); continue; }
      const flags = ["-std=c11", "-D_FORTIFY_SOURCE=2", "-O2", "-Wall", "-Wextra", "-Werror", "-Wpedantic"];
      if (compileFlags[mode]) flags.push("-D" + compileFlags[mode]);
      flags.push(path.join(__dirname, "native-time-probe.c"), "-o", executable);
      const built = spawnSync("cc", flags, { env: environment, shell: false, encoding: "utf8", timeout: 10000, maxBuffer: 16384, killSignal: "SIGKILL" });
      assert.equal(built.error, undefined); assert.equal(built.status, 0, built.stderr);
      fs.chmodSync(executable, 0o555);
      binaries[mode] = hash(fs.readFileSync(executable));
    }
    const common = path.join(root, "version-sequence"); fs.mkdirSync(common, { mode: 0o755 });
    fs.copyFileSync(packaged.binaryPath, path.join(common, "native-time-broker")); fs.chmodSync(path.join(common, "native-time-broker"), 0o555);
    for (const directory of [common, path.join(root, "sequence-time-late")]) for (const tool of ["ffmpeg", "ffprobe"]) {
      const destination = path.join(directory, "native-" + tool + "-version-broker"); fs.copyFileSync(packagedTools[tool].binaryPath, destination); fs.chmodSync(destination, 0o555);
    }
    const pins = Buffer.from(JSON.stringify({ time: binaries.base, ffmpeg: binaries.ffmpeg, ffprobe: binaries.ffprobe, lateTime: binaries["sequence-time-late"] }));
    fs.writeFileSync(path.join(root, "version-broker-pins.json"), pins, { flag: "wx", mode: 0o444 }); receipt["version-broker-pins.json"] = hash(pins);
    fs.writeFileSync(path.join(root, "source-receipt.json"), JSON.stringify(receipt), { flag: "wx", mode: 0o444 });
  });
  test("actual first command binds both original fresh gates and opaque retirement to its parent ticket", () => {
    const r = run("binding-success"); assert.equal(r.result.ok, true); assert.match(r.result.version, /^time \(GNU Time\)/);
    assert.equal(r.kind, "COMMAND_CLOSED"); assert.equal(r.state, "PROTOCOL_OPEN"); assert.deepEqual(r.calls, ["BROKER", "COMMAND"]);
    assert.equal(r.unsettled, false); assert.equal(r.foreignRejected, true);
  });
  test("the actual bound original gate remains owned after cancellation and broker exit", () => {
    const r = run("binding-pending-gate-abort"); assert.equal(r.result.ok, false); assert.equal(r.retainedPendingGate, true);
    assert.equal(r.kind, "NO_COMMAND_FORK"); assert.equal(r.state, "SEALED_CLOSED"); assert.equal(r.unsettled, false);
  });
  test("a denied bound command retires without a successor or success", () => {
    const r = run("binding-denied"); assert.equal(r.result.ok, false); assert.equal(r.kind, "NO_COMMAND_FORK");
    assert.equal(r.state, "SEALED_CLOSED"); assert.deepEqual(r.calls, ["BROKER", "COMMAND"]); assert.equal(r.unsettled, false);
  });
  for (const tool of ["ffmpeg", "ffprobe"]) {
    test("actual sealed pinned fixed version with owned original child: " + tool, () => {
      const r = run(tool + "-version"); assert.equal(r.result.ok, true); assert.match(r.result.version, new RegExp("^" + tool + " version 9\\.0\\.2 "));
      assert.equal(r.kind, "COMMAND_CLOSED"); assert.equal(r.brokerCalls, 1); assert.equal(r.commandCalls, 1); assert.equal(r.unsettled, false);
    });
    test("actual fixed version rejects a fresh command gate: " + tool, () => {
      const r = run(tool + "-denied"); assert.equal(r.result.ok, false); assert.equal(r.kind, "NO_COMMAND_FORK");
      assert.equal(r.brokerCalls, 1); assert.equal(r.commandCalls, 1); assert.equal(r.unsettled, false);
    });
    test("a cross-kind executable cannot substitute an original version observer: " + tool, () => {
      const r = run(tool + "-cross-kind"); assert.equal(r.result.ok, false); assert.equal(r.retainedOriginal, true); assert.equal(r.namespaceTeardown, true); assert.equal(r.commandCalls, 0);
    });
  }
  test("actual broker exit cannot retire its still-pending original file close", () => {
    const r = run("broker-close-pending"); assert.equal(r.result.ok, false); assert.equal(r.brokerHasClosed, true); assert.equal(r.retainedOriginalClose, true);
    assert.equal(r.kind, "NO_COMMAND_FORK"); assert.equal(r.unsettled, false);
  });
  test("actual parent completes the three fixed versions in order without granting remaining commands", () => {
    const r = run("sequence-success"); assert.equal(r.results.length, 3); assert.equal(r.versionsComplete, true); assert.equal(r.state, "PROTOCOL_OPEN"); assert.equal(r.unsupportedDenied, true); assert.equal(r.foreignReceiptDenied, true);
    for (const [sequence, kind] of ["TIME_VERSION", "FFMPEG_VERSION", "FFPROBE_VERSION"].entries()) {
      assert.equal(r.results[sequence].result.ok, true); assert.equal(r.results[sequence].kind, "COMMAND_CLOSED"); assert.equal(r.results[sequence].unsettled, false);
      assert.deepEqual(r.calls.slice(sequence * 2, sequence * 2 + 2).map(value => [value.phase, value.kind, value.sequence]), [["BROKER", kind, sequence], ["COMMAND", kind, sequence]]);
    }
    assert.equal(new Set(r.calls.map(value => value.nonce)).size, 3);
  });
  for (const [tool, count] of [["ffmpeg", 2], ["ffprobe", 3]]) test("actual denial seals the version sequence at " + tool, () => {
    const r = run("sequence-denied-" + tool); assert.equal(r.results.length, count); assert.equal(r.results[count - 1].result.ok, false); assert.equal(r.results[count - 1].kind, "NO_COMMAND_FORK");
    assert.equal(r.calls.length, count * 2); assert.equal(r.versionsComplete, false); assert.equal(r.state, "SEALED_CLOSED"); assert.equal(r.unsupportedDenied, true); assert.equal(r.successorDeniedBeforeOriginal, true);
  });
  test("a late actual Time closure cannot advance the next version after foreground timeout", () => {
    const r = run("sequence-time-late"); assert.equal(r.results.length, 1); assert.equal(r.results[0].result.ok, false); assert.equal(r.results[0].result.code, "PROCESSING_TIMEOUT");
    assert.equal(r.results[0].kind, "COMMAND_CLOSED"); assert.equal(r.results[0].unsettled, false); assert.equal(r.calls.length, 2);
    assert.equal(r.retainedAfterForeground, true); assert.equal(r.successorDeniedBeforeOriginal, true); assert.equal(r.versionsComplete, false); assert.equal(r.state, "SEALED_CLOSED");
  });
  after(() => {
    if (!root) return;
    assert.equal(path.dirname(root), fs.realpathSync(os.tmpdir())); assert.ok(path.basename(root).startsWith("phase30-time-parent-"));
    fs.rmSync(root, { recursive: true, force: true });
  });
  function run(mode) {
    const key = mode.startsWith("ffmpeg-") ? "ffmpeg" : mode.startsWith("ffprobe-") ? "ffprobe" : compileFlags[mode] ? mode : "base";
    const digest = binaries[mode.endsWith("cross-kind") ? mode : key];
    const result = spawnSync("unshare", ["--pid", "--fork", "--mount-proc", "--kill-child=SIGKILL", "--", process.execPath, __filename, "--namespace-init", root, hostNs, mode, digest], { env: environment, shell: false, encoding: "utf8", timeout: 9000, maxBuffer: 32768, killSignal: "SIGKILL" });
    assert.equal(result.error, undefined); assert.equal(result.status, 0, result.stdout + " " + result.stderr); assert.equal(result.stderr, "");
    assert.equal(result.stdout.trim().split("\n").length, 1); return JSON.parse(result.stdout);
  }
  test('cancelled large native audit remains original-owned until the paused transport drains',()=>{const r=run('ffmpeg-audit-backpressure-abort');assert.equal(r.result.ok,false);assert.equal(r.result.code,'PROCESSING_CANCELLED');assert.ok(r.bufferedBytes>0);assert.equal(r.retainedAfterForeground,true);assert.equal(r.completeAudit,true);assert.equal(r.kind,'NO_COMMAND_FORK');assert.equal(r.brokerCalls,1);assert.equal(r.commandCalls,0);assert.equal(r.unsettled,false);});
  for(const mode of ["binding-copy-expiry","binding-audit-expiry","binding-copy-abort","binding-audit-abort"])test("parent expiry/abort retains original preparation until same transport drains: "+mode,()=>{const r=run(mode);assert.equal(r.result.ok,false);assert.equal(r.result.code,mode.endsWith("-abort")?"PROCESSING_CANCELLED":"PROCESSING_TIMEOUT");assert.equal(r.retainedAfterForeground,true);assert.equal(r.successorDenied,true);assert.deepEqual(r.calls,["BROKER"]);assert.equal(r.kind,"NO_COMMAND_FORK");assert.equal(r.unsettled,false);});
  for (const mode of ["slow-broker-admission", "slow-command-admission"]) test("actual native version with modeled admission beyond1s: " + mode, () => {
    const r=run(mode); assert.equal(r.result.ok,true); assert.equal(r.kind,"COMMAND_CLOSED"); assert.equal(r.brokerCalls,1); assert.equal(r.commandCalls,1); assert.equal(r.unsettled,false);
  });
  for (const mode of ["broker-gate-expiry", "command-gate-expiry", "starved-command-expiry", "delayed-challenge", "widen-command", "nonfinite-command"]) test("original deadline and narrowing deny native fork: " + mode, () => {
    const r=run(mode); assert.equal(r.result.ok,false); assert.equal(r.kind,mode==="broker-gate-expiry"?"NO_BROKER_DISPATCH":"NO_COMMAND_FORK"); assert.equal(r.unsettled,false);
    if (["broker-gate-expiry","command-gate-expiry"].includes(mode)) assert.equal(r.retainedAfterForeground,true);
  });
  test("version native execution remains1s inside a longer preparation deadline",()=>{const r=run("one-second-native-cap");assert.equal(r.result.ok,false);assert.ok(["PROCESSING_TIMEOUT","PROCESSING_INVALID"].includes(r.result.code));assert.equal(r.kind,"COMMAND_CLOSED");assert.equal(r.unsettled,false);});
  for (const mode of ["success", "unprivileged"]) test("actual compiled parent source observes pinned native success: " + mode, () => {
    const r = run(mode); assert.equal(r.result.ok, true); assert.match(r.result.version, /^time \(GNU Time\)/);
    assert.equal(r.kind, "COMMAND_CLOSED"); assert.equal(r.brokerCalls, 1); assert.equal(r.commandCalls, 1); assert.equal(r.unsettled, false);
    if (mode === "unprivileged") { assert.equal(r.uid, 65534); assert.ok(r.parentPid > 1); }
  });
  for (const mode of ["broker-denied", "command-denied", "wrong-broker-pin"]) test("actual parent rejects without native dispatch: " + mode, () => {
    const r = run(mode); assert.equal(r.result.ok, false); assert.equal(r.unsettled, false);
    assert.equal(r.kind, mode === "command-denied" ? "NO_COMMAND_FORK" : "NO_BROKER_DISPATCH");
    assert.equal(r.commandCalls, mode === "command-denied" ? 1 : 0);
    assert.equal(r.brokerCalls, mode === "wrong-broker-pin" ? 0 : 1);
  });
  test("actual pending original admission remains owned after broker closes", () => {
    const r = run("pending-gate-abort"); assert.equal(r.result.ok, false); assert.equal(r.result.code, "PROCESSING_CANCELLED");
    assert.equal(r.retainedPendingGate, true); assert.equal(r.kind, "NO_COMMAND_FORK"); assert.equal(r.unsettled, false);
  });
  for (const mode of ["native-abort", "native-deadline", "late-original"]) test("actual foreground rejection cannot upgrade on late original closure: " + mode, () => {
    const r = run(mode); assert.equal(r.result.ok, false); assert.equal(r.kind, "COMMAND_CLOSED"); assert.equal(r.unsettled, false);
    if (mode === "native-abort") assert.equal(r.result.code, "PROCESSING_CANCELLED");
    if (mode === "late-original") { assert.equal(r.result.code, "PROCESSING_TIMEOUT"); assert.equal(r.retainedAfterForeground, true); }
  });
  test("actual UNKNOWN retains the original observer and never publishes quiet", () => {
    const r = run("unknown-original"); assert.equal(r.result.ok, false); assert.equal(r.retainedOriginal, true); assert.equal(r.namespaceTeardown, true);
  });
}
