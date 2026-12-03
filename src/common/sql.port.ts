import type { QueryResult, QueryResultRow } from "pg";
/** Promise-only string queries. No driver callback/config/raw-resource API. */
export interface SqlQuery {
  query<R extends QueryResultRow = any>(
    text: string,
    values?: unknown[],
  ): Promise<QueryResult<R>>;
}
export interface SqlClient extends SqlQuery {
  release(error?: Error | boolean): void;
}
/** A consumer interface, not lifecycle/target approval or a resource receipt. */
export interface SqlPool<C extends SqlClient = SqlClient> extends SqlQuery {
  connect(): Promise<C>;
}
