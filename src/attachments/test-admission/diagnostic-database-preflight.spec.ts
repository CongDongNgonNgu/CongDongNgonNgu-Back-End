import {
  diagnosticMigrationChecksum,
  preflightDiagnosticDatabase,
} from "./diagnostic-database-preflight";
import { readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { createHash } from "node:crypto";
const migrations = resolve("database/migrations");
const ledger = () =>
  readdirSync(migrations)
    .filter((name) => name.endsWith(".sql") && !name.endsWith(".down.sql"))
    .sort()
    .map((filename) => ({
      filename,
      checksum: createHash("sha256")
        .update(
          readFileSync(join(migrations, filename), "utf8")
            .replace(/\r\n/g, "\n")
            .replace(/\r/g, "\n"),
        )
        .digest("hex"),
    }));
function fixture(mode = "valid") {
  const events: string[] = [],
    abort = new AbortController();
  let rows = ledger();
  if (mode === "missing") rows = rows.slice(1);
  if (mode === "drift") rows[0] = { ...rows[0], checksum: "f".repeat(64) };
  if (mode === "duplicate") rows[1] = rows[0];
  if (mode === "extra")
    rows.push({ filename: "0040_foreign.sql", checksum: "e".repeat(64) });
  let releaseCommit!: () => void, enterCommit!: () => void;
  const enteredCommit = new Promise<void>((resolve) => {
    enterCommit = resolve;
  });
  const query = jest.fn(async (sql: string): Promise<any> => {
    events.push(sql);
    if (sql.startsWith("SELECT current_database"))
      return {
        rowCount: 1,
        rows: [
          {
            database_name: mode === "database" ? "foreign" : "neondb",
            schema_name: mode === "schema" ? "other" : "public",
            server_version: mode === "version" ? 170000 : 180001,
            transaction_read_only: "on",
          },
        ],
      };
    if (sql.includes("public.schema_migrations"))
      return { rowCount: rows.length, rows };
    if (sql === "COMMIT" && mode === "held-commit") {
      enterCommit();
      await new Promise<void>((resolve) => {
        releaseCommit = resolve;
      });
    }
    return { rowCount: null, rows: [] };
  });
  const release = jest.fn(() => {
    events.push("RELEASE");
  });
  const client = { query, release };
  const pool = { query, connect: jest.fn(async () => client) };
  return {
    pool,
    abort,
    events,
    release,
    query,
    enteredCommit,
    releaseCommit: () => releaseCommit(),
  };
}
it("reads only the fixed migration catalog and owns one complete read-only transaction and exact release", async () => {
  const f = fixture();
  await preflightDiagnosticDatabase(
    f.pool,
    f.abort.signal,
    performance.now() + 10000,
  );
  expect(f.pool.connect).toHaveBeenCalledTimes(1);
  expect(f.events[0]).toBe("BEGIN READ ONLY");
  expect(f.events.slice(-2)).toEqual(["COMMIT", "RELEASE"]);
  expect(
    f.events.some((sql) =>
      /CREATE|INSERT|UPDATE|DELETE|ADVISORY|LOCK TABLE/i.test(sql),
    ),
  ).toBe(false);
});
it.each([
  "database",
  "schema",
  "version",
  "missing",
  "drift",
  "duplicate",
  "extra",
])("rejects %s without committing or releasing early", async (mode) => {
  const f = fixture(mode);
  await expect(
    preflightDiagnosticDatabase(
      f.pool,
      f.abort.signal,
      performance.now() + 10000,
    ),
  ).rejects.toThrow();
  expect(f.events).not.toContain("COMMIT");
  expect(f.events.slice(-2)).toEqual(["ROLLBACK", "RELEASE"]);
});
it("does not settle its original promise or release while COMMIT ACK is held across stop", async () => {
  const f = fixture("held-commit");
  const task = preflightDiagnosticDatabase(
    f.pool,
    f.abort.signal,
    performance.now() + 10000,
  );
  void task.catch(() => undefined);
  await f.enteredCommit;
  expect(f.events).toContain("COMMIT");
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
  expect(f.release).not.toHaveBeenCalled();
  f.releaseCommit();
  await expect(task).rejects.toThrow();
  expect(f.release).toHaveBeenCalledTimes(1);
});

it("matches migrate.cjs CRLF then lone-CR normalization without treating raw bytes as the checksum", () => {
  const text = "SELECT 1;\n-- localized Ti?ng Vi?t\n";
  const expected = createHash("sha256").update(text).digest("hex");
  expect(diagnosticMigrationChecksum(text)).toBe(expected);
  expect(diagnosticMigrationChecksum(text.replace(/\n/g, "\r\n"))).toBe(
    expected,
  );
  expect(diagnosticMigrationChecksum(text.replace(/\n/g, "\r"))).toBe(expected);
});
it("holds the original source handle close through stop before any SQL checkout", async () => {
  const native: typeof import("node:fs/promises") = require("node:fs/promises"),
    originalOpen = native.open;
  let enterClose!: () => void, resumeClose!: () => void;
  const entered = new Promise<void>((resolve) => {
      enterClose = resolve;
    }),
    resumed = new Promise<void>((resolve) => {
      resumeClose = resolve;
    });
  const spy = jest
    .spyOn(native, "open")
    .mockImplementationOnce(async (file, flags) => {
      const handle = await originalOpen(file, flags),
        close = handle.close.bind(handle);
      jest.spyOn(handle, "close").mockImplementation(async () => {
        enterClose();
        await resumed;
        await close();
      });
      return handle;
    });
  const f = fixture(),
    task = preflightDiagnosticDatabase(
      f.pool,
      f.abort.signal,
      performance.now() + 10000,
    );
  void task.catch(() => undefined);
  try {
    await entered;
    f.abort.abort();
    let terminal = false;
    void task.then(
      () => {
        terminal = true;
      },
      () => {
        terminal = true;
      },
    );
    await Promise.resolve();
    expect(terminal).toBe(false);
    expect(f.pool.connect).not.toHaveBeenCalled();
    resumeClose();
    await expect(task).rejects.toThrow();
  } finally {
    resumeClose();
    await task.catch(() => undefined);
    spy.mockRestore();
    jest.restoreAllMocks();
  }
});
it("rejects pre-aborted or expired work before SQL checkout", async () => {
  const f = fixture();
  f.abort.abort();
  await expect(
    preflightDiagnosticDatabase(
      f.pool,
      f.abort.signal,
      performance.now() + 10000,
    ),
  ).rejects.toThrow();
  expect(f.pool.connect).not.toHaveBeenCalled();
  await expect(
    preflightDiagnosticDatabase(
      f.pool,
      new AbortController().signal,
      performance.now() - 1,
    ),
  ).rejects.toThrow();
  expect(f.pool.connect).not.toHaveBeenCalled();
});
it("does not release or roll back before an original BEGIN ACK held across stop", async () => {
  const f = fixture();
  let enter!: () => void, resume!: () => void;
  const entered = new Promise<void>((resolve) => {
      enter = resolve;
    }),
    resumed = new Promise<void>((resolve) => {
      resume = resolve;
    });
  const query = f.query.getMockImplementation()!;
  f.query.mockImplementation(async (sql) => {
    if (sql === "BEGIN READ ONLY") {
      f.events.push(sql);
      enter();
      await resumed;
      return { rowCount: null, rows: [] };
    }
    return query(sql);
  });
  const task = preflightDiagnosticDatabase(
    f.pool,
    f.abort.signal,
    performance.now() + 10000,
  );
  void task.catch(() => undefined);
  try {
    await entered;
    f.abort.abort();
    await Promise.resolve();
    expect(f.release).not.toHaveBeenCalled();
    expect(f.events).not.toContain("ROLLBACK");
    resume();
    await expect(task).rejects.toThrow();
    expect(f.events).toEqual(["BEGIN READ ONLY", "ROLLBACK", "RELEASE"]);
  } finally {
    resume();
    await task.catch(() => undefined);
  }
});
it("preserves original read failure and failed handle close without SQL checkout", async () => {
  const native: typeof import("node:fs/promises") = require("node:fs/promises"),
    originalOpen = native.open;
  const readFailure = Error("original-stat-failure"),
    closeFailure = Error("original-close-failure");
  let originalClose: (() => Promise<void>) | undefined;
  const spy = jest
    .spyOn(native, "open")
    .mockImplementationOnce(async (file, flags) => {
      const handle = await originalOpen(file, flags);
      originalClose = handle.close.bind(handle);
      jest.spyOn(handle, "stat").mockRejectedValue(readFailure);
      jest.spyOn(handle, "close").mockRejectedValue(closeFailure);
      return handle;
    });
  const f = fixture();
  try {
    await expect(
      preflightDiagnosticDatabase(
        f.pool,
        f.abort.signal,
        performance.now() + 10000,
      ),
    ).rejects.toMatchObject({ errors: [readFailure, closeFailure] });
    expect(f.pool.connect).not.toHaveBeenCalled();
  } finally {
    jest.restoreAllMocks();
    await originalClose?.();
    spy.mockRestore();
  }
});
it("rejects a transaction that reports read-write mode", async () => {
  const f = fixture(),
    query = f.query.getMockImplementation()!;
  f.query.mockImplementation(async (sql) => {
    const result = await query(sql);
    if (sql.startsWith("SELECT current_database"))
      result.rows[0].transaction_read_only = "off";
    return result;
  });
  await expect(
    preflightDiagnosticDatabase(
      f.pool,
      f.abort.signal,
      performance.now() + 10000,
    ),
  ).rejects.toThrow();
  expect(f.events).not.toContain("COMMIT");
  expect(f.events.slice(-2)).toEqual(["ROLLBACK", "RELEASE"]);
});
