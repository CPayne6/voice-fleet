'use strict';
const { randomUUID, createHash } = require('node:crypto');
const { load, mutate } = require('./state.cjs');
const { post, runOnce } = require('./cli.cjs');
const { safeSummary } = require('./session.cjs');
const forbidden =
  /\b(?:approv(?:e|es|ed|ing|al|als)|authori[sz](?:e|es|ed|ing|ation)|force[\s-]*push)\b|(?:^|\s)--force(?:-with-lease)?\b/i;
function identity(value) {
  if (typeof value !== 'string' || !value.trim() || value.length > 512 || /[\x00-\x1f\x7f]/.test(value))
    throw Error('Invalid host identity');
  return createHash('sha256')
    .update('fleet-existing\0' + value)
    .digest('hex');
}
function createExisting({ file, hostHash, guard, send = post }) {
  let waiter,
    active,
    stopped = false;
  const checked = (value) => {
    guard();
    if (stopped || identity(value) !== hostHash) throw Error('Session unavailable');
  };
  const locate = () => {
    const root = load(file),
      member = root.bindings?.[0];
    if (root.revoked || !member || root.hostHash !== hostHash || !['read', 'followup'].includes(member.grant))
      throw Error('Session unavailable');
    return { root, member, base: '/api/devices/' + root.id + '/bindings/' + member.id };
  };
  async function authorize() {
    const { root, member, base } = locate();
    const r = await send(
      root.origin,
      base + '/authorize',
      { sessionId: member.sessionId, generation: member.generation },
      root.proof,
    );
    guard();
    if (
      !r ||
      r.sessionId !== member.sessionId ||
      r.generation !== member.generation ||
      r.grant !== 'followup'
    )
      throw Error('Session unavailable');
    return { root, member, base };
  }
  function cancelWait() {
    if (waiter) {
      const w = waiter;
      waiter = undefined;
      w.cleanup();
      w.resolve(null);
    }
  }
  function waitExisting({ localIdentity, signal, timeoutMs=60000 } = {}) {
    checked(localIdentity);
    if (!Number.isInteger(timeoutMs) || timeoutMs<1 || timeoutMs>60000) throw Error('Invalid wait interval');
    if (waiter || active || locate().member.existingBusy) throw Error('Session busy');
    if (signal?.aborted) return Promise.resolve(null);
    return new Promise((resolve) => {
      const timeout = setTimeout(cancelWait, timeoutMs);
      const abort = () => cancelWait();
      signal?.addEventListener('abort', abort, { once: true });
      waiter = {
        resolve,
        cleanup: () => {
          clearTimeout(timeout);
          signal?.removeEventListener('abort', abort);
        },
        signal,
      };
    });
  }
  async function cycle() {
    let delivery;
    const wrapped = async (...args) => {
      const result = await send(...args);
      if (delivery && args[1].endsWith('/result')) {
        try {
          await authorize();
          if (stopped || !waiter || waiter !== delivery.waiter || waiter.signal?.aborted)
            throw Error('Waiter unavailable');
          const w = waiter;
          waiter = undefined;
          w.cleanup();
          active = delivery;
          w.resolve({ receipt: delivery.receipt, instruction: delivery.instruction });
        } catch {
          delivery = undefined;
        }
      }
      return result;
    };
    const { member } = locate();
    const execute = async (binding, item) => {
      guard();
      if (item.op === 'progress')
        return {
          sessionId: binding.sessionId,
          generation: binding.generation,
          state: waiter ? 'running' : 'waiting',
          canFollowUp: !!waiter && !active && !binding.existingBusy && binding.grant === 'followup',
          ...(binding.shareAnswers && binding.lastAnswer ? { summary: binding.lastAnswer } : {}),
        };
      if (
        item.op !== 'followup' ||
        binding.grant !== 'followup' ||
        !waiter ||
        active ||
        binding.existingBusy ||
        !item.message ||
        typeof item.message !== 'string' ||
        item.message.length > 2000 ||
        forbidden.test(item.message) ||
        typeof item.idempotencyKey !== 'string' ||
        !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(item.idempotencyKey)
      )
        throw Error('Follow-up unavailable');
      const targetWaiter = waiter;
      await authorize();
      if (!waiter || waiter !== targetWaiter || waiter.signal?.aborted) throw Error('Waiter unavailable');
      const receipt = randomUUID();
      mutate(file, (root) => {
        guard();
        const m = root.bindings[0];
        if (
          root.revoked ||
          root.hostHash !== hostHash ||
          m.id !== binding.id ||
          m.sessionId !== binding.sessionId ||
          m.generation !== binding.generation ||
          m.grant !== 'followup'
        )
          throw Error('Session unavailable');
        m.existingRequests ??= {};
        if (m.existingRequests[item.idempotencyKey] || Object.keys(m.existingRequests).length >= 1000)
          throw Error('Request unavailable');
        m.existingRequests[item.idempotencyKey] = { receipt, status: 'unknown' };
        m.lastWorkKey = item.idempotencyKey;
        m.existingBusy = true;
        delete m.lastAnswer;
      });
      delivery = { receipt, instruction: item.message, key: item.idempotencyKey, waiter: targetWaiter,
        managerVoice:item.managerVoice===true };
      return {
        sessionId: binding.sessionId,
        generation: binding.generation,
        idempotencyKey: item.idempotencyKey,
        requestId: receipt,
      };
    };
    return runOnce(file, member.id, wrapped, execute, guard);
  }
  async function managerCall({ localIdentity, operation, args, signal }) {
    checked(localIdentity);
    const turn = active;
    const path = { list_delegates: 'delegates', delegate_to_agent: 'delegate', check_delegation: 'check-delegation' }[operation];
    if (!turn || turn.receipt !== args.receipt || !path || signal?.aborted) throw Error('Manager unavailable');
    const { root, member, base } = await authorize();
    const requireActive = () => {
      checked(localIdentity);
      if (signal?.aborted || active !== turn) throw Error('Manager unavailable');
    };
    requireActive();
    const discovery = operation === 'list_delegates';
    if (!discovery && (args.version !== turn.version || !turn.targets?.some(target =>
      target.targetBindingId === args.targetBindingId && target.expectedSessionId === args.expectedSessionId &&
      target.expectedGeneration === args.expectedGeneration))) throw Error('Target unavailable');
    if (operation === 'delegate_to_agent' && forbidden.test(args.instruction)) throw Error('Instruction unavailable');
    const result = await send(root.origin, base + '/' + path, {
      ...args, sessionId:member.sessionId, generation:member.generation,
    }, root.proof);
    requireActive();
    const field = value => typeof value === 'string' && value.length <= 200 && value.trim() && !/[\x00-\x1f\x7f]/.test(value);
    turn.manager = true;
    if (discovery) {
      if (!field(result?.version) || (turn.version && turn.version!==result.version) ||
          !Array.isArray(result.agents) || result.agents.length>20) throw Error('Grant unavailable');
      const agents=result.agents.map(({targetBindingId,expectedSessionId,expectedGeneration,displayName,provider})=>{
        if (![targetBindingId,expectedSessionId,expectedGeneration,displayName,provider].every(field) ||
            targetBindingId===member.id || expectedSessionId===member.sessionId) throw Error('Invalid target');
        return {targetBindingId,expectedSessionId,expectedGeneration,displayName,provider};
      });
      turn.version=result.version;
      turn.targets=agents;
      return {version:turn.version,agents};
    }
    const { targetBindingId, sessionId, generation, requestId, status, reply }=result;
    if (targetBindingId!==args.targetBindingId || sessionId!==args.expectedSessionId ||
        generation!==args.expectedGeneration || requestId!==args.requestId ||
        !(operation==='delegate_to_agent'?status==='accepted':['running','completed','failed','unknown'].includes(status)))
      throw Error('Invalid work receipt');
    return {targetBindingId,sessionId,generation,requestId,status,
      ...(['accepted','completed'].includes(status) && safeSummary(reply) ? {reply:safeSummary(reply)} : {})};
  }
  async function replyExisting({ localIdentity, receipt, answer } = {}) {
    checked(localIdentity);
    if (
      !active ||
      receipt !== active.receipt ||
      typeof answer !== 'string' ||
      !answer.trim() ||
      answer.length > 500
    )
      throw Error('Receipt unavailable');
    const entry = active;
    active = undefined;
    const { root, member, base } = await authorize();
    if (entry.manager && !entry.managerVoice) {
      await send(root.origin,base+'/finish-delegation',{sessionId:member.sessionId,generation:member.generation,receipt},root.proof);
    }
    checked(localIdentity);
    mutate(file, (root) => {
      guard();
      const m = root.bindings[0],
        record = m.existingRequests?.[entry.key];
      if (
        root.revoked ||
        root.hostHash !== hostHash ||
        m.grant !== 'followup' ||
        record?.receipt !== receipt ||
        record.status !== 'unknown'
      )
        throw Error('Receipt unavailable');
      record.status = 'completed';
      m.existingBusy = false;
      // A private voice turn must never reappear in a different phone's status or digest.
      m.lastAnswer = !entry.managerVoice && m.shareAnswers ? safeSummary(answer) : undefined;
      m.turnState = 'completed';
      if (entry.managerVoice) return;
      m.outbox ??= [];
      m.outbox.push({ id: randomUUID(), kind: 'completed', occurredAt: new Date().toISOString() });
    });
    if (entry.managerVoice) {
      checked(localIdentity);
      const shared = member.shareAnswers && locate().member.shareAnswers && safeSummary(answer);
      await send(root.origin,base+'/finish-delegation',{sessionId:member.sessionId,generation:member.generation,receipt,
        ...(shared ? {answer:shared} : {})},root.proof);
    }
    return { state: 'completed' };
  }
  function stop() {
    stopped = true;
    active = undefined;
    cancelWait();
  }
  function interrupted() {
    try {
      return !!locate().member.existingBusy && !active;
    } catch {
      return false;
    }
  }
  return { cycle, waitExisting, replyExisting, managerCall, interrupted, stop };
}
module.exports = { createExisting, identity };
