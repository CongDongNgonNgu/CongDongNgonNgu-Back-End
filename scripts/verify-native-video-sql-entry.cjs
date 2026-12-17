"use strict";
const fs = require("node:fs/promises"),
  path = require("node:path"),
  crypto = require("node:crypto"),
  { constants } = require("node:fs");
const { files } = require("./native-video-sql-members.cjs");
const sha = (b) => crypto.createHash("sha256").update(b).digest("hex");
const entryFile = "test/phase30/native-video-sql.entry.ts.js";
const closed = (value, keys) =>
  value &&
  Object.getPrototypeOf(value) === Object.prototype &&
  JSON.stringify(Object.keys(value).sort()) ===
    JSON.stringify([...keys].sort());
const fail = () => {
  throw Error("NATIVE_SQL_COMPILED_IDENTITY");
};
async function bytes(file, max, readonly) {
  const info = await fs.lstat(file);
  if (
    !info.isFile() ||
    info.isSymbolicLink() ||
    info.size < 1 ||
    info.size > max ||
    (readonly && info.mode & 0o222)
  )
    fail();
  const h = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = await h.stat();
    if (stat.dev !== info.dev || stat.ino !== info.ino) fail();
    const data = await h.readFile();
    if (data.length !== stat.size || data.length > max) fail();
    return data;
  } finally {
    await h.close();
  }
}
async function verify(entry, manifestPin, checkout = process.cwd()) {
  if (
    typeof entry !== "string" ||
    !path.isAbsolute(entry) ||
    !/^([a-f0-9]{64})$/.test(manifestPin)
  )
    fail();
  const root = path.resolve(entry, "../../.."),
    stat = await fs.lstat(root),
    parent = path.dirname(root);
  if (
    path.join(root, entryFile) !== entry ||
    (await fs.realpath(root)) !== root ||
    !stat.isDirectory() ||
    stat.isSymbolicLink() ||
    !path.basename(root).startsWith("phase30-native-sql-entry-") ||
    (process.platform === "linux" && (stat.mode & 0o777) !== 0o700) ||
    (await fs.realpath(parent)) !== parent
  )
    fail();
  if ((await fs.realpath(checkout)) !== checkout) fail();
  const wire = await bytes(path.join(root, "manifest.json"), 32768, true);
  if (sha(wire) !== manifestPin) fail();
  const manifest = JSON.parse(wire);
  if (
    !closed(manifest, ["format", "root", "checkout", "entry", "members"]) ||
    manifest.format !== 1 ||
    manifest.root !== root ||
    manifest.checkout !== checkout ||
    manifest.entry !== entryFile ||
    !closed(manifest.members, files)
  )
    fail();
  const expected = new Set([
    "manifest.json",
    ...files.map((file) => file + ".js"),
  ]);
  async function walk(directory, relative = "") {
    for (const dirent of await fs.readdir(directory, { withFileTypes: true })) {
      const name = relative + dirent.name,
        file = path.join(directory, dirent.name),
        info = await fs.lstat(file);
      if (info.isSymbolicLink()) fail();
      if (info.isDirectory()) {
        if (
          (await fs.realpath(file)) !== file ||
          (process.platform === "linux" && info.mode & 0o022)
        )
          fail();
        if (![...expected].some((member) => member.startsWith(name + "/")))
          fail();
        await walk(file, name + "/");
      } else if (!info.isFile() || !expected.delete(name)) fail();
    }
  }
  await walk(root);
  if (expected.size) fail();
  for (const file of files) {
    const pin = manifest.members[file];
    if (
      !closed(pin, [
        "sourceBytes",
        "sourceSha256",
        "compiledBytes",
        "compiledSha256",
      ]) ||
      ![pin.sourceBytes, pin.compiledBytes].every(
        (n) => Number.isSafeInteger(n) && n > 0 && n <= 1048576,
      ) ||
      ![pin.sourceSha256, pin.compiledSha256].every((s) =>
        /^[a-f0-9]{64}$/.test(s),
      )
    )
      fail();
    const source = await bytes(path.join(checkout, file), 1048576, false),
      compiled = await bytes(path.join(root, file + ".js"), 1048576, true);
    if (
      source.length !== pin.sourceBytes ||
      sha(source) !== pin.sourceSha256 ||
      compiled.length !== pin.compiledBytes ||
      sha(compiled) !== pin.compiledSha256
    )
      fail();
  }
  return entry;
}
module.exports = { verify };
if (require.main === module) {
  const [entry, pin, mode] = process.argv.slice(2);
  if (process.argv.length !== 5 || !["positive", "revoked"].includes(mode)) {
    console.error("NATIVE_SQL_BOOTSTRAP_ARGUMENTS");
    process.exitCode = 1;
  } else
    verify(entry, pin)
      .then((approved) => {
        process.argv = [process.execPath, approved, mode];
        require(approved);
      })
      .catch(() => {
        console.error("NATIVE_SQL_COMPILED_IDENTITY");
        process.exitCode = 1;
      });
}
