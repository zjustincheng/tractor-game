import { spawnSync } from 'node:child_process';
import process from 'node:process';

for (const file of process.argv.slice(2)) {
  const result = spawnSync('sh', ['-n', file], { stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}
