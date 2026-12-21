import { Client } from 'pg';

interface ListenerClient {
  connect(): Promise<unknown>;
  query(sql: string): Promise<unknown>;
  end(): Promise<void>;
  on(event: 'error', listener: (error: Error) => void): this;
  on(event: 'end', listener: () => void): this;
  on(event: 'notification', listener: (message: {channel: string}) => void): this;
}

export class WorkerListener {
  private client?: ListenerClient;
  private timer?: ReturnType<typeof setTimeout>;
  private stopped = false;
  private connecting = false;
  private delay = 250;
  private generation = 0;
  private closing = new Set<Promise<void>>();
  constructor(private readonly refresh: () => void, private readonly factory: () => ListenerClient = () => new Client()) {}

  start(): void { void this.connect(); }

  private dispose(client: ListenerClient): void {
    const close = client.end().catch(() => {});
    this.closing.add(close);
    void close.finally(() => this.closing.delete(close));
  }

  private async connect(): Promise<void> {
    if (this.stopped || this.connecting || this.client) return;
    this.connecting = true;
    const generation = ++this.generation;
    const client = this.factory();
    this.client = client;
    let failed = false;
    const disconnect = () => {
      if (failed || generation !== this.generation) return;
      failed = true;
      if (this.client === client) this.client = undefined;
      this.dispose(client);
      this.connecting = false;
      if (!this.stopped) this.schedule();
    };
    client.on('error', disconnect);
    client.on('end', disconnect);
    client.on('notification', message => {
      if (!failed && !this.stopped && message.channel === 'fleet_jobs_changed') this.refresh();
    });
    try {
      await client.connect();
      if (failed || this.stopped) return;
      await client.query('LISTEN fleet_jobs_changed');
      if (failed || this.stopped) return;
      this.delay = 250;
      this.connecting = false;
      this.refresh();
    } catch { disconnect(); }
  }

  private schedule(): void {
    if (this.timer || this.stopped) return;
    const wait = this.delay;
    this.delay = Math.min(this.delay * 2, 30000);
    this.timer = setTimeout(() => { this.timer = undefined; void this.connect(); }, wait);
    this.timer.unref();
  }

  async close(): Promise<void> {
    if (this.stopped) return;
    this.stopped = true;
    ++this.generation;
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    if (this.client) { const client = this.client; this.client = undefined; this.dispose(client); }
    await Promise.all([...this.closing]);
  }
}
