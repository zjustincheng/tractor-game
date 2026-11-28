import { chmodSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { ROOM_LIFETIME_MS } from './room-repository.js';
import type {
  RoomRecord,
  RoomRepository,
  SaveRoom,
} from './room-repository.js';

/** SQLite implements the same transactional room boundary as PostgreSQL. */
export class SqliteRoomStore<
  T extends RoomRecord,
> implements RoomRepository<T> {
  private db: DatabaseSync | undefined;
  constructor(
    private readonly path: string,
    private readonly now: () => number = Date.now,
  ) {}
  get database() {
    if (!this.db)
      throw new Error('SQLite room storage has not been initialized.');
    return this.db;
  }
  async initialize() {
    const { DatabaseSync } = await import('node:sqlite');
    if (this.path !== ':memory:')
      mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(this.path, { timeout: 5000 });
    try {
      if (this.path !== ':memory:') chmodSync(this.path, 0o600);
      this.database.exec(
        'pragma journal_mode = WAL; pragma foreign_keys = ON;',
      );
      this.transaction(() => {
        this.database.exec(`
          create table if not exists tractor_rooms (
            code text primary key,
            payload text not null check (json_valid(payload)),
            revision integer not null,
            match_revision integer not null,
            created_at integer not null
          );
          create table if not exists tractor_room_events (
            code text not null references tractor_rooms(code) on delete cascade,
            revision integer not null,
            payload text not null check (json_valid(payload)),
            primary key (code, revision)
          );
        `);
      });
    } catch (error) {
      await this.close();
      throw error;
    }
  }
  async close() {
    this.db?.close();
    this.db = undefined;
  }
  private transaction<R>(action: () => R): R {
    this.database.exec('begin immediate');
    try {
      const result = action();
      this.database.exec('commit');
      return result;
    } catch (error) {
      this.database.exec('rollback');
      throw error;
    }
  }
  async read(code: string): Promise<T | undefined> {
    const row = this.database
      .prepare(
        'select payload from tractor_rooms where code = ? and created_at > ?',
      )
      .get(code, this.now() - ROOM_LIFETIME_MS);
    return row ? (JSON.parse(row.payload as string) as T) : undefined;
  }
  async create(room: T, event: unknown) {
    return this.transaction(() => {
      this.database
        .prepare('delete from tractor_rooms where created_at <= ?')
        .run(this.now() - ROOM_LIFETIME_MS);
      const inserted = this.database
        .prepare(
          'insert into tractor_rooms(code, payload, revision, match_revision, created_at) values (?, ?, 1, ?, ?) on conflict (code) do nothing',
        )
        .run(
          room.code,
          JSON.stringify(room),
          room.matchRevision,
          room.createdAt,
        );
      if (inserted.changes)
        this.database
          .prepare(
            'insert into tractor_room_events(code, revision, payload) values (?, 1, ?)',
          )
          .run(room.code, JSON.stringify(event));
      return inserted.changes === 1;
    });
  }
  async transact<R>(
    code: string,
    action: (room: T | undefined, save: SaveRoom<T>) => R,
  ) {
    return this.transaction(() => {
      const row = this.database
        .prepare(
          'select payload from tractor_rooms where code = ? and created_at > ?',
        )
        .get(code, this.now() - ROOM_LIFETIME_MS);
      let pending: { room: T; event: unknown } | undefined;
      const result = action(
        row ? (JSON.parse(row.payload as string) as T) : undefined,
        (room, event) => {
          pending = { room, event };
        },
      );
      if (pending) {
        const updated = this.database
          .prepare(
            'update tractor_rooms set payload = ?, revision = revision + 1, match_revision = ? where code = ? returning revision',
          )
          .get(JSON.stringify(pending.room), pending.room.matchRevision, code);
        const revision = updated?.revision;
        if (typeof revision !== 'number')
          throw new Error('Room disappeared during transaction');
        this.database
          .prepare(
            'insert into tractor_room_events(code, revision, payload) values (?, ?, ?)',
          )
          .run(code, revision, JSON.stringify(pending.event));
      }
      return result;
    });
  }
}
