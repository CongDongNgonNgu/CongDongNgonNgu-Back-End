"use strict";
// Explicit worker-only package build. No import/startup compiler or download.
const fs = require("node:fs/promises"),
  path = require("node:path"),
  os = require("node:os"),
  crypto = require("node:crypto");
const { spawn } = require("node:child_process");
const {
  FLAGS,
  inspectAbi,
  canonicalSource,
} = require("./package-phase30-native-broker.cjs");
const PINS = require("./phase30-native-broker/worker-source-pins.json");
const hash = (b) => crypto.createHash("sha256").update(b).digest("hex");
function runTool(executable, args, cwd) {
  return new Promise((resolve, reject) => {
    let child,
      stdout = Buffer.alloc(0),
      stderr = Buffer.alloc(0),
      uncertain = false,
      settled = false;
    const finish = (e, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      e ? reject(e) : resolve(value);
    };
    const bad = (code) => {
      const e = Error(code);
      e.toolUncertain = true;
      return e;
    };
    const timer = setTimeout(() => {
      uncertain = true;
      try {
        child?.kill("SIGKILL");
      } catch {}
    }, 10000);
    try {
      child = spawn(executable, args, {
        cwd,
        env: { PATH: "/usr/bin:/bin", LANG: "C", LC_ALL: "C", TMPDIR: cwd },
        shell: false,
        stdio: ["ignore", "pipe", "pipe"],
      });
      child.once("error", () => finish(bad("BROKER_TOOL_UNCERTAIN")));
      for (const stream of [child.stdout, child.stderr])
        stream.once("error", () => {
          uncertain = true;
          try {
            child.kill("SIGKILL");
          } catch {}
          finish(bad("BROKER_TOOL_UNCERTAIN"));
        });
      for (const [stream, out] of [
        [child.stdout, true],
        [child.stderr, false],
      ])
        stream.on("data", (bytes) => {
          if ((out ? stdout.length : stderr.length) + bytes.length > 65536) {
            uncertain = true;
            try {
              child.kill("SIGKILL");
            } catch {}
            return;
          }
          if (out) stdout = Buffer.concat([stdout, bytes]);
          else stderr = Buffer.concat([stderr, bytes]);
        });
      child.once("close", (code, signal) => {
        if (uncertain || signal !== null)
          return finish(bad("BROKER_TOOL_UNCERTAIN"));
        if (code !== 0) {
          const e = Error("BROKER_TOOL_FAILED");
          e.diagnostic = stderr.toString("utf8").slice(0, 4096);
          return finish(e);
        }
        finish(null, stdout.toString("utf8"));
      });
    } catch {
      finish(bad("BROKER_TOOL_UNCERTAIN"));
    }
  });
}
async function boundedFile(file, maximum) {
  const h = await fs.open(
    file,
    require("node:fs").constants.O_RDONLY |
      require("node:fs").constants.O_NOFOLLOW |
      require("node:fs").constants.O_NONBLOCK,
  );
  try {
    const st = await h.stat();
    if (!st.isFile() || st.size < 1 || st.size > maximum)
      throw Error("WORKER_BUILD_FILE");
    const b = Buffer.alloc(st.size + 1);
    let at = 0;
    while (at < b.length) {
      const r = await h.read(b, at, b.length - at, at);
      if (!r.bytesRead) break;
      at += r.bytesRead;
    }
    if (at !== st.size) throw Error("WORKER_BUILD_FILE_CHANGED");
    return b.subarray(0, at);
  } finally {
    await h.close();
  }
}
function closed(value, keys) {
  return (
    !!value &&
    Object.getPrototypeOf(value) === Object.prototype &&
    Object.keys(value).length === keys.length &&
    keys.every((k) => Object.hasOwn(value, k))
  );
}
async function verifyWorkerPackage(directory, approvedHash) {
  if (typeof approvedHash !== "string" || !/^[a-f0-9]{64}$/.test(approvedHash))
    throw Error("WORKER_APPROVED_PIN_REQUIRED");
  if (
    !path.isAbsolute(directory) ||
    (await fs.realpath(directory)) !== directory
  )
    throw Error("WORKER_PACKAGE_PATH");
  const metadata = await fs.lstat(path.join(directory, "worker-manifest.json"));
  if (!metadata.isFile() || metadata.isSymbolicLink() || metadata.mode & 0o6222)
    throw Error("WORKER_PACKAGE_MANIFEST");
  const manifest = JSON.parse(
    (
      await boundedFile(path.join(directory, "worker-manifest.json"), 16384)
    ).toString("utf8"),
  );
  if (
    !closed(manifest, [
      "format",
      "role",
      "binary",
      "sources",
      "abi",
      "compiler",
      "runtimeApproval",
    ]) ||
    !closed(manifest.binary, ["path", "bytes", "sha256"]) ||
    !closed(manifest.abi, [
      "needed",
      "interpreter",
      "maximumGlibc",
      "observedVersions",
    ]) ||
    !closed(manifest.compiler, ["path", "version", "sha256", "flags"])
  )
    throw Error("WORKER_PACKAGE_MANIFEST");
  const validGlibc = (value) =>
    typeof value === "string" &&
    /^GLIBC_[0-9]+\.[0-9]+(?:\.[0-9]+)?$/.test(value) &&
    (() => {
      const [major, minor, patch = 0] = value.slice(6).split(".").map(Number);
      return (
        major < 2 ||
        (major === 2 && (minor < 34 || (minor === 34 && patch === 0)))
      );
    })();
  if (
    manifest.format !== 1 ||
    manifest.role !== "NODE_WORKER_CUSTODIAN" ||
    manifest.runtimeApproval !== false ||
    manifest.binary.path !== "phase30-worker-custodian" ||
    manifest.binary.sha256 !== approvedHash ||
    !Number.isSafeInteger(manifest.binary.bytes) ||
    manifest.binary.bytes < 64 ||
    manifest.binary.bytes > 1048576 ||
    JSON.stringify(manifest.sources) !== JSON.stringify(PINS) ||
    manifest.abi.maximumGlibc !== "2.34" ||
    manifest.abi.interpreter !== "/lib64/ld-linux-x86-64.so.2" ||
    JSON.stringify(manifest.abi.needed) !== '["libc.so.6"]' ||
    !Array.isArray(manifest.abi.observedVersions) ||
    manifest.abi.observedVersions.length < 1 ||
    manifest.abi.observedVersions.length > 32 ||
    !manifest.abi.observedVersions.every(validGlibc) ||
    manifest.compiler.path !== "/usr/bin/cc" ||
    !/^[0-9]+(?:\.[0-9]+){0,3}$/.test(manifest.compiler.version) ||
    !/^[a-f0-9]{64}$/.test(manifest.compiler.sha256) ||
    JSON.stringify(manifest.compiler.flags) !== JSON.stringify(FLAGS)
  )
    throw Error("WORKER_PACKAGE_MANIFEST");
  for (const pin of PINS) {
    const info = await fs.lstat(path.join(directory, "source", pin.file));
    if (!info.isFile() || info.isSymbolicLink() || info.mode & 0o6222)
      throw Error("WORKER_PACKAGE_SOURCE");
    const bytes = await boundedFile(
      path.join(directory, "source", pin.file),
      pin.bytes,
    );
    if (!bytes.equals(canonicalSource(bytes, pin)))
      throw Error("WORKER_PACKAGE_SOURCE");
  }
  const binaryPath = path.join(directory, "phase30-worker-custodian"),
    info = await fs.lstat(binaryPath),
    bytes = await boundedFile(binaryPath, 1048576);
  if (
    !info.isFile() ||
    info.isSymbolicLink() ||
    !(info.mode & 0o111) ||
    info.mode & 0o6222 ||
    bytes.length !== manifest.binary.bytes ||
    hash(bytes) !== approvedHash ||
    bytes.subarray(0, 6).toString("hex") !== "7f454c460201" ||
    bytes.readUInt16LE(16) !== 3 ||
    bytes.readUInt16LE(18) !== 62
  )
    throw Error("WORKER_PACKAGE_BINARY");
  return Object.freeze({
    manifest: Object.freeze(manifest),
    binaryPath,
    brokerSha256: approvedHash,
  });
}
async function packageWorker(root = path.resolve(__dirname, "..")) {
  if (process.platform !== "linux" || process.arch !== "x64")
    throw Error("NOT_RUN_LINUX_X64");
  const dest = path.join(root, "dist/attachments/processors/worker");
  await fs.mkdir(dest, { recursive: true });
  if ((await fs.realpath(dest)) !== dest) throw Error("WORKER_PACKAGE_PATH");
  for (const name of [
    "phase30-worker-custodian",
    "worker-manifest.json",
    "source",
  ]) {
    try {
      await fs.lstat(path.join(dest, name));
      throw Error("WORKER_PACKAGE_EXISTS");
    } catch (e) {
      if (e.code !== "ENOENT") throw e;
    }
  }
  const temp = await fs.mkdtemp(
    path.join(os.tmpdir(), "phase30-worker-build-"),
  );
  let retain = false;
  try {
    for (const pin of PINS) {
      const b = canonicalSource(
        await boundedFile(
          path.join(root, "scripts/phase30-native-broker", pin.file),
          131072,
        ),
        pin,
      );
      await fs.writeFile(path.join(temp, pin.file), b, {
        flag: "wx",
        mode: 0o400,
      });
    }
    await runTool(
      "/usr/bin/cc",
      [...FLAGS, "worker-custodian.c", "-o", "phase30-worker-custodian"],
      temp,
    );
    const file = path.join(temp, "phase30-worker-custodian"),
      bytes = await boundedFile(file, 1048576);
    if (
      bytes.length > 1048576 ||
      bytes.subarray(0, 6).toString("hex") !== "7f454c460201"
    )
      throw Error("WORKER_BUILD_ELF");
    const report = {};
    for (const [key, flag] of [
      ["header", "--file-header"],
      ["program", "--program-headers"],
      ["dynamic", "--dynamic"],
      ["versions", "--version-info"],
    ])
      report[key] = await runTool(
        "/usr/bin/readelf",
        ["--wide", flag, file],
        temp,
      );
    const abi = inspectAbi(report),
      manifest = {
        format: 1,
        role: "NODE_WORKER_CUSTODIAN",
        binary: {
          path: "phase30-worker-custodian",
          bytes: bytes.length,
          sha256: hash(bytes),
        },
        sources: PINS,
        abi,
        compiler: {
          path: "/usr/bin/cc",
          version: (
            await runTool(
              "/usr/bin/cc",
              ["-dumpfullversion", "-dumpversion"],
              temp,
            )
          ).trim(),
          sha256: hash(
            await boundedFile(
              await fs.realpath("/usr/bin/cc"),
              32 * 1024 * 1024,
            ),
          ),
          flags: FLAGS,
        },
        runtimeApproval: false,
      };
    await fs.mkdir(path.join(dest, "source"), { mode: 0o755 });
    for (const pin of PINS)
      await fs.writeFile(
        path.join(dest, "source", pin.file),
        canonicalSource(
          await boundedFile(path.join(temp, pin.file), pin.bytes),
          pin,
        ),
        { flag: "wx", mode: 0o444 },
      );
    await fs.writeFile(path.join(dest, "phase30-worker-custodian"), bytes, {
      flag: "wx",
      mode: 0o555,
    });
    await fs.writeFile(
      path.join(dest, "worker-manifest.json"),
      JSON.stringify(manifest, null, 2) + "\n",
      { flag: "wx", mode: 0o444 },
    );
    await verifyWorkerPackage(dest, manifest.binary.sha256);
    return manifest;
  } catch (e) {
    retain = e.toolUncertain === true;
    throw e;
  } finally {
    if (!retain) {
      for (const file of [
        ...PINS.map((p) => p.file),
        "phase30-worker-custodian",
      ]) {
        try {
          await fs.unlink(path.join(temp, file));
        } catch (e) {
          if (e.code !== "ENOENT") throw e;
        }
      }
      await fs.rmdir(temp);
    }
  }
}
module.exports = { packageWorker, verifyWorkerPackage };
if (require.main === module) {
  if (process.argv.length !== 2) process.exitCode = 1;
  else
    packageWorker()
      .then((m) =>
        console.log("WORKER_PACKAGE_OBSERVATION=" + JSON.stringify(m)),
      )
      .catch((e) => {
        console.error(e.message);
        process.exitCode = 1;
      });
}
