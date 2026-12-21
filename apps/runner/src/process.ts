import { openSession, Provider } from './worker';

type Message = { type: 'open'; provider: Provider } | { type: 'turn'; id: number; prompt: string } | { type: 'close' };
const controller = new AbortController();
let session: Awaited<ReturnType<typeof openSession>> | undefined;
let opening = false;
let closing = false;
function send(message: object) { if (process.connected) process.send?.(message); }
async function close() { if (closing) return; closing = true; controller.abort(); await session?.close(); process.disconnect?.(); }
process.on('disconnect', () => { void close(); });
process.on('message', (message: Message) => {
  void (async () => {
    if (message.type === 'close') return close();
    if (message.type === 'open') {
      if (opening || session) throw new Error('Session already opened');
      opening = true;
      if (!['fixture', 'claude', 'codex'].includes(message.provider)) throw new Error('Invalid provider');
      session = await openSession(message.provider, controller.signal);
      if (closing) { await session.close(); return; }
      send({ type: 'ready' });
    } else if (message.type === 'turn') {
      if (!session || typeof message.prompt !== 'string' || Buffer.byteLength(message.prompt) > 65536) throw new Error('Invalid turn');
      const result = await session.turn(message.prompt);
      send({ type: 'result', id: message.id, result });
    }
  })().catch(error => { send({ type: 'error', id: message.type === 'turn' ? message.id : undefined, error: String(error instanceof Error ? error.message : error) }); });
});
