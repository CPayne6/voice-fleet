const phrases = {
  started: 'has started.',
  running: 'has started.',
  queued: '',
  progress: 'has an update.',
  verified: 'passed its browser checks.',
  completed: 'is finished.',
  cancelled: 'was cancelled.',
  blocked: 'needs your input.',
  approval: 'needs your approval.',
  failed: 'failed. Check the task details.',
} as const;

export interface FleetEvent {
  id: string;
  task: string | number;
  subject?: string;
  kind: keyof typeof phrases;
  result?: { saved: boolean; checkPassed: boolean; checkFailed?: boolean; fixture: boolean };
}

export class Announcements {
  private seen = new Set<string>();
  private pending = new Map<string | number, string>();
  private quietUntil = 0;
  mode: 'live' | 'digest' = 'live';

  get pendingCount(): number { return this.pending.size; }
  routineAllowed(now = Date.now()) { return this.mode === 'live' && now >= this.quietUntil; }

  deliveryFailed(id: string) { this.seen.delete(id); }

  snooze(now = Date.now()) {
    this.quietUntil = now + 15 * 60_000;
  }

  receive(event: FleetEvent, now = Date.now()): string | null {
    if (this.seen.has(event.id)) return null;
    this.seen.add(event.id);
    if (this.seen.size > 1000) this.seen.delete(this.seen.values().next().value!);
    if (event.kind === 'queued') return null;
    const subject = event.subject ?? `Task ${event.task}`;
    let speech = `${subject} ${phrases[event.kind]}`;
    if (event.kind==='completed' && event.result && !event.result.fixture) {
      const change = event.result.saved ? 'Changes saved.' : 'No changes saved.';
      const check = event.result.checkPassed ? 'The repository check passed.' : 'No passing check was recorded.';
      speech = `${subject} finished. ${change} ${check}`;
    }
    if (event.kind==='failed' && event.result && !event.result.fixture) {
      const reason = event.result.checkFailed ? 'failed its repository check' : 'failed';
      speech = `${subject} ${reason}. ${event.result.saved ? 'Changes saved.' : 'No changes saved.'}`;
    }
    this.pending.delete(event.task);
    if (event.kind === 'approval' || event.kind === 'blocked') return speech;
    if (this.routineAllowed(now)) return speech;
    this.pending.set(event.task, speech);
    return null;
  }

  drain(limit = 3): string[] {
    const messages: string[] = [];
    const count = Number.isFinite(limit) ? Math.max(0, Math.floor(limit)) : 0;
    for (const [task, speech] of this.pending) {
      if (messages.length >= count) break;
      messages.push(speech);
      this.pending.delete(task);
    }
    return messages;
  }
}

export { normalizeSessionName, parseCommand } from './commands';
export type { Command, SessionSelector } from './commands';
export { WakeGate } from './commands';
export { taskStatus } from './commands';
