import { spawnSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import process from 'node:process';
import { requestSoloCapture } from './solo-backup.js';

const capture = await requestSoloCapture(
  process.env.SOLO_BACKUP_SOCKET ?? '/tmp/tractor-backup.sock',
);
const root = resolve(
  process.env.SOLO_BACKUP_DIR ?? '/app/data/backup-captures',
);
if (dirname(resolve(capture.directory)) !== root)
  throw new Error('Capture directory is outside the configured backup root');
try {
  const result = spawnSync('tar', ['-czf', '-', '-C', capture.directory, '.'], {
    stdio: ['ignore', process.stdout, process.stderr],
  });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
} finally {
  rmSync(capture.directory, { recursive: true, force: true });
}
