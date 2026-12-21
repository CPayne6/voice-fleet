import { drizzle as proxy } from 'drizzle-orm/pg-proxy';
import { drizzle as postgres } from 'drizzle-orm/node-postgres';
import { Pool, Client } from 'pg';

// Query-only adapters (including PGlite) return objects rather than positional
// rows. Typed projections must use distinct SQL column names; transactions stay
// on the underlying driver, since pg-proxy does not provide transactions.
export function orm(db: { query(sql: string, params?: any[]): Promise<{ rows: any[] }> }) {
  if (db instanceof Pool || db instanceof Client) return postgres(db);
  return proxy(async (sql, params, method) => {
    const result = await db.query(sql, params);
    return { rows: method === 'all' ? result.rows.map(row => Object.values(row)) : result.rows };
  });
}
