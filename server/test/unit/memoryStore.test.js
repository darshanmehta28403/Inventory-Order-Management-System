import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryStore } from '../../src/lib/kv/memoryStore.js';

describe('memory KV store (Redis stand-in)', () => {
  test('get/set/del', async () => {
    const kv = createMemoryStore();
    assert.equal(await kv.get('a'), null);
    await kv.set('a', 'x');
    assert.equal(await kv.get('a'), 'x');
    await kv.del('a');
    assert.equal(await kv.get('a'), null);
  });

  test('values expire after their TTL', async () => {
    let now = 1_000;
    const kv = createMemoryStore({ now: () => now });
    await kv.set('k', 'v', 10);
    now += 9_999;
    assert.equal(await kv.get('k'), 'v');
    now += 1;
    assert.equal(await kv.get('k'), null);
  });

  test('incrWithTtl implements a fixed window counter', async () => {
    let now = 0;
    const kv = createMemoryStore({ now: () => now });
    assert.deepEqual(await kv.incrWithTtl('rl', 60), [1, 60]);
    now += 30_000;
    assert.deepEqual(await kv.incrWithTtl('rl', 60), [2, 30]);
    now += 30_000; // window over
    assert.deepEqual(await kv.incrWithTtl('rl', 60), [1, 60]);
  });

  test('incr keeps counting (cache namespace versions)', async () => {
    const kv = createMemoryStore();
    assert.equal(await kv.incr('v'), 1);
    assert.equal(await kv.incr('v'), 2);
  });
});
