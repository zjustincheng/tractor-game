import { existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import process from 'node:process';

// Source archives and Docker build contexts do not contain Git metadata.
if (existsSync('.git') && process.env.NODE_ENV !== 'production') {
  execFileSync('git', ['config', '--local', 'core.hooksPath', '.githooks'], {
    stdio: 'inherit',
  });
}
