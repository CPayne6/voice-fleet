import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { getTableColumns } from 'drizzle-orm';
import { getTableConfig } from 'drizzle-orm/pg-core';
import { migrate } from './database';
import { schema } from './schema';

test('Drizzle column metadata matches migrated operations and identity schemas', async () => {
  const db = new PGlite();
  try {
    await migrate(sql => db.query(sql));
    const result = await db.query<{ table_schema: string; table_name: string; column_name: string; data_type: string; is_nullable: string }>(
      `SELECT table_schema, table_name, column_name, data_type, is_nullable FROM information_schema.columns
       WHERE table_schema IN ('operations','identity') ORDER BY table_schema, table_name, ordinal_position`);
    for (const [tableName, table] of Object.entries(schema)) {
      const config = getTableConfig(table);
      const actual = result.rows.filter(row => row.table_schema === config.schema && row.table_name === config.name);
      const columns = Object.values(getTableColumns(table));
      assert.deepEqual(actual.map(row => row.column_name).sort(), columns.map(column => column.name).sort(), `${tableName} columns`);
      for (const column of columns) {
        const row = actual.find(item => item.column_name === column.name)!;
        assert.equal(row.data_type, column.getSQLType(), `${tableName}.${column.name} type`);
        assert.equal(row.is_nullable === 'NO', column.notNull, `${tableName}.${column.name} nullability`);
      }
    }
    assert.equal(schema.events.sequence.getSQLType(), 'bigint');
    assert.equal(schema.events.sequence.dataType, 'bigint');
    assert.equal(schema.events.payload.dataType, 'json');
    assert.equal(schema.events.createdAt.dataType, 'date');
  } finally { await db.close(); }
});
