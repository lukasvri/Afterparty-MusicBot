import { test } from 'node:test';
import assert from 'node:assert/strict';
import { queueKeys } from '../src/lib/rooms/queue-keys.ts';

const song = (id: string, entryId?: string) => ({ id, ...(entryId && { entryId }) });

test('a song keeps its key when the ones before it leave, move or arrive', () => {
  const [a, b, c] = [song('aaa', 'e1'), song('bbb', 'e2'), song('ccc')];
  assert.deepEqual(queueKeys([a, b, c]), ['e1', 'e2', 'ccc']);
  assert.deepEqual(queueKeys([b, c]), ['e2', 'ccc']);
  assert.deepEqual(queueKeys([song('new'), c, a, b]), ['new', 'ccc', 'e1', 'e2']);
});

test('the same song twice has two keys, also when both name the same entry', () => {
  for (const twice of [
    [song('aaa'), song('bbb'), song('aaa'), song('aaa')],
    [song('aaa', 'e'), song('bbb', 'e'), song('ccc', 'e')],
    [song('aaa'), song('aaa:2'), song('aaa')],
  ]) {
    const keys = queueKeys(twice);
    assert.equal(new Set(keys).size, twice.length, keys.join());
  }
  assert.deepEqual(queueKeys([]), []);
});
