import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { SqliteRoomStore } from './sqlite-room-store.js';
import { buildApp } from './app.js';
import { createRoomRepository, roomPersistenceMode } from './room-storage.js';
import type { RoomRecord } from './room-repository.js';

it('selects storage explicitly and rejects ambiguous database configuration', () => {
  expect(roomPersistenceMode({})).toBe('memory');
  expect(roomPersistenceMode({ saveDirectory: 'data' })).toBe(
    'file-single-instance',
  );
  expect(roomPersistenceMode({ sqlitePath: ':memory:' })).toBe('sqlite');
  expect(
    roomPersistenceMode({ databaseUrl: 'postgres://localhost/tractor' }),
  ).toBe('postgres');
  expect(() =>
    createRoomRepository({
      databaseUrl: 'postgres://localhost/tractor',
      sqlitePath: ':memory:',
    }),
  ).toThrow('not both');
});

it('serializes SQLite mutations, rolls back snapshot/events together, and recovers after restart', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'tractor-sqlite-'));
  const path = join(directory, 'rooms.sqlite');
  let now = 100000;
  const first = new SqliteRoomStore<RoomRecord>(path, () => now);
  const second = new SqliteRoomStore<RoomRecord>(path, () => now);
  const restored = new SqliteRoomStore<RoomRecord>(path, () => now);
  try {
    await Promise.all([first.initialize(), second.initialize()]);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    const room = {
      code: 'ABCDEF',
      createdAt: now,
      revision: 1,
      matchRevision: 0,
    };
    expect(
      (
        await Promise.all([first.create(room, {}), second.create(room, {})])
      ).sort(),
    ).toEqual([false, true]);
    const competing = await Promise.all(
      [first, second].map((store) =>
        store.transact(room.code, (current, save) => {
          if (current!.revision !== 1) return false;
          current!.revision++;
          save(current!, { accepted: true });
          return true;
        }),
      ),
    );
    expect(competing.sort()).toEqual([false, true]);
    const snapshot = await first.read(room.code);
    expect(snapshot!.revision).toBe(2);
    await first.transact(room.code, (current) => {
      current!.revision++;
    });
    expect(await second.read(room.code)).toEqual(snapshot);
    await expect(
      first.transact(room.code, (current, save) => {
        current!.revision++;
        save(current!, {});
        throw new Error('rejected');
      }),
    ).rejects.toThrow('rejected');
    expect(await second.read(room.code)).toEqual(snapshot);
    const eventsBefore = first.database
      .prepare('select * from tractor_room_events')
      .all();
    first.database.exec(
      "create trigger reject_event before insert on tractor_room_events begin select raise(abort, 'event rejected'); end;",
    );
    await expect(
      first.transact(room.code, (current, save) => {
        current!.revision++;
        save(current!, {});
      }),
    ).rejects.toThrow('event rejected');
    expect(await second.read(room.code)).toEqual(snapshot);
    expect(
      first.database.prepare('select * from tractor_room_events').all(),
    ).toEqual(eventsBefore);
    first.database.exec('drop trigger reject_event');
    await second.transact(room.code, (current, save) => {
      current!.revision++;
      save(current!, {});
    });
    const committed = await second.read(room.code);
    await Promise.all([first.close(), second.close()]);
    await restored.initialize();
    expect(await restored.read(room.code)).toEqual(committed);
    now += 24 * 60 * 60 * 1000;
    expect(await restored.read(room.code)).toBeUndefined();
    expect(
      await restored.transact(room.code, (current) => current),
    ).toBeUndefined();
    expect(
      await restored.create({ ...room, code: 'NEWNEW', createdAt: now }, {}),
    ).toBe(true);
    expect(
      restored.database
        .prepare('select * from tractor_room_events where code = ?')
        .all(room.code),
    ).toEqual([]);
  } finally {
    await Promise.all([first.close(), second.close(), restored.close()]);
    rmSync(directory, { recursive: true, force: true });
  }
});

it('uses SQLite through the room API with stale-command rejection, retries, and private restart recovery', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'tractor-sqlite-api-'));
  const sqlitePath = join(directory, 'rooms.sqlite');
  let now = 100000;
  let first = buildApp({ sqlitePath, now: () => now });
  const second = buildApp({ sqlitePath, now: () => now });
  try {
    await Promise.all([first.ready(), second.ready()]);
    expect(
      (await first.inject('/api/health')).json().multiplayerPersistence,
    ).toBe('sqlite');
    const created = (
      await first.inject({
        method: 'POST',
        url: '/api/rooms',
        payload: { playerCount: 4, displayName: 'Host' },
      })
    ).json();
    const code = created.room.code;
    const joins = await Promise.all(
      Array.from({ length: 5 }, (_, i) =>
        second.inject({
          method: 'POST',
          url: `/api/rooms/${code}/join`,
          payload: { displayName: `Player ${i}` },
        }),
      ),
    );
    expect(
      joins.filter((response) => response.statusCode === 200),
    ).toHaveLength(3);
    expect(
      joins.filter((response) => response.statusCode === 409),
    ).toHaveLength(2);
    const players = [
      created,
      ...joins
        .filter((response) => response.statusCode === 200)
        .map((response) => response.json()),
    ];
    for (const player of players)
      expect(
        (
          await first.inject({
            method: 'POST',
            url: `/api/rooms/${code}/ready`,
            payload: { token: player.playerToken, ready: true },
          })
        ).statusCode,
      ).toBe(200);
    const view = (
      await second.inject(
        `/api/rooms/${code}/game?token=${created.playerToken}`,
      )
    ).json();
    expect(view.hand).toHaveLength(25);
    expect(view.hands).toBeUndefined();
    expect(view.kitty).toBeUndefined();
    expect(
      (await first.inject(`/api/rooms/${code}/game?token=wrong`)).statusCode,
    ).toBe(404);
    now += 9000;
    const commands = Array.from({ length: 2 }, () => ({
      method: 'POST' as const,
      url: `/api/rooms/${code}/game/commands`,
      payload: {
        action: 'advance',
        requestId: randomUUID(),
        token: created.playerToken,
        revision: 1,
      },
    }));
    const responses = await Promise.all(
      commands.map((command, i) => (i ? second : first).inject(command)),
    );
    expect(responses.map((response) => response.statusCode).sort()).toEqual([
      200, 409,
    ]);
    const acceptedIndex = responses.findIndex(
      (response) => response.statusCode === 200,
    );
    const accepted = responses[acceptedIndex]!.json();
    expect((await second.inject(commands[acceptedIndex]!)).json()).toEqual(
      accepted,
    );
    await first.close();
    first = buildApp({ sqlitePath, now: () => now });
    expect(
      (
        await first.inject(
          `/api/rooms/${code}/game?token=${created.playerToken}`,
        )
      ).json(),
    ).toEqual(accepted);
  } finally {
    await Promise.all([first.close(), second.close()]);
    rmSync(directory, { recursive: true, force: true });
  }
});
