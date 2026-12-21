export type Command =
  | { kind: 'queue'; goal: string; project?: string }
  | { kind: 'steer'; message: string; task?: number; project?: string }
  | { kind: 'status'; task?: number }
  | { kind: 'digest' | 'snooze' | 'stop' | 'live' | 'batch' | 'projects' | 'ambiguous-project' | 'unknown' };

function spokenNumber(value: string) {
  const units = 'one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(' ');
  const tens = 'twenty thirty forty fifty sixty seventy eighty ninety'.split(' ');
  if (/^\d+$/.test(value)) return Number(value);
  if (units.includes(value)) return units.indexOf(value)+1;
  const [prefix, suffix, extra] = value.split(/[ -]/);
  const digit = suffix ? units.indexOf(suffix)+1 : 0;
  if (extra !== undefined || !tens.includes(prefix) || (suffix && (!digit || digit > 9))) return 0;
  return (tens.indexOf(prefix)+2)*10+digit;
}

export function taskStatus(task: number, jobs: ReadonlyArray<{taskNumber:number;status:string}>) {
  const job = jobs.find(item => item.taskNumber === task);
  if (!job) return 'I could not find task '+task+'.';
  const descriptions: Record<string,string> = {
    waiting:'needs approval', running:'is running', queued:'is queued', completed:'finished',
    cancelled:'was cancelled', failed:'failed', blocked:'needs your input',
    verifying:'is being checked', publishing:'is being published'
  };
  return 'Task '+task+' '+(Object.hasOwn(descriptions,job.status) ? descriptions[job.status] : 'has no available status')+'.';
}

export function parseCommand(text: string): Command {
  const input = text.trim();
  const status = /^(?:check (?:the )?(?:status (?:of |on )?)?|status (?:of |on )?|how(?:'s| is) )task (?:number )?([a-z0-9 -]+?)(?: doing)?[.?!]*$/i.exec(input);
  if (status) {
    const task = spokenNumber(status[1].toLowerCase().trim());
    return Number.isSafeInteger(task) && task > 0 ? {kind:'status',task} : {kind:'unknown'};
  }
  const projectSteering = /^tell project ([a-z][a-z0-9-]{0,31}) to\s+([\s\S]+)$/i.exec(input);
  if (projectSteering) {
    const message = projectSteering[2].trim();
    if (message && message.length <= 2000 && !/\b(?:on|for) project\b/i.test(message)) return {kind:'steer',project:projectSteering[1].toLowerCase(),message};
    return {kind:'unknown'};
  }
  if (/^tell project\b/i.test(input)) return {kind:'unknown'};
  const steering = /^tell (?:the agent|task (?:number )?((?:twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)[ -](?:one|two|three|four|five|six|seven|eight|nine)|\d+|[a-z]+))[,.:]?\s+([\s\S]+)$/i.exec(input);
  if (steering) {
    const message = steering[2].trim();
    if (/\b(?:on|for) project\b/i.test(message)) return {kind:'ambiguous-project'};
    const task = steering[1]?.toLowerCase();
    const number = task && spokenNumber(task);
    if (task) {
      if (!Number.isSafeInteger(number) || !number) return {kind:'unknown'};
      // Never treat a partial or multiple task number as an instruction.
      const next = message.toLowerCase().split(/[^a-z0-9]/,1)[0];
      if (spokenNumber(next) || /^(?:\d|(?:zero|hundred|thousand|million|and|or|through|task)\b)/i.test(message)) return {kind:'unknown'};
    }
    if (message && message.length <= 2000) return { kind: 'steer', message, ...(number ? {task:number} : {}) };
    return { kind: 'unknown' };
  }
  const named = /^(?:queue|cue|q) (?:a job for |job for )?project ([a-z][a-z0-9-]{0,31})[,.:]? to\s+([\s\S]+)$/i.exec(input);
  if (named && named[2].trim().length <= 2000 && !/\b(?:on|for) project\b/i.test(named[2])) {
    return {kind:'queue',project:named[1].toLowerCase(),goal:named[2].trim()};
  }
  // Explicit selectors must never become an unscoped default-repository job.
  if (/^(?:queue|cue|q) (?:(?:a )?job (?:for|to) )?project\b/i.test(input)) return {kind:'unknown'};
  const suffix = /^(?:queue|cue) (?:job|a job to)\s+([\s\S]+?)\s+(?:on|for) project\s+([a-z][a-z0-9-]{0,31})[.!?]*$/i.exec(input);
  if (suffix) {
    const goal = suffix[1].trim();
    if (!goal || goal.length > 2000 || /\b(?:on|for) project\b/i.test(goal)) return {kind:'unknown'};
    return {kind:'queue',project:suffix[2].toLowerCase(),goal};
  }
  if (/^(?:queue|cue) (?:job|a job to)\s+[\s\S]*\b(?:on|for) project\b/i.test(input)) return {kind:'unknown'};
  const queue = /^(?:queue|cue) (?:job|a job to)\s+([\s\S]+)$/i.exec(input);
  if (queue) {
    const goal = queue[1].trim();
    if (goal && goal.length <= 2000) return { kind: 'queue', goal };
    return { kind: 'unknown' };
  }
  switch (input.toLowerCase().replace(/[.!?]+$/, '').trim()) {
    case 'list projects':
    case 'what projects are available': return { kind: 'projects' };
    case 'check status': return { kind: 'status' };
    case 'what finished': return { kind: 'digest' };
    case 'snooze updates': return { kind: 'snooze' };
    case 'stop speaking': return { kind: 'stop' };
    case 'live mode': return { kind: 'live' };
    case 'digest mode': return { kind: 'batch' };
    default: return { kind: 'unknown' };
  }
}

export class WakeGate {
  private phrase = '';
  private armedUntil = 0;

  reset(): void { this.phrase = ''; this.armedUntil = 0; }

  receive(transcript: string, phrase: string, now = Date.now()): string | null {
    const wake = phrase.trim().toLowerCase();
    if (wake !== this.phrase) { this.armedUntil = 0; this.phrase = wake; }
    if (!wake) return null;
    const input = transcript.trim();
    if (this.armedUntil && now <= this.armedUntil) {
      this.armedUntil = 0;
      return input || null;
    }
    this.armedUntil = 0;
    if (input.slice(0, wake.length).toLowerCase() !== wake) return null;
    const rest = input.slice(wake.length);
    if (rest && !/^[\s,.!?;:\u2013\u2014-]/.test(rest)) return null;
    const command = rest.replace(/^[\s,.!?;:\u2013\u2014-]+/, '').trim();
    if (command) return command;
    this.armedUntil = now + 8000;
    return '';
  }
}
