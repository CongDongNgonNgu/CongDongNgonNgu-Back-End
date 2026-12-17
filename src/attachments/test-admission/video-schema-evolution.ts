import { createHash, randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { RUN_LEDGER_DDL } from "./run-ledger-schema";
import { ACTIVATION_CONTROL_DDL } from "./activation-control-schema";
import { VIDEO_SCHEMA_REFERENCE } from "./video-schema-legacy-patches";
const fail = (): never => {
  throw Error("TEST_ADMISSION_SCHEMA_EVOLUTION");
};
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const canonical = (s: string) => s.replace(/\r\n/g, "\n");
const base = "phase30_test_execution";
const names = [
  "runs",
  "slots",
  "request_candidates",
  "request_attempts",
  "bound_operations",
  "operation_edges",
  "operation_slots",
  "internal_cleanup_entries",
  "activation_controls",
];
const quote = (s: string) => '"' + s.replace(/"/g, '""') + '"';
function scope(sql: string, schema: string) {
  return sql.split(base).join(schema);
}
export function legacyImageLedgerDdl(): string {
  let sql = canonical(RUN_LEDGER_DDL);
  if (sha(sql) !== VIDEO_SCHEMA_REFERENCE.currentDdlSha256) return fail();
  for (const patch of VIDEO_SCHEMA_REFERENCE.patches) {
    if (sql.split(patch.current).length !== 2) return fail();
    sql = sql.replace(patch.current, patch.legacy);
  }
  if (sha(sql) !== VIDEO_SCHEMA_REFERENCE.legacyDdlSha256) return fail();
  return sql;
}
function options(raw: unknown): { schema: string; database: string } {
  if (
    !raw ||
    typeof raw !== "object" ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(raw)) ||
    Reflect.ownKeys(raw).length !== 3
  )
    return fail();
  const out: Record<string, unknown> = {};
  for (const key of ["schema", "database", "optIn"]) {
    const d = Object.getOwnPropertyDescriptor(raw, key);
    if (!d?.enumerable || !("value" in d)) return fail();
    out[key] = d.value;
  }
  if (
    typeof out.schema !== "string" ||
    !(
      out.schema === base || /^phase30_evolution_[a-f0-9]{32}$/.test(out.schema)
    ) ||
    !["neondb", "congdongngonngu_phase22_ci"].includes(
      out.database as string,
    ) ||
    out.optIn !== "OWNED_TEST_VIDEO_EVOLUTION"
  )
    return fail();
  return { schema: out.schema, database: out.database as string };
}
interface Constraint {
  table: string;
  name: string;
  kind: string;
  definition: string;
  validated: boolean;
}
interface Catalog {
  namespace: unknown[];
  dependencies: unknown[];
  inventory: unknown[];
  types: unknown[];
  tables: unknown[];
  columns: unknown[];
  constraints: Constraint[];
  triggers: unknown[];
  indexes: unknown[];
  functions: unknown[];
}
async function catalog(c: PoolClient, schema: string): Promise<Catalog> {
  const params = [schema, names];
  const normalize = (rows: Record<string, unknown>[]) =>
    rows.map((row) =>
      Object.fromEntries(
        Object.entries(row).map(([key, value]) => {
          const sqlFields = [
            "definition",
            "default_expression",
            "referenced_table",
            "qualification",
            "identity",
          ];
          if (
            typeof value === "string" &&
            (sqlFields.includes(key) || key === "prosrc")
          ) {
            // Do not erase changes inside literals, comments, roles or ACLs.
            const parts = value.split(
              /('(?:''|[^'])*'|--[^\n]*|\/\*[\s\S]*?\*\/)/g,
            );
            const reference = new RegExp(
              "(?<![A-Za-z0-9_$])" + schema + "[.]",
              "g",
            );
            return [
              key,
              parts
                .map((part, i) =>
                  i % 2
                    ? part
                    : part
                        .split('"' + schema + '".')
                        .join('"' + base + '".')
                        .replace(reference, base + "."),
                )
                .join(""),
            ];
          }
          if (key === "function_schema" && value === schema) return [key, base];
          return [key, value];
        }),
      ),
    );
  const query = async (sql: string) =>
    normalize((await c.query(sql, params)).rows);
  const namespace = await query(
    `SELECT pg_get_userbyid(nspowner) AS owner,nspacl FROM pg_namespace WHERE nspname=$1 AND $2::text[] IS NOT NULL`,
  );
  const dependencies = await query(
    `SELECT i.type,i.name,i.identity FROM pg_depend d JOIN pg_namespace n ON n.oid=d.refobjid CROSS JOIN LATERAL pg_identify_object(d.classid,d.objid,d.objsubid) i WHERE d.refclassid='pg_namespace'::regclass AND n.nspname=$1 AND d.deptype='n' AND $2::text[] IS NOT NULL ORDER BY i.type,i.name,i.identity`,
  );
  const inventory = await query(
    `SELECT relname,relkind,relpersistence FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname=$1 AND $2::text[] IS NOT NULL ORDER BY relname`,
  );
  const types = await query(
    `SELECT typname,typtype,typcategory,typnotnull,typdefault,typacl FROM pg_type t JOIN pg_namespace n ON n.oid=t.typnamespace WHERE n.nspname=$1 AND $2::text[] IS NOT NULL ORDER BY typname`,
  );
  const tables = await query(
    `SELECT c.relname AS name,c.relkind,c.relpersistence,pg_get_userbyid(c.relowner) AS owner,c.relacl,c.relrowsecurity,c.relforcerowsecurity,c.reloptions FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname=$1 AND c.relname=ANY($2) ORDER BY c.relname`,
  );
  const columns = await query(
    `SELECT c.relname AS table,a.attnum,a.attname,format_type(a.atttypid,a.atttypmod) AS type,a.attnotnull,a.attidentity,a.attgenerated,a.attacl,pg_get_expr(d.adbin,d.adrelid,false) AS default_expression,cn.nspname AS collation_schema,co.collname FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid JOIN pg_namespace n ON n.oid=c.relnamespace LEFT JOIN pg_attrdef d ON d.adrelid=c.oid AND d.adnum=a.attnum LEFT JOIN pg_collation co ON co.oid=a.attcollation LEFT JOIN pg_namespace cn ON cn.oid=co.collnamespace WHERE n.nspname=$1 AND c.relname=ANY($2) AND a.attnum>0 AND NOT a.attisdropped ORDER BY c.relname,a.attnum`,
  );
  const constraints = (await query(
    `SELECT c.relname AS table,k.conname AS name,k.contype AS kind,pg_get_constraintdef(k.oid,false) AS definition,k.convalidated AS validated,k.conenforced,k.condeferrable,k.condeferred,k.connoinherit,k.conkey,k.confkey,CASE WHEN k.confrelid=0 THEN NULL ELSE k.confrelid::regclass::text END AS referenced_table FROM pg_constraint k JOIN pg_class c ON c.oid=k.conrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname=$1 AND c.relname=ANY($2) ORDER BY c.relname,k.conname`,
  )) as unknown as Constraint[];
  const triggers = await query(
    `SELECT c.relname AS table,t.tgisinternal,CASE WHEN t.tgisinternal THEN NULL ELSE t.tgname END AS name,t.tgenabled,t.tgtype,t.tgdeferrable,t.tginitdeferred,t.tgattr::text,t.tgnargs,encode(t.tgargs,'hex') AS arguments,pg_get_expr(t.tgqual,t.tgrelid,false) AS qualification,k.conname AS constraint_name,p.proname AS function_name,pn.nspname AS function_schema,CASE WHEN t.tgisinternal THEN NULL ELSE pg_get_triggerdef(t.oid,false) END AS definition FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace JOIN pg_proc p ON p.oid=t.tgfoid JOIN pg_namespace pn ON pn.oid=p.pronamespace LEFT JOIN pg_constraint k ON k.oid=t.tgconstraint WHERE n.nspname=$1 AND c.relname=ANY($2) ORDER BY c.relname,t.tgisinternal,name,k.conname,t.tgtype,p.proname`,
  );
  const indexes = await query(
    `SELECT c.relname AS table,i.relname AS name,pg_get_indexdef(i.oid) AS definition,x.indisvalid,x.indisready,x.indislive,x.indisunique,x.indisprimary,x.indisreplident,pg_get_userbyid(i.relowner) AS owner,i.relacl,i.reloptions FROM pg_index x JOIN pg_class i ON i.oid=x.indexrelid JOIN pg_class c ON c.oid=x.indrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname=$1 AND c.relname=ANY($2) ORDER BY c.relname,i.relname`,
  );
  const functions = await (async () => {
    const rows = (
      await c.query(
        `SELECT p.proname,pg_get_function_identity_arguments(p.oid) AS arguments,pg_get_function_result(p.oid) AS result,l.lanname,pg_get_userbyid(p.proowner) AS owner,p.proacl,p.prosrc,p.probin,p.prosecdef,p.proleakproof,p.proisstrict,p.provolatile,p.proparallel,p.proconfig,p.procost,p.prorows,p.prokind FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace JOIN pg_language l ON l.oid=p.prolang WHERE n.nspname=$1 AND $2::text[] IS NOT NULL ORDER BY p.proname,arguments`,
        params,
      )
    ).rows;
    return normalize(rows);
  })();
  return {
    namespace,
    dependencies,
    inventory,
    types,
    tables,
    columns,
    constraints,
    triggers,
    indexes,
    functions,
  };
}
const same = (a: unknown, b: unknown) =>
  JSON.stringify(a) === JSON.stringify(b);
