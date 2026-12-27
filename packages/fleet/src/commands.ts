export type SessionSelector = { name: string } | { sessionNumber: number };

export type Command =
  | { kind: 'queue'; goal: string; project?: string }
  | { kind: 'steer'; message: string; task?: number; project?: string }
  | { kind: 'status'; task?: number }
  | { kind: 'session-start'; name: string; goal: string; project?: string }
  | { kind: 'session-list' }
  | { kind: 'session-status'; session: SessionSelector }
  | { kind: 'session-steer'; session: SessionSelector; message: string }
  | { kind: 'copilot-prepare'; repo:string; branch:string; goal:string }
  | { kind: 'copilot-confirm' }
  | { kind: 'environment-list' }
  | { kind: 'environment-describe'; connector: string }
  | { kind: 'environment-prepare'; connector: string; name: string; project: string; message: string }
  | { kind: 'environment-confirm'; connector: string; name: string }
  | { kind: 'connector-session-list'; connector: string }
  | { kind: 'connector-session-status'; connector: string; name: string }
  | { kind: 'connector-session-steer'; connector: string; name: string; message: string }
  | { kind: 'plugin-list' }
  | { kind: 'plugin-describe'; plugin: string }
  | { kind: 'plugin-query'; plugin: string; action: string; target: string }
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

export function normalizeSessionName(value: string): string | null {
  const name = value.trim();
  return name.length <= 32 && /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/i.test(name) ? name.toLowerCase() : null;
}

function sessionSelector(value: string): SessionSelector | null {
  const input = value.trim();
  const numeric = /^number\s+([a-z0-9 -]+)$/i.exec(input)?.[1] ?? (/^\d+$/.test(input) ? input : null);
  if (numeric !== null) {
    const sessionNumber = spokenNumber(numeric.toLowerCase());
    return Number.isSafeInteger(sessionNumber) && sessionNumber > 0 ? { sessionNumber } : null;
  }
  const name = normalizeSessionName(input);
  return name ? { name } : null;
}

function pluginCommand(input: string): Command | null {
  if (/^list (?:plug-?ins|connected apps)[.!?]*$/i.test(input)) return { kind: 'plugin-list' };
  const describe = /^describe (?:plug-?in|app) ([a-z0-9-]+)[.!?]*$/i.exec(input);
  if (describe) {
    const plugin = normalizeSessionName(describe[1]);
    return plugin ? { kind: 'plugin-describe', plugin } : { kind: 'unknown' };
  }
  const query = /^ask ([a-z0-9-]+) for ([a-z0-9-]+) of ([a-z0-9-]+)[.!?]*$/i.exec(input);
  if (query) {
    const plugin = normalizeSessionName(query[1]);
    const action = normalizeSessionName(query[2]);
    const target = normalizeSessionName(query[3]);
    return plugin && action && target ? { kind: 'plugin-query', plugin, action, target } : { kind: 'unknown' };
  }
  if (/^(?:list (?:plug-?ins|connected apps)|describe (?:plug-?in|app)|ask)\b/i.test(input)) return { kind: 'unknown' };
  return null;
}

