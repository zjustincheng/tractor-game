import { createHash } from 'node:crypto';
import {
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { buildApp } from './app.js';
import { MatchStore } from './match-store.js';
import { requestSoloCapture, startSoloBackupServer } from './solo-backup.js';

it('captures committed solo state online, restores it, and leaves later commands independent', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'tractor-online-backup-'));
  const socketPath = join(directory, 'backup.sock');
  const app = buildApp({
    saveDirectory: join(directory, 'live'),
    now: () => 100000,
    soloBackup: { socketPath, directory: join(directory, 'captures') },
  });
  try {
    await app.ready();
    const view = (
      await app.inject({
        method: 'POST',
        url: '/api/bot-matches',
        payload: { playerCount: 4 },
      })
    ).json();
    const capture = await requestSoloCapture(socketPath);
    expect(statSync(socketPath).mode & 0o777).toBe(0o600);
    expect(capture.matchCount).toBe(1);
    const manifest = JSON.parse(
      readFileSync(join(capture.directory, 'manifest.json'), 'utf8'),
    );
    expect(manifest.format).toBe('tractor-solo-backup-v1');
    const content = readFileSync(
      join(capture.directory, 'matches', manifest.matches[0].file),
    );
    expect(createHash('sha256').update(content).digest('hex')).toBe(
      manifest.matches[0].sha256,
    );
    expect(
      statSync(join(capture.directory, 'matches', manifest.matches[0].file))
        .mode & 0o777,
    ).toBe(0o600);
    const restored = new MatchStore(join(capture.directory, 'matches'));
    expect(restored.get(view.id)!.revision).toBe(view.revision);
    expect((await app.inject('/api/health')).statusCode).toBe(200);
    await app.inject({
      method: 'POST',
      url: '/api/bot-matches',
      payload: { playerCount: 4 },
    });
    expect(restored.size).toBe(1);
    const next = await requestSoloCapture(socketPath);
    expect(next.matchCount).toBe(2);
    expect(
      readFileSync(
        join(capture.directory, 'matches', manifest.matches[0].file),
      ),
    ).toEqual(content);
    expect((await app.inject('/api/backup')).statusCode).toBe(404);
  } finally {
    await app.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

it('does not overwrite an existing snapshot directory when capture fails', () => {
  const directory = mkdtempSync(join(tmpdir(), 'tractor-backup-failure-'));
  try {
    writeFileSync(join(directory, 'sentinel'), 'preserve');
    expect(() => new MatchStore().captureSnapshot(directory, 100)).toThrow();
    expect(readFileSync(join(directory, 'sentinel'), 'utf8')).toBe('preserve');
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

it('reports capture failure locally and serves subsequent requests', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'tractor-backup-socket-'));
  const socketPath = join(directory, 'backup.sock');
  let fail = true;
  const server = await startSoloBackupServer(
    socketPath,
    join(directory, 'captures'),
    (target) => {
      if (fail) throw new Error('storage failed');
      return new MatchStore().captureSnapshot(target, 100);
    },
  );
  try {
    await expect(requestSoloCapture(socketPath)).rejects.toThrow(
      'capture failed',
    );
    fail = false;
    expect((await requestSoloCapture(socketPath)).matchCount).toBe(0);
  } finally {
    await server.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
