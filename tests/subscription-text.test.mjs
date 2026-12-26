import test from 'node:test';
import assert from 'node:assert/strict';
import { subscriptionText } from '../src/lib/overlay/subscription-text.ts';

test('Antigravity streams before completion and fills only missing text', async () => {
  let finish, receive;
  const stream = subscriptionText(new AbortController().signal, send => {
    receive = send;
    return new Promise(resolve => { finish = resolve; });
  });
  const first = stream.next();
  receive('Перша');
  assert.equal((await first).value, 'Перша');
  receive(' частина');
  finish('Перша частина і кінець');
  let rest = '';
  for await (const text of stream) rest += text;
  assert.equal(rest, ' частина і кінець');
});

test('Antigravity cancels waiting for output and propagates CLI errors', async () => {
  const controller = new AbortController();
  const pending = subscriptionText(controller.signal, () => new Promise(() => {})).next();
  controller.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  await assert.rejects(subscriptionText(new AbortController().signal,
    async () => { throw new Error('quota'); }).next(), /quota/);
});