/** Explicit owned TEST tooling only. No startup/import connection or deployed privilege grant. */
export async function evolveOwnedTestVideoSchema(
  pool: Pick<Pool, "connect" | "options">,
  raw: unknown,
): Promise<"UPGRADED" | "ALREADY_CURRENT"> {
  if (
    sha(canonical(ACTIVATION_CONTROL_DDL)) !==
    VIDEO_SCHEMA_REFERENCE.activationDdlSha256
  )
    return fail();
  const o = options(raw),
    legacy = legacyImageLedgerDdl(),
    current = canonical(RUN_LEDGER_DDL);
  const connection = Object.getOwnPropertyDescriptor(
    pool.options ?? {},
    "connectionString",
  );
  if (
    !connection ||
    !("value" in connection) ||
    typeof connection.value !== "string"
  )
    return fail();
  let target: URL;
  try {
    target = new URL(connection.value);
  } catch {
    return fail();
  }
  if (decodeURIComponent(target.pathname.slice(1)) !== o.database)
    return fail();
  if (target.searchParams.getAll("options").length > 1) return fail();
  const startupOptions = target.searchParams.get("options");
  if (
    startupOptions &&
    startupOptions !== "-c search_path=" + o.schema + ",public"
  )
    return fail();
  const guardInput = new URL(target.toString());
  guardInput.searchParams.delete("options");
  // Reuse the original pure TEST guard; SqlHarness derives only this exact direct endpoint.
  if (
    guardInput.hostname ===
    "ep-crimson-grass-azmsfir8.c-3.ap-southeast-1.aws.neon.tech"
  )
    guardInput.hostname =
      "ep-crimson-grass-azmsfir8-pooler.c-3.ap-southeast-1.aws.neon.tech";
  try {
    const {
      validatedTestTarget,
    } = require("../../../scripts/phase30-sql-target.cjs");
    validatedTestTarget(guardInput.toString());
  } catch {
    return fail();
  }
  const c = await pool.connect().catch(() => fail());
  const refs = [
    "phase30_ref_" + randomUUID().replace(/-/g, ""),
    "phase30_ref_" + randomUUID().replace(/-/g, ""),
  ];
  let poison = false;
  try {
    await c.query("BEGIN");
    await c.query("SET LOCAL lock_timeout='2000ms'");
    await c.query("SET LOCAL statement_timeout='15000ms'");
    await c.query("SET LOCAL search_path=pg_catalog");
    const pre = (
      await c.query(
        `SELECT current_database() AS db,current_user AS role,current_setting('server_version_num')::int AS version,pg_get_userbyid(n.nspowner) AS owner,n.nspacl FROM pg_namespace n WHERE n.nspname=$1`,
        [o.schema],
      )
    ).rows[0];
    if (
      !pre ||
      pre.db !== o.database ||
      pre.version < 180000 ||
      pre.version >= 190000 ||
      pre.owner !== pre.role
    )
      return fail();
    for (const table of names)
      await c.query(
        "LOCK TABLE " +
          quote(o.schema) +
          "." +
          quote(table) +
          " IN ACCESS EXCLUSIVE MODE",
      );
    for (let i = 0; i < refs.length; i++) {
      if (!/^phase30_ref_[a-f0-9]{32}$/.test(refs[i])) return fail();
      await c.query("CREATE SCHEMA " + quote(refs[i]));
      await c.query(scope(i === 0 ? legacy : current, refs[i]));
      await c.query(scope(ACTIVATION_CONTROL_DDL, refs[i]));
    }
    const before = await catalog(c, o.schema),
      old = await catalog(c, refs[0]),
      next = await catalog(c, refs[1]);
    let outcome: "UPGRADED" | "ALREADY_CURRENT";
    if (same(before, next)) outcome = "ALREADY_CURRENT";
    else {
      if (!same(before, old)) return fail();
      const changed = next.constraints.filter(
        (n) => !old.constraints.some((x) => same(x, n)),
      );
      const removed = old.constraints.filter(
        (n) => !next.constraints.some((x) => same(x, n)),
      );
      if (
        changed.length !== 4 ||
        removed.length !== 4 ||
        changed.some(
          (n) =>
            n.kind !== "c" ||
            !["bound_operations", "internal_cleanup_entries"].includes(n.table),
        )
      )
        return fail();
      for (let i = 0; i < changed.length; i++) {
        const n = changed[i];
        await c.query(
          "ALTER TABLE " +
            quote(o.schema) +
            "." +
            quote(n.table) +
            " ADD CONSTRAINT " +
            quote("phase30_video_upgrade_" + i) +
            " " +
            n.definition +
            " NOT VALID",
        );
        await c.query(
          "ALTER TABLE " +
            quote(o.schema) +
            "." +
            quote(n.table) +
            " VALIDATE CONSTRAINT " +
            quote("phase30_video_upgrade_" + i),
        );
      }
      for (const name of ["guard_run", "guard_internal_cleanup"]) {
        const start = current.indexOf(
          "CREATE FUNCTION " + base + "." + name + "() RETURNS trigger\n",
        );
        if (start < 0) return fail();
        const end = current.indexOf("END $$;", start);
        if (end < 0) return fail();
        const fragment = current
          .slice(start, end + 7)
          .replace("CREATE FUNCTION ", "CREATE OR REPLACE FUNCTION ");
        await c.query(scope(fragment, o.schema));
      }
      for (const n of removed)
        await c.query(
          "ALTER TABLE " +
            quote(o.schema) +
            "." +
            quote(n.table) +
            " DROP CONSTRAINT " +
            quote(n.name),
        );
      for (let i = 0; i < changed.length; i++) {
        const n = changed[i];
        await c.query(
          "ALTER TABLE " +
            quote(o.schema) +
            "." +
            quote(n.table) +
            " RENAME CONSTRAINT " +
            quote("phase30_video_upgrade_" + i) +
            " TO " +
            quote(n.name),
        );
      }
      if (!same(await catalog(c, o.schema), next)) return fail();
      outcome = "UPGRADED";
    }
    for (const ref of refs) {
      const owned = (
        await c.query(
          "SELECT pg_get_userbyid(nspowner)=current_user AS owned FROM pg_namespace WHERE nspname=$1",
          [ref],
        )
      ).rows[0];
      if (!owned?.owned) return fail();
      await c.query("DROP SCHEMA " + quote(ref) + " CASCADE");
    }
    await c.query("COMMIT");
    return outcome;
  } catch {
    await c.query("ROLLBACK").catch(() => {
      poison = true;
    });
    return fail();
  } finally {
    c.release(poison);
  }
}
