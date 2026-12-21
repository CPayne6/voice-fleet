'use strict';

const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');

// Test double only. The synchronous block models ONE provider-owned transaction.
// The real provider must durably commit its receipt with the exact target handoff.
function mockProvider(grant, ids) {
  const rows = new Map(ids.map(sessionId => [sessionId, {
    accountId: grant.accountId, sessionId, generation: 'original',
    state: 'running', ignored: false, canFollowUp: true, title: 'private pane title',
  }]));
  const deliveries = [];
  const receipts = new Map();
  return {
    rows, deliveries, authorized: true,
    read(scopes) {
      // Deliberately return extra rows to test the adapter's output filtering.
      assert.ok(scopes.every(scope => scope.grantId === grant.grantId));
      return [...rows.values()];
    },
    acceptIfGeneration(command) {
      if (!command.requireGeneration || command.expectedGeneration !== command.generation) return { kind: 'denied' };
      return this.admit(command);
    },
    acceptIfRunning(command) {
      if (command.expectedGeneration !== undefined) return { kind: 'denied' };
      return this.admit(command);
    },
    admit({ accountId, grantId, sessionId, generation, message, idempotencyKey, noRevive, expectedGeneration }) {
      const scope = grant.sessions.find(item => item.sessionId === sessionId);
      if (!this.authorized || accountId !== grant.accountId || grantId !== grant.grantId ||
          scope?.allowFollowUp !== true || scope.generation !== generation || noRevive !== true ||
          (scope.requireGeneration ?? false) !== (expectedGeneration !== undefined)) {
        return { kind: 'denied' };
      }
      const row = rows.get(sessionId);
      if (!row || row.accountId !== accountId) return { kind: 'not-found' };
      if (row.generation !== generation) return { kind: 'conflict' };
      const key = JSON.stringify([accountId, grantId, idempotencyKey]);
      const prior = receipts.get(key);
      if (prior) {
        if (prior.sessionId !== sessionId || prior.message !== message || prior.generation !== generation) {
          return { kind: 'conflict' };
        }
        return { ...prior, kind: 'replayed' };
      }
      if (row.state !== 'running' || row.ignored !== false ||
          row.canFollowUp !== true) return { kind: 'conflict' };
      const receipt = { sessionId, generation, message, idempotencyKey, requestId: randomUUID() };
      deliveries.push({ sessionId, generation, message, requestId: receipt.requestId });
      receipts.set(key, receipt);
      if (this.loseNextReply) {
        this.loseNextReply = false;
        throw Error('Synthetic failure after acceptance');
      }
      return { ...receipt, kind: 'accepted' };
    },
  };
}

module.exports = { mockProvider };
