"use strict";
// Explicit local build only. Import/start never compiles, downloads or exports software.
const fs = require("node:fs/promises"), path = require("node:path"), os = require("node:os"), crypto = require("node:crypto");
const { spawn } = require("node:child_process");
const sourcePins = require("./phase30-native-broker/source-pins.json");
const PINS = Object.freeze(sourcePins.members.map(x => Object.freeze({ ...x })));
const BROKERS = Object.freeze({
  THUMBNAIL: Object.freeze({ name: "native-thumbnail-broker", entry: "native-thumbnail.c" }),
  THUMBNAIL_DECODE: Object.freeze({ name: "native-thumbnail-decode-broker", entry: "native-thumbnail-decode.c" }),
  NORMALIZE_VIDEO: Object.freeze({ name: "native-normalize-video-broker", entry: "native-normalize-video.c" }),
  NORMALIZE_AUDIO: Object.freeze({ name: "native-normalize-audio-broker", entry: "native-normalize-audio.c" }),
  OUTPUT_PROBE: Object.freeze({ name: "native-output-probe-broker", entry: "native-output-probe.c" }),
  OUTPUT_DECODE: Object.freeze({ name: "native-output-decode-broker", entry: "native-output-decode.c" }),
  SOURCE_PROBE: Object.freeze({ name: "native-source-probe-broker", entry: "native-source-probe.c" }),
  SOURCE_DECODE: Object.freeze({ name: "native-source-decode-broker", entry: "native-source-decode.c" }),
  TIME_VERSION: Object.freeze({ name: "native-time-broker", entry: "native-time-probe.c" }),
  FFMPEG_VERSION: Object.freeze({ name: "native-ffmpeg-version-broker", entry: "native-ffmpeg-version-probe.c" }),
  FFPROBE_VERSION: Object.freeze({ name: "native-ffprobe-version-broker", entry: "native-ffprobe-version-probe.c" }),
});
function brokerSpec(kind) { if (typeof kind !== "string" || !Object.hasOwn(BROKERS, kind)) throw Error("BROKER_KIND"); return BROKERS[kind]; }
const FLAGS = Object.freeze(["-std=c11", "-D_FORTIFY_SOURCE=2", "-O2", "-Wall", "-Wextra", "-Werror", "-Wpedantic", "-march=x86-64", "-mtune=generic", "-fPIE", "-pie", "-Wl,-z,relro,-z,now,-z,noexecstack"]);
const sha = b => crypto.createHash("sha256").update(b).digest("hex");
const fail = code => { throw Error(code); };
function canonicalSource(raw, pin) {
  if (!Buffer.isBuffer(raw) || raw.length > 128 * 1024 || [...raw].some(b => b !== 9 && b !== 10 && b !== 13 && (b < 32 || b > 126))) fail("BROKER_SOURCE_BYTES");
  const text = raw.toString("ascii").replace(/\r\n/g, "\n");
  if (text.includes("\r")) fail("BROKER_SOURCE_BYTES");
  const bytes = Buffer.from(text, "ascii");
  if (bytes.length !== pin.bytes || sha(bytes) !== pin.sha256) fail("BROKER_SOURCE_PIN");
  return bytes;
}
function supportedGlibc(name) {
    if (!/^GLIBC_[0-9]{1,3}\.[0-9]{1,3}(?:\.[0-9]{1,3})?$/.test(name)) return false;
    const [major, minor, patch = 0] = name.slice(6).split(".").map(Number);
    return major < 2 || major === 2 && (minor < 34 || minor === 34 && patch === 0);
}
function closedRecord(value, keys) { return !!value && Object.getPrototypeOf(value) === Object.prototype && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key)); }
function inspectAbi({ header, program, dynamic, versions }) {
  for (const value of [header, program, dynamic, versions]) if (typeof value !== "string" || value.length > 65536 || !value) fail("BROKER_ABI_REPORT");
  if (!/Class:\s+ELF64\b/.test(header) || !/Data:\s+2's complement, little endian/.test(header) || !/Type:\s+DYN\b/.test(header) || !/Machine:\s+Advanced Micro Devices X86-64/.test(header)) fail("BROKER_ABI_HEADER");
  const interpreters = [...program.matchAll(/\[Requesting program interpreter:\s*([^\]]+)\]/g)].map(x => x[1]);
  const stacks = program.split("\n").filter(x => /^\s*GNU_STACK\s/.test(x));
  if (interpreters.length !== 1 || interpreters[0] !== "/lib64/ld-linux-x86-64.so.2" || stacks.length !== 1 || /\b[RW]*E[RW]*\b/.test(stacks[0]) || !/\bRW\b/.test(stacks[0])) fail("BROKER_ABI_PROGRAM");
  const needed = [...dynamic.matchAll(/\(NEEDED\).*Shared library:\s*\[([^\]]+)\]/g)].map(x => x[1]);
  if (needed.length !== 1 || needed[0] !== "libc.so.6" || /\((?:RPATH|RUNPATH|TEXTREL|RELR|RELRSZ|RELRENT)\)/.test(dynamic)) fail("BROKER_ABI_DYNAMIC");
  const glibc = [...new Set(versions.match(/\bGLIBC_[A-Za-z0-9_.]+\b/g) || [])];

  if (!glibc.length || !glibc.every(supportedGlibc)) { const e = Error("BROKER_ABI_GLIBC"); e.observedVersions = glibc; throw e; }
  return Object.freeze({ needed: Object.freeze(needed), interpreter: interpreters[0], maximumGlibc: "2.34", observedVersions: Object.freeze(glibc.sort()) });
}
async function boundedFile(file, limit) {
  const handle = await fs.open(file, require("node:fs").constants.O_RDONLY | require("node:fs").constants.O_NOFOLLOW);
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size < 1 || info.size > limit) fail("BROKER_FILE_BOUND");
    const bytes = Buffer.alloc(info.size + 1), { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
    if (bytesRead !== info.size) fail("BROKER_FILE_CHANGED");
    return bytes.subarray(0, bytesRead);
  } finally { await handle.close(); }
}
async function verifyPackage(directory, approvedHash, kind = "TIME_VERSION") {
  const spec = brokerSpec(kind);
  if (typeof approvedHash !== "string" || !/^[a-f0-9]{64}$/.test(approvedHash)) fail("BROKER_APPROVED_PIN_REQUIRED");
  const root = await fs.realpath(directory);
  if (root !== directory) fail("BROKER_PACKAGE_PATH");
  const manifest = JSON.parse((await boundedFile(path.join(root, spec.name + "-manifest.json"), 16384)).toString("utf8"));
  if (!closedRecord(manifest, ["format", "role", "platform", "arch", "minimumKernel", "minimumGlibc", "binary", "sources", "abi", "compiler"]) || !closedRecord(manifest.binary, ["path", "bytes", "sha256"]) || !closedRecord(manifest.abi, ["needed", "interpreter", "maximumGlibc", "observedVersions"]) || !closedRecord(manifest.compiler, ["path", "sha256", "version", "flags"])) fail("BROKER_PACKAGE_MANIFEST");
  if (manifest.format !== 1 || manifest.role !== kind + "_BROKER" || manifest.platform !== "linux" || manifest.arch !== "x64" ||
      manifest.minimumKernel !== "6.3" || manifest.minimumGlibc !== "2.34" || manifest.binary?.path !== "bin/" + spec.name ||
      manifest.binary.sha256 !== approvedHash || !Number.isSafeInteger(manifest.binary.bytes) || manifest.binary.bytes < 64 || manifest.binary.bytes > 1024 * 1024 ||
      manifest.abi?.maximumGlibc !== "2.34" || !Array.isArray(manifest.abi.observedVersions) || !manifest.abi.observedVersions.length || !manifest.abi.observedVersions.every(supportedGlibc) || manifest.abi?.interpreter !== "/lib64/ld-linux-x86-64.so.2" || JSON.stringify(manifest.abi.needed) !== '["libc.so.6"]' ||
      manifest.compiler.path !== "/usr/bin/cc" || JSON.stringify(manifest.compiler?.flags) !== JSON.stringify(FLAGS) || !/^[a-f0-9]{64}$/.test(manifest.compiler?.sha256 || "") ||
      !/^[0-9]+(?:\.[0-9]+){0,3}$/.test(manifest.compiler?.version || "")) fail("BROKER_PACKAGE_MANIFEST");
  if (JSON.stringify(manifest.sources) !== JSON.stringify(PINS)) fail("BROKER_PACKAGE_SOURCE_MANIFEST");
  for (const pin of PINS) {
    const bytes = await boundedFile(path.join(root, "source", spec.name, pin.file), pin.bytes);
    if (bytes.length !== pin.bytes || sha(bytes) !== pin.sha256 || !bytes.equals(canonicalSource(bytes, pin))) fail("BROKER_PACKAGE_SOURCE");
  }
  const binaryPath = path.join(root, "bin", spec.name), info = await fs.lstat(binaryPath);
  const bytes = await boundedFile(binaryPath, 1024 * 1024);
  if (!info.isFile() || info.isSymbolicLink() || !(info.mode & 0o111) || info.mode & 0o222 || bytes.length !== manifest.binary.bytes ||
      sha(bytes) !== approvedHash || bytes.subarray(0, 6).toString("hex") !== "7f454c460201" || bytes.readUInt16LE(16) !== 3 || bytes.readUInt16LE(18) !== 62) fail("BROKER_PACKAGE_BINARY");
  return Object.freeze({ manifest: Object.freeze(manifest), binaryPath, brokerSha256: approvedHash });
}
function runTool(executable, args, cwd) {
  return new Promise((resolve, reject) => {
    let child, stdout = Buffer.alloc(0), stderr = Buffer.alloc(0), uncertain = false, settled = false;
    const finish = (e, value) => { if (settled) return; settled = true; clearTimeout(timer); e ? reject(e) : resolve(value); };
    const bad = code => { const e = Error(code); e.toolUncertain = true; return e; };
    const timer = setTimeout(() => { uncertain = true; try { child?.kill("SIGKILL"); } catch {} }, 10000);
    try {
      child = spawn(executable, args, { cwd, env: { PATH: "/usr/bin:/bin", LANG: "C", LC_ALL: "C", TMPDIR: cwd }, shell: false, stdio: ["ignore", "pipe", "pipe"] });
      child.once("error", () => finish(bad("BROKER_TOOL_UNCERTAIN")));
      for (const stream of [child.stdout, child.stderr]) stream.once("error", () => { uncertain = true; try { child.kill("SIGKILL"); } catch {} finish(bad("BROKER_TOOL_UNCERTAIN")); });
      for (const [stream, out] of [[child.stdout, true], [child.stderr, false]]) stream.on("data", bytes => {
        if ((out ? stdout.length : stderr.length) + bytes.length > 65536) { uncertain = true; try { child.kill("SIGKILL"); } catch {} return; }
        if (out) stdout = Buffer.concat([stdout, bytes]); else stderr = Buffer.concat([stderr, bytes]);
      });
      child.once("close", (code, signal) => {
        if (uncertain || signal !== null) return finish(bad("BROKER_TOOL_UNCERTAIN"));
        if (code !== 0) { const e = Error("BROKER_TOOL_FAILED"); e.diagnostic = stderr.toString("utf8").slice(0, 4096); return finish(e); }
        finish(null, stdout.toString("utf8"));
      });
    } catch { finish(bad("BROKER_TOOL_UNCERTAIN")); }
  });
}
async function packageBroker(options = {}) {
  const kind = options.kind === undefined ? "TIME_VERSION" : options.kind, spec = brokerSpec(kind);
  if ((options.platform || process.platform) !== "linux" || (options.arch || process.arch) !== "x64") fail("BROKER_BUILD_PLATFORM");
  const root = options.root || path.resolve(__dirname, ".."), destination = path.join(root, "dist", "attachments", "processors");
  if (!path.isAbsolute(root) || await fs.realpath(destination) !== destination) fail("BROKER_BUILD_PATH");
  for (const relative of ["bin", "source"]) {
    const dir = path.join(destination, relative), info = await fs.lstat(dir);
    if (!info.isDirectory() || info.isSymbolicLink() || await fs.realpath(dir) !== dir) fail("BROKER_BUILD_PATH");
  }
  for (const relative of ["bin/" + spec.name, spec.name + "-manifest.json", "source/" + spec.name]) {
    try { await fs.lstat(path.join(destination, relative)); fail("BROKER_PACKAGE_EXISTS"); } catch (e) { if (e.code !== "ENOENT") throw e; }
  }
  const sources = await Promise.all(PINS.map(async pin => canonicalSource(await boundedFile(path.join(root, "scripts", "phase30-native-broker", pin.file), 128 * 1024), pin)));
  const temporary = await fs.mkdtemp(path.join(os.tmpdir(), "phase30-broker-build-"));
  let retain = false, primary, result;
  try {
    await fs.chmod(temporary, 0o700);
    for (let i = 0; i < PINS.length; i++) await fs.writeFile(path.join(temporary, PINS[i].file), sources[i], { flag: "wx", mode: 0o400 });
    const compiler = await fs.realpath("/usr/bin/cc");
    const compilerBytes = await boundedFile(compiler, 32 * 1024 * 1024);
    const version = (await runTool("/usr/bin/cc", ["-dumpfullversion", "-dumpversion"], temporary)).trim();
    if (!/^[0-9]+(?:\.[0-9]+){0,3}$/.test(version)) fail("BROKER_COMPILER_IDENTITY");
    await runTool("/usr/bin/cc", [...FLAGS, spec.entry, "-o", "native-time-broker"], temporary);
    const candidate = path.join(temporary, "native-time-broker"), bytes = await boundedFile(candidate, 1024 * 1024);
    if (bytes.subarray(0, 6).toString("hex") !== "7f454c460201" || bytes.readUInt16LE(16) !== 3 || bytes.readUInt16LE(18) !== 62) fail("BROKER_ABI_HEADER");
    const report = {};
    for (const [key, flag] of [["header", "--file-header"], ["program", "--program-headers"], ["dynamic", "--dynamic"], ["versions", "--version-info"]]) report[key] = await runTool("/usr/bin/readelf", ["--wide", flag, candidate], temporary);
    const abi = inspectAbi(report), binaryHash = sha(bytes);
    const manifest = { format: 1, role: kind + "_BROKER", platform: "linux", arch: "x64", minimumKernel: "6.3", minimumGlibc: "2.34",
      binary: { path: "bin/" + spec.name, bytes: bytes.length, sha256: binaryHash }, sources: PINS,
      abi, compiler: { path: "/usr/bin/cc", sha256: sha(compilerBytes), version, flags: FLAGS } };
    // All writes are exclusive; failures preserve partial ownership rather than deleting foreign paths.
    await fs.mkdir(path.join(destination, "source", spec.name), { mode: 0o755 });
    for (let i = 0; i < PINS.length; i++) await fs.writeFile(path.join(destination, "source", spec.name, PINS[i].file), sources[i], { flag: "wx", mode: 0o444 });
    await fs.writeFile(path.join(destination, "bin", spec.name), bytes, { flag: "wx", mode: 0o555 });
    await fs.writeFile(path.join(destination, spec.name + "-manifest.json"), JSON.stringify(manifest, null, 2) + "\n", { flag: "wx", mode: 0o444 });
    result = await verifyPackage(destination, binaryHash, kind); // Consistency only, not external runtime approval.
  } catch (e) { primary = e; retain = e.toolUncertain === true; }
  if (!retain) {
    try {
      for (const file of [...PINS.map(p => p.file), "native-time-broker"]) try { await fs.unlink(path.join(temporary, file)); } catch (e) { if (e.code !== "ENOENT") throw e; }
      await fs.rmdir(temporary);
    } catch { if (!primary) primary = Error("BROKER_BUILD_CLEANUP"); }
  }
  if (primary) throw primary;
  return result;
}
module.exports = { canonicalSource, inspectAbi, verifyPackage, packageBroker, PINS, FLAGS };
if (require.main === module) {
  if (process.argv.length !== 2) { console.error("BROKER_PACKAGE=REJECTED REASON=BROKER_BUILD_ARGUMENTS"); process.exitCode = 1; }
  else packageBroker().then(({ manifest }) => console.log("BROKER_PACKAGE_OBSERVATION=" + JSON.stringify(manifest))).catch(e => {
    console.error("BROKER_PACKAGE=REJECTED REASON=" + (/^BROKER_[A-Z_]+$/.test(e.message) ? e.message : "UNKNOWN") +
      (Array.isArray(e.observedVersions) ? " GLIBC=" + e.observedVersions.join(",") : ""));
    if (e.diagnostic) console.error(e.diagnostic);
    process.exitCode = 1;
  });
}
