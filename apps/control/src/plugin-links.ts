type Database = { query(sql: string, params?: any[]): Promise<{ rows: any[] }> };

function checkName(name: string): void {
  if (typeof name !== 'string' || name.length > 32 || !/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(name)) {
    throw new Error('Invalid plugin name');
  }
}

/** The binding is a digest of the approved scope. Credentials stay in private configuration. */
export class PluginLinks {
  constructor(private readonly db: Database, private readonly issuer: string, private readonly subject: string) {
    for (const part of [issuer, subject]) {
      if (typeof part !== 'string' || !part.trim() || /[\u0000\uD800-\uDFFF]/u.test(part)) {
        throw new Error('Invalid plugin identity');
      }
    }
  }

  async active(): Promise<Map<string, string>> {
    const { rows } = await this.db.query(
      'SELECT name, binding FROM identity.plugin_links WHERE issuer=$1 AND subject=$2 ORDER BY name',
      [this.issuer, this.subject]);
    return new Map(rows.map(row => [row.name, row.binding]));
  }

  async link(name: string, binding: string): Promise<void> {
    checkName(name);
    if (typeof binding !== 'string' || !/^[0-9a-f]{64}$/.test(binding)) throw new Error('Invalid plugin binding');
    await this.db.query(
      'INSERT INTO identity.plugin_links (issuer, subject, name, binding) VALUES ($1,$2,$3,$4) ' +
      'ON CONFLICT (issuer, subject, name) DO UPDATE SET binding = EXCLUDED.binding',
      [this.issuer, this.subject, name, binding]);
  }

  async unlink(name: string): Promise<void> {
    checkName(name);
    await this.db.query('DELETE FROM identity.plugin_links WHERE issuer=$1 AND subject=$2 AND name=$3',
      [this.issuer, this.subject, name]);
  }
}
