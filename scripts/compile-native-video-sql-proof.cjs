"use strict";
const fs = require("node:fs/promises"),
  path = require("node:path"),
  crypto = require("node:crypto"),
  ts = require("typescript");
const { files } = require("./native-video-sql-members.cjs");
const sha = (b) => crypto.createHash("sha256").update(b).digest("hex");
async function compile(root, parent) {
  root = await fs.realpath(root);
  parent = await fs.realpath(parent);
  const output = await fs.mkdtemp(
    path.join(parent, "phase30-native-sql-entry-"),
  );
  await fs.chmod(output, 0o700);
  const members = {};
  for (const file of files) {
    const source = await fs.readFile(path.join(root, file), "utf8");
    let code = ts.transpileModule(source, {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        esModuleInterop: true,
        experimentalDecorators: true,
        emitDecoratorMetadata: true,
      },
    }).outputText;
    // Fixed test-only leaves use the original checkout for fixture/migration paths, never user input.
    code = code.replace(
      /\b__dirname\b/g,
      JSON.stringify(path.dirname(path.join(root, file))),
    );
    code = code.replace(/require\("([^"\n]+)"\)/g, (match, name) => {
      if (name.startsWith("node:")) return match;
      let target;
      if (name.startsWith(".")) {
        const relative = path
          .relative(
            root,
            path.resolve(path.dirname(path.join(root, file)), name),
          )
          .split(path.sep)
          .join("/");
        if (relative.startsWith("src/"))
          target = path.join(root, "dist", relative.slice(4) + ".js");
        else if (relative.startsWith("scripts/"))
          target = path.join(root, relative);
        else if (files.includes(relative + ".ts"))
          target = path.join(output, relative + ".ts.js");
        else if (relative === "test/phase30/controlled-video-job.fixture")
          target = path.join(output, "FORBIDDEN_MODULE_MOCK.js");
        else throw Error("NATIVE_SQL_COMPILE_IMPORT");
      } else target = require.resolve(name, { paths: [root] });
      return "require(" + JSON.stringify(target) + ")";
    });
    const target = path.join(output, file + ".js");
    await fs.mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
    await fs.writeFile(target, code, { flag: "wx", mode: 0o444 });
    members[file] = {
      sourceBytes: Buffer.byteLength(source),
      sourceSha256: sha(Buffer.from(source)),
      compiledBytes: Buffer.byteLength(code),
      compiledSha256: sha(Buffer.from(code)),
    };
  }
  await fs.writeFile(
    path.join(output, "manifest.json"),
    JSON.stringify({
      format: 1,
      root: output,
      checkout: root,
      entry: "test/phase30/native-video-sql.entry.ts.js",
      members,
    }),
    { flag: "wx", mode: 0o444 },
  );
  return path.join(output, "test/phase30/native-video-sql.entry.ts.js");
}
module.exports = { compile, files };
if (require.main === module)
  compile(process.cwd(), process.env.RUNNER_TEMP || "")
    .then(async (entry) =>
      process.stdout.write(
        entry +
          "\t" +
          sha(
            await fs.readFile(path.resolve(entry, "../../../manifest.json")),
          ) +
          "\n",
      ),
    )
    .catch(() => {
      console.error("NATIVE_SQL_COMPILE_FAILED");
      process.exitCode = 1;
    });
