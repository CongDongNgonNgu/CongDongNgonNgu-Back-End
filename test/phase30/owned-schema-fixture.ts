/** Test-only lifecycle. Runtime code never imports this module. */
type PoolResource = { end(): Promise<void> };
interface Entry {
  readonly schema: string;
  created: boolean;
  creationUnknown: boolean;
  pool?: PoolResource;
  poolClosed: boolean;
  schemaDropped: boolean;
  endTask?: Promise<void>;
  cleanupTask?: Promise<void>;
}
export class OwnedSchemaFixtures {
  private readonly entries = new Map<string, Entry>();
  private readonly handles = new WeakMap<object, Entry>();
  constructor(
    private readonly admin: { query: (sql: string) => Promise<unknown> },
  ) {}
  async setup<T extends PoolResource>(
    schema: string,
    open: () => T,
    install: (pool: T) => Promise<void>,
  ): Promise<Readonly<{ schema: string; pool: T }>> {
    if (
      !/^phase30_evolution_[a-f0-9]{32}$/.test(schema) ||
      this.entries.has(schema) ||
      this.entries.size >= 16
    )
      throw Error("UNOWNED_SCHEMA");
    const entry: Entry = {
      schema,
      created: false,
      creationUnknown: true,
      poolClosed: false,
      schemaDropped: false,
    };
    this.entries.set(schema, entry);
    try {
      await this.admin.query('CREATE SCHEMA "' + schema + '"');
    } catch (error) {
      throw error;
    }
    entry.created = true;
    entry.creationUnknown = false;
    try {
      const pool = open();
      entry.pool = pool;
      await install(pool);
      const handle = Object.freeze({ schema, pool });
      this.handles.set(handle, entry);
      return handle;
    } catch (original) {
      try {
        await this.retire(entry);
      } catch (cleanup) {
        throw new AggregateError(
          [original, cleanup],
          "OWNED_SCHEMA_SETUP_AND_CLEANUP_FAILED " + schema,
        );
      }
      throw original;
    }
  }
  private retire(entry: Entry): Promise<void> {
    if (entry.cleanupTask) return entry.cleanupTask;
    entry.cleanupTask = (async () => {
      if (entry.pool && !entry.poolClosed) {
        entry.endTask ??= Promise.resolve().then(() => entry.pool!.end());
        try {
          await entry.endTask;
          entry.poolClosed = true;
        } catch (error) {
          throw new AggregateError(
            [error],
            "OWNED_SCHEMA_END_UNKNOWN " + entry.schema,
          );
        }
      }
      if (!entry.created || entry.creationUnknown)
        throw Error("OWNED_SCHEMA_CREATE_UNKNOWN " + entry.schema);
      if (!entry.schemaDropped) {
        try {
          await this.admin.query('DROP SCHEMA "' + entry.schema + '" CASCADE');
          entry.schemaDropped = true;
        } catch (error) {
          throw new AggregateError(
            [error],
            "OWNED_SCHEMA_DROP_DEBT " + entry.schema,
          );
        }
      }
      this.entries.delete(entry.schema);
    })();
    void entry.cleanupTask.catch(() => {});
    return entry.cleanupTask;
  }
  async cleanup(handle: object): Promise<void> {
    const entry = this.handles.get(handle);
    if (!entry) throw Error("UNOWNED_SCHEMA");
    await this.retire(entry);
  }
  debt(): readonly Readonly<{
    schema: string;
    creationUnknown: boolean;
    poolClosed: boolean;
    schemaDropped: boolean;
  }>[] {
    return Object.freeze(
      [...this.entries.values()].map((e) =>
        Object.freeze({
          schema: e.schema,
          creationUnknown: e.creationUnknown,
          poolClosed: e.poolClosed,
          schemaDropped: e.schemaDropped,
        }),
      ),
    );
  }
}
