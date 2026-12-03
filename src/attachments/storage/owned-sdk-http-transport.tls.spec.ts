import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawn } from "node:child_process";
import ts from "typescript";
const {
  observeOriginalTlsChild,
} = require("../../../test/fixtures/sdk-loopback-tls/observe-child.cjs");
it.each(["trusted", "untrusted"])(
  "joins genuine loopback TLS originals (%s), without production TLS hooks",
  async (mode) => {
    const root = mkdtempSync(join(tmpdir(), "owned-sdk-tls-"));
    let dispatched = false,
      originalClosed = false;
    try {
      const compiled = join(root, "owned.cjs");
      writeFileSync(
        compiled,
        ts.transpileModule(
          readFileSync(
            resolve("src/attachments/storage/owned-sdk-http-transport.ts"),
            "utf8",
          ),
          {
            compilerOptions: {
              module: ts.ModuleKind.CommonJS,
              target: ts.ScriptTarget.ES2022,
            },
          },
        ).outputText,
      );
      const fixture = resolve("test/fixtures/sdk-loopback-tls");
      const child = spawn(
        process.execPath,
        [
          join(fixture, "run.cjs"),
          compiled,
          join(fixture, "key.pem"),
          join(fixture, "cert.pem"),
          mode,
        ],
        {
          env: {
            PATH: process.env.PATH,
            SystemRoot: process.env.SystemRoot,
            NODE_PATH: resolve("node_modules"),
            ...(mode === "trusted"
              ? { NODE_EXTRA_CA_CERTS: join(fixture, "cert.pem") }
              : {}),
          },
          stdio: ["ignore", "pipe", "pipe"],
        },
      );
      dispatched = true;
      const result = await observeOriginalTlsChild(child);
      originalClosed = true;
      expect(result).toEqual({
        code: 0,
        errors: [],
        output:
          mode === "trusted"
            ? "OWNED_TLS_REUSE_EXPECT_CLOSE_PASS\nOWNED_TLS_QUEUED_ABORT_CLOSE_PASS\nOWNED_TLS_HEADERS_NOT_CLOSE_PASS\nOWNED_GENUINE_SDK_TLS_CLOSE_PASS\n"
            : "OWNED_TLS_REJECT_UNTRUSTED_CLOSE_PASS\n",
      });
    } finally {
      // Error/TERM/KILL do not authorize removal while original child close is unknown.
      if (!dispatched || originalClosed)
        rmSync(root, { recursive: true, force: true });
    }
  },
  25000,
);
