import test from 'node:test';
import assert from 'node:assert/strict';
import { openSession } from './runner';

test('fixture session retains its workspace across turns and closes', async () => {
  const controller = new AbortController();
  const session = await openSession('fixture', controller.signal);
  assert.equal(await session.turn('untrusted input'), 'Fixture passed');
  assert.equal(await session.turn('follow up'), 'Follow-up verified in same workspace');
  await session.close();
  await session.close();
  await assert.rejects(session.turn('after close'));
});

test('aborted fixture session cannot run', async () => {
  const controller = new AbortController();
  const session = await openSession('fixture', controller.signal);
  controller.abort();
  await assert.rejects(session.turn('after abort'));
  await session.close();
  await assert.rejects(openSession('fixture', controller.signal));
});
