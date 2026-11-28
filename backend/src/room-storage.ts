import { join } from 'node:path';
import { MemoryRoomRepository } from './room-repository.js';
import { PostgresRoomStore } from './postgres-room-store.js';
import { SqliteRoomStore } from './sqlite-room-store.js';
import type { RoomRecord, RoomRepository } from './room-repository.js';

export interface RoomStorageOptions {
  databaseUrl?: string;
  sqlitePath?: string;
  saveDirectory?: string;
  now?: () => number;
}

export function roomPersistenceMode(options: RoomStorageOptions) {
  if (options.databaseUrl && options.sqlitePath)
    throw new Error(
      'Configure either DATABASE_URL or ROOM_SQLITE_PATH, not both.',
    );
  return options.databaseUrl
    ? 'postgres'
    : options.sqlitePath
      ? 'sqlite'
      : options.saveDirectory
        ? 'file-single-instance'
        : 'memory';
}

export function createRoomRepository<T extends RoomRecord>(
  options: RoomStorageOptions,
): RoomRepository<T> {
  roomPersistenceMode(options);
  const now = options.now ?? Date.now;
  if (options.databaseUrl)
    return new PostgresRoomStore<T>(options.databaseUrl, now);
  if (options.sqlitePath)
    return new SqliteRoomStore<T>(options.sqlitePath, now);
  return new MemoryRoomRepository<T>(
    now,
    options.saveDirectory ? join(options.saveDirectory, 'rooms') : undefined,
  );
}
