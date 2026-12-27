'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createHash, randomUUID } = require('node:crypto');
const { setTimeout: sleep } = require('node:timers/promises');
const { enroll, origin, client } = require('./enroll.cjs');
const { store, load, mutate, acquire } = require('./state.cjs');
const { runOnce, markInterrupted, sameConnection } = require('./cli.cjs');
const { createExisting, identity } = require('./existing-relay.cjs');

// Each exact group has separate protected state and a process-wide filesystem lock.
function createRuntime(options = {}) {
  let state = 'idle',
    file,
    release,
    controller,
    task,
    connecting,
    closed = false,
    existing;
  const status = () =>
    existing?.interrupted()
      ? {
          state: 'interrupted',
          notice: 'Outcome unknown. Revoke this grant in Fleet, then disconnect and connect again.',
        }
      : { state };
  const wait = async (ms) => {
    await sleep(ms, undefined, { signal: controller.signal });
  };
  async function stop() {
    controller?.abort();
    existing?.stop();
    existing = undefined;
    if (connecting) await connecting.catch(() => {});
    if (task) await task.catch(() => {});
    task = undefined;
    release?.();
    release = undefined;
    controller = undefined;
  }
  async function connect(input, linkingHash) {
    if (closed) throw Error('Runtime is closed');
    if (controller && state === 'revoked') await stop();
    if (controller) throw Error('Runtime is already active');
    if (
      !input ||
      !['claude', 'codex'].includes(input.provider) ||
      typeof input.alias !== 'string' ||
      input.alias.length > 32 ||
      !/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(input.alias) ||
      typeof input.workspace !== 'string' ||
      typeof (input.openApproval ?? options.openBrowser) !== 'function' ||
      (input.shareAnswers !== undefined && typeof input.shareAnswers !== 'boolean')
    )
      throw Error('Invalid connection');
    const base = origin(input.deviceOrigin).origin,
      ownerOrigin = origin(input.ownerOrigin).origin;
    if (base === ownerOrigin) throw Error('Distinct device and owner origins required');
    const workspace = fs.realpathSync(input.workspace);
    if (!fs.statSync(workspace).isDirectory()) throw Error('Workspace unavailable');
    const agents = [{ provider: input.provider, workspace, displayName: input.alias, allowEdits: false }],
      shareAnswers = input.shareAnswers === true;
    const key = createHash('sha256')
      .update(
        JSON.stringify([
          base,
          ownerOrigin,
          input.provider,
          workspace,
          input.alias,
          ...(linkingHash ? ['existing', linkingHash] : []),
        ]),
      )
      .digest('hex');
    const dir = options.stateDirectory || path.join(os.homedir(), '.fleet-connect', 'plugin-groups');
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const stat = fs.lstatSync(dir);
    if (!stat.isDirectory() || stat.isSymbolicLink() || (process.platform !== 'win32' && stat.mode & 0o077))
      throw Error('Local state directory must be private');
    const candidate = path.join(dir, key + '.json');
    const acquired = acquire(candidate + '.lock');
    file = candidate;
    release = acquired;
    controller = new AbortController();
    const signal = controller.signal;
    state = 'pending';
    connecting = (async () => {
      let previous = fs.existsSync(file) ? load(file) : undefined;
      if (
        previous?.revoked ||
        (!previous?.pending && previous && Array.isArray(previous.bindings) && !previous.bindings.length) ||
        previous?.pendingExpired
      ) {
        fs.renameSync(file, path.join(dir, '.retired-' + randomUUID() + '.json'));
        previous = undefined;
      }
      if (previous && (previous.hostHash || undefined) !== linkingHash)
        throw Error('Connection details changed');
      if (previous && !sameConnection(previous, base, ownerOrigin, agents, shareAnswers))
        throw Error('Connection details changed');
      if (!previous || previous.pending) {
        const request = options.request || client(base, options.fetch);
        let opened;
        const binding = await enroll({
          base,
          ownerOrigin,
          agents,
          pending: previous?.pending,
          request,
          wait,
          show: () => {},
          qr: (url) => {
            if (controller.signal.aborted) throw Error('Stopped');
            opened = Promise.resolve((input.openApproval ?? options.openBrowser)(url));
            opened.catch(() => {
              controller?.abort();
            });
          },
          onPending: (pending) => {
            if (controller.signal.aborted) throw Error('Stopped');
            if (!previous)
              store(
                file,
                {
                  origin: base,
                  ownerOrigin,
                  agents,
                  shareAnswers,
                  pending,
                  revoked: false,
                  ...(linkingHash ? { hostHash: linkingHash } : {}),
                },
                { create: true },
              );
          },
        });
        if (opened) await opened;
        if (controller.signal.aborted) throw Error('Stopped');
        binding.bindings = binding.bindings.map((member) => ({
          ...member,
          shareAnswers,
          workspace,
          allowEdits: false,
        }));
        store(file, { ...binding, revoked: false, ...(linkingHash ? { hostHash: linkingHash } : {}) });
      }
      markInterrupted(file);
      if (linkingHash)
        existing = createExisting({
          file,
          hostHash: linkingHash,
          guard: () => {
            if (signal.aborted) throw Error('Stopped');
          },
          send: options.send,
        });
      state = load(file).bindings.some((x) => x.interrupted) ? 'interrupted' : 'linked';
      task = (async () => {
        while (!controller.signal.aborted) {
          try {
            const root = load(file);
            if (root.revoked || !root.bindings.length) {
              state = 'revoked';
              break;
            }
            if (existing) await existing.cycle();
            else
              for (const member of root.bindings)
                await (options.runOnce || runOnce)(file, member.id, undefined, undefined, () => {
                  if (signal.aborted) throw Error('Stopped');
                }, input.manager===true);
            const current = load(file);
            state =
              current.revoked || !current.bindings.length
                ? 'revoked'
                : current.bindings.some((x) => x.interrupted)
                  ? 'interrupted'
                  : 'online';
            if (state === 'revoked') break;
          } catch (error) {
            if (controller.signal.aborted) break;
            if ([401, 403].includes(error.status)) {
              try {
                mutate(file, (x) => {
                  x.revoked = true;
                });
              } catch {}
              state = 'revoked';
              break;
            }
            state = 'linked';
          }
          try {
            await wait(options.pollIntervalMs || 2000);
          } catch {
            break;
          }
        }
        if (state === 'revoked') existing?.stop();
      })();
      return { state: 'linked' };
    })();
    try {
      return await connecting;
    } catch (error) {
      if (file && fs.existsSync(file) && error.message === 'Device request expired or revoked') {
        try {
          mutate(file, (x) => {
            if (x.pending) x.pendingExpired = true;
          });
        } catch {}
      }
      controller?.abort();
      release?.();
      release = undefined;
      controller = undefined;
      if (state !== 'revoked') state = 'idle';
      throw error;
    } finally {
      connecting = undefined;
    }
  }
  async function disconnect() {
    if (!file || !release) throw Error('No active local grant');
    if (fs.existsSync(file))
      mutate(file, (x) => {
        x.revoked = true;
      });
    await stop();
    state = 'revoked';
  }
  async function close() {
    await stop();
    closed = true;
    if (state !== 'revoked') state = 'idle';
  }
  async function linkExisting(input) {
    if (controller && state !== 'revoked') throw Error('Runtime is already active');
    return connect(input, identity(input?.localIdentity));
  }
  function waitExisting(input) {
    if (!existing) throw Error('Session unavailable');
    return existing.waitExisting(input);
  }
  function replyExisting(input) {
    if (!existing) throw Error('Session unavailable');
    return existing.replyExisting(input);
  }
  return {
    connect: (input) => connect(input, undefined),
    linkExisting,
    waitExisting,
    replyExisting,
    async managerCall(input) {
      if(!existing) throw Error('Session unavailable');
      return existing.managerCall(input);
    },
    status,
    disconnect,
    close,
  };
}
module.exports = { createRuntime };
