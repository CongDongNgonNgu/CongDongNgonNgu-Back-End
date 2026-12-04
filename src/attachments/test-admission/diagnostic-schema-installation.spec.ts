import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import {
  prepareDiagnosticSchema,
  DIAGNOSTIC_SCHEMA_NAMESPACE_SQL,
} from "./diagnostic-schema-installation";
import { RUN_LEDGER_DDL } from "./run-ledger-schema";
import { ACTIVATION_CONTROL_DDL } from "./activation-control-schema";
import { STARTUP_EXPECTATION_DDL } from "./startup-expectation-schema";
/** Explicit SQL model: original transaction/ACK order; not actual canonical DDL execution. */
function fixture(mode = "absent") {
  const events: string[] = [],
    abort = new AbortController();
  let phase = 0,
    enter!: () => void,
    resume!: () => void;
  const entered = new Promise<void>((resolve) => {
      enter = resolve;
    }),
    resumed = new Promise<void>((resolve) => {
      resume = resolve;
    });
  const rows = readdirSync("database/migrations")
    .filter((n) => n.endsWith(".sql") && !n.endsWith(".down.sql"))
    .sort()
    .map((filename) => ({
      filename,
      checksum: createHash("sha256")
        .update(
          readFileSync(join("database/migrations", filename), "utf8")
            .replace(/\r\n/g, "\n")
            .replace(/\r/g, "\n"),
        )
        .digest("hex"),
    }));
  const query = jest.fn(
    async (text: string, values?: unknown[]): Promise<any> => {
      events.push(text);
      if (text.startsWith("SELECT current_database"))
        return {
          rowCount: 1,
          rows: [
            {
              database_name: "neondb",
              schema_name: "public",
              server_version: 180001,
              transaction_read_only: "on",
            },
          ],
        };
      if (text.includes("FROM public.schema_migrations"))
        return { rowCount: rows.length, rows };
      if (text === DIAGNOSTIC_SCHEMA_NAMESPACE_SQL) {
        expect(values).toEqual(["phase30_test_execution"]);
        return mode === "existing"
          ? { rowCount: 1, rows: [{ nspname: "phase30_test_execution" }] }
          : { rowCount: 0, rows: [] };
      }
      if (text === "CREATE SCHEMA phase30_test_execution" && mode === "race")
        throw Error("DUPLICATE_SCHEMA");
      if (text === ACTIVATION_CONTROL_DDL && mode === "ddl-error")
        throw Error("ORIGINAL_DDL_FAILURE");
      if (text === "COMMIT" && phase === 2 && mode === "hold-commit") {
        enter();
        await resumed;
      }
      return { rowCount: null, rows: [] };
    },
  );
  const releases: ReturnType<typeof jest.fn>[] = [],
    sql = {
      query,
      connect: jest.fn(async () => {
        phase++;
        const release = jest.fn(() => {
          events.push("RELEASE");
          if (mode === "release-abort" && phase === 2) abort.abort();
        });
        releases.push(release);
        return { query, release };
      }),
    };
  return { sql, events, abort, releases, entered, resume: () => resume() };
}
it("default check is read-only and dispatches no schema DDL", async () => {
  const f = fixture();
  expect(
    await prepareDiagnosticSchema(
      f.sql,
      f.abort.signal,
      performance.now() + 10000,
    ),
  ).toEqual({ state: "ABSENT_VERIFIED" });
  expect(f.events.filter((x) => x.startsWith("BEGIN"))).toEqual([
    "BEGIN READ ONLY",
    "BEGIN READ ONLY",
  ]);
  expect(f.events.some((x) => /^CREATE|^ALTER|^DROP|^TRUNCATE/.test(x))).toBe(
    false,
  );
  expect(f.releases).toHaveLength(2);
});
it("explicit apply atomically creates only fixed namespace and all three original source definitions", async () => {
  const f = fixture();
  expect(
    await prepareDiagnosticSchema(
      f.sql,
      f.abort.signal,
      performance.now() + 10000,
      true,
    ),
  ).toEqual({ state: "INSTALLED" });
  expect(f.events.slice(-6)).toEqual([
    "CREATE SCHEMA phase30_test_execution",
    RUN_LEDGER_DDL,
    ACTIVATION_CONTROL_DDL,
    STARTUP_EXPECTATION_DDL,
    "COMMIT",
    "RELEASE",
  ]);
  expect(f.events.filter((x) => x === "BEGIN")).toHaveLength(1);
  expect(f.releases.every((x) => x.mock.calls.length === 1)).toBe(true);
});
it.each([false, true])(
  "existing or partial namespace rejects mode%s with no DDL or history reset",
  async (apply) => {
    const f = fixture("existing");
    await expect(
      prepareDiagnosticSchema(
        f.sql,
        f.abort.signal,
        performance.now() + 10000,
        apply,
      ),
    ).rejects.toThrow("REQUIRES_COMPATIBLE_REVIEW");
    expect(f.events.some((x) => /^CREATE|^ALTER|^DROP|^TRUNCATE/.test(x))).toBe(
      false,
    );
    expect(f.events.slice(-2)).toEqual(["ROLLBACK", "RELEASE"]);
  },
);
it.each(["race", "ddl-error"])(
  "original %s rejects and joins rollback without automatic retry",
  async (mode) => {
    const f = fixture(mode);
    await expect(
      prepareDiagnosticSchema(
        f.sql,
        f.abort.signal,
        performance.now() + 10000,
        true,
      ),
    ).rejects.toThrow();
    expect(f.events.slice(-2)).toEqual(["ROLLBACK", "RELEASE"]);
    expect(
      f.events.filter((x) => x === "CREATE SCHEMA phase30_test_execution"),
    ).toHaveLength(1);
  },
);
it("stop while original COMMIT ACK is held does not release or declare absence", async () => {
  const f = fixture("hold-commit"),
    task = prepareDiagnosticSchema(
      f.sql,
      f.abort.signal,
      performance.now() + 10000,
      true,
    );
  void task.catch(() => undefined);
  try {
    await f.entered;
    f.abort.abort();
    let settled = false;
    void task.then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      },
    );
    await Promise.resolve();
    expect(settled).toBe(false);
    expect(f.releases[1]).not.toHaveBeenCalled();
    f.resume();
    await expect(task).rejects.toThrow("STOPPED");
    expect(f.releases[1]).toHaveBeenCalledTimes(1);
  } finally {
    f.resume();
    await task.catch(() => undefined);
  }
});

it("revocation during original release cannot publish an installed result", async () => {
  const f = fixture("release-abort");
  await expect(
    prepareDiagnosticSchema(
      f.sql,
      f.abort.signal,
      performance.now() + 10000,
      true,
    ),
  ).rejects.toThrow("STOPPED");
  expect(f.events.slice(-2)).toEqual(["COMMIT", "RELEASE"]);
});