function connectorSessionCommand(input: string): Command | null {
  if (/^list environments[.!?]*$/i.test(input)) return { kind: 'environment-list' };
  const describe = /^describe environment ([a-z0-9-]+)[.!?]*$/i.exec(input);
  if (describe) {
    const connector = normalizeSessionName(describe[1]);
    return connector ? { kind: 'environment-describe', connector } : { kind: 'unknown' };
  }
  const start = /^start (?:agent|session) ([a-z0-9-]+) on ([a-z0-9-]+) (?:for|in) project ([a-z0-9-]+) to\s+([\s\S]+)$/i.exec(input);
  if (start) {
    const name = normalizeSessionName(start[1]);
    const connector = normalizeSessionName(start[2]);
    const project = normalizeSessionName(start[3]);
    const message = start[4].trim();
    if (!name || !connector || !project || !message || message.length > 2000 ||
        /\b(?:(?:on|for|in) (?:connector|project|environment|session)|(?:start|tell) (?:session|agent))\b/i.test(message)) return { kind: 'unknown' };
    return { kind: 'environment-prepare', name, connector, project, message };
  }
  const confirm = /^confirm start ([a-z0-9-]+) on ([a-z0-9-]+)[.!?]*$/i.exec(input);
  if (confirm) {
    const name = normalizeSessionName(confirm[1]);
    const connector = normalizeSessionName(confirm[2]);
    return name && connector ? { kind: 'environment-confirm', name, connector } : { kind: 'unknown' };
  }
  const list = /^list sessions on ([a-z0-9-]+)[.!?]*$/i.exec(input);
  if (list) {
    const connector = normalizeSessionName(list[1]);
    return connector ? { kind: 'connector-session-list', connector } : { kind: 'unknown' };
  }
  const status = /^check session ([a-z0-9-]+) on ([a-z0-9-]+)[.!?]*$/i.exec(input);
  if (status) {
    const name = normalizeSessionName(status[1]);
    const connector = normalizeSessionName(status[2]);
    return name && connector ? { kind: 'connector-session-status', connector, name } : { kind: 'unknown' };
  }
  const steer = /^tell session ([a-z0-9-]+) on ([a-z0-9-]+) to\s+([\s\S]+)$/i.exec(input);
  if (steer) {
    const name = normalizeSessionName(steer[1]);
    const connector = normalizeSessionName(steer[2]);
    const message = steer[3].trim();
    if (!name || !connector || !message || message.length > 2000 || /\b(?:(?:on|for|in) (?:connector|project|environment|session)|(?:start|tell) (?:session|agent))\b/i.test(message)) {
      return { kind: 'unknown' };
    }
    return { kind: 'connector-session-steer', connector, name, message };
  }
  // An invalid qualifier belongs to this command family, never the local one.
  const target = input.split(/\s+to(?:\s|$)/i, 1)[0];
  if (/^list sessions\s+on\b|^(?:check|tell) session\s+.+?\s+on\b/i.test(target)) return { kind: 'unknown' };
  return null;
}

function sessionCommand(input: string): Command | null {
  const start = /^start session ([\w-]+)(?: on project ([a-z][a-z0-9-]{0,31}))? to\s+([\s\S]+)$/i.exec(input);
  if (start) {
    const name = normalizeSessionName(start[1]);
    const project = start[2]?.toLowerCase();
    const goal = start[3].trim();
    if (!name || !goal || goal.length > 2000 || /\b(?:on|for) (?:project|session)\b/i.test(goal)) return { kind: 'unknown' };
    return { kind: 'session-start', name, goal, ...(project ? {project} : {}) };
  }
  if (/^list sessions[.!?]*$/i.test(input)) return { kind: 'session-list' };
  const status = /^check session (.+?)[.!?]*$/i.exec(input);
  if (status) {
    const session = sessionSelector(status[1]);
    return session ? { kind: 'session-status', session } : { kind: 'unknown' };
  }
  const steer = /^tell session (.+?) to\s+([\s\S]+)$/i.exec(input);
  if (steer) {
    const session = sessionSelector(steer[1]);
    const message = steer[2].trim();
    if (!session || !message || message.length > 2000 || /\b(?:on|for) (?:project|session)\b/i.test(message)) return { kind: 'unknown' };
    return { kind: 'session-steer', session, message };
  }
  return null;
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
  const prepare=/^prepare copilot task on ([a-z][a-z0-9-]{0,31}) branch ([a-z0-9._/-]{1,100}) to\s+([\s\S]+)$/i.exec(input);
  if(prepare){const repo=normalizeSessionName(prepare[1]),branch=prepare[2],goal=prepare[3].trim();return repo&&goal.length>0&&goal.length<=2000&&!branch.includes('..')&&!branch.endsWith('/')?{kind:'copilot-prepare',repo,branch,goal}:{kind:'unknown'};}
  if(/^confirm copilot task[.!?]*$/i.test(input))return {kind:'copilot-confirm'};
  if(/^(?:prepare|confirm) copilot task\b/i.test(input))return {kind:'unknown'};
  const scoped = pluginCommand(input) ?? connectorSessionCommand(input) ?? sessionCommand(input);
  if (scoped) return scoped;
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
