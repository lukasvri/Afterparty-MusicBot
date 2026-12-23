import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  forgetRoom,
  noteRoom,
  readRecentRooms,
  RECENT_ROOMS_KEY,
} from '../src/lib/rooms/recent-rooms.ts';

const HOUR = 3600000;
function store(initial?: string) {
  const data = new Map<string, string>(initial === undefined ? [] : [[RECENT_ROOMS_KEY, initial]]);
  let writes = 0;
  return {
    get: (key: string) => data.get(key) ?? null,
    set: (key: string, value: string) => {
      writes++;
      data.set(key, value);
      return true;
    },
    get writes() {
      return writes;
    },
    raw: () => data.get(RECENT_ROOMS_KEY),
  };
}
const room = (code: string, change = {}) => ({
  code,
  name: `Room ${code}`,
  isHost: false,
  expiresAt: 10 * HOUR,
  ...change,
});

test('the five latest rooms are kept, newest first, and each only once', () => {
  const storage = store();
  for (const code of ['ROOM0001', 'ROOM0002', 'ROOM0003', 'ROOM0004', 'ROOM0005', 'ROOM0006'])
    noteRoom(storage, room(code), HOUR);
  noteRoom(storage, room('ROOM0003', { name: 'Renamed', isHost: true }), HOUR);
  const rooms = readRecentRooms(storage, HOUR);
  assert.deepEqual(
    rooms.map(({ code }) => code),
    ['ROOM0003', 'ROOM0006', 'ROOM0005', 'ROOM0004', 'ROOM0002'],
  );
  assert.deepEqual(rooms[0], {
    code: 'ROOM0003',
    name: 'Renamed',
    host: true,
    until: 10 * HOUR,
  });
});

test('only the name, the code, the role and the end are stored', () => {
  const storage = store();
  noteRoom(storage, room('ROOM0001', { queue: ['private'], token: 'a'.repeat(64) }), HOUR);
  assert.deepEqual(JSON.parse(storage.raw()!), [
    { code: 'ROOM0001', name: 'Room ROOM0001', host: false, until: 10 * HOUR },
  ]);
});

test('the same room again every second is not written again', () => {
  const storage = store();
  noteRoom(storage, room('ROOM0001'), HOUR);
  noteRoom(storage, room('ROOM0001', { expiresAt: 10 * HOUR + 1000 }), HOUR);
  assert.equal(storage.writes, 1);
  noteRoom(storage, room('ROOM0001', { expiresAt: 12 * HOUR }), HOUR);
  assert.equal(storage.writes, 2);
});

test('a room that has ended is gone, and one can be removed by hand', () => {
  const storage = store();
  noteRoom(storage, room('ROOM0001', { expiresAt: 2 * HOUR }), HOUR);
  noteRoom(storage, room('ROOM0002'), HOUR);
  assert.deepEqual(
    readRecentRooms(storage, 3 * HOUR).map(({ code }) => code),
    ['ROOM0002'],
  );
  forgetRoom(storage, 'ROOM0002', HOUR);
  assert.deepEqual(
    readRecentRooms(storage, HOUR).map(({ code }) => code),
    ['ROOM0001'],
  );
});

test('damaged or foreign values never reach the page', () => {
  for (const value of ['', '{', 'null', '7', '{"code":"ROOM0001"}', '[null,3,"ROOM0001"]'])
    assert.deepEqual(readRecentRooms(store(value), HOUR), [], value);
  const good = { code: 'ROOM0001', name: 'Good', host: true, until: 10 * HOUR };
  const rooms = readRecentRooms(
    store(
      JSON.stringify([
        good,
        good,
        { ...good, code: '../admin' },
        { ...good, code: 'ROOM0002', name: 7 },
        { ...good, code: 'ROOM0003', until: 'soon' },
        { ...good, code: 'ROOM0004', name: 'x'.repeat(500), secret: 'a'.repeat(64) },
      ]),
    ),
    HOUR,
  );
  assert.deepEqual(rooms, [good, { ...good, code: 'ROOM0004', name: 'x'.repeat(80) }]);
});
