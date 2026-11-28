import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import process from 'node:process';

// Use Git's tracked file list, never a filesystem glob that could read local .env files.
const files = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' })
  .split('\0')
  .filter((file) => file && existsSync(file));
for (let i = 0; i < files.length; i += 100) {
  execFileSync(
    process.execPath,
    ['scripts/check-sensitive-paths.mjs', ...files.slice(i, i + 100)],
    {
      stdio: 'inherit',
    },
  );
  const result = spawnSync(
    process.execPath,
    [
      'node_modules/secretlint/bin/secretlint.js',
      '--no-gitignore',
      '--no-glob',
      ...files.slice(i, i + 100).map((file) => './' + file),
    ],
    { stdio: 'inherit' },
  );
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}
