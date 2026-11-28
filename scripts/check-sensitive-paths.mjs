import { relative } from 'node:path';
import process from 'node:process';
import console from 'node:console';

const blocked = process.argv.slice(2).filter((file) => {
  const path = relative(process.cwd(), file).replaceAll('\\', '/');
  return (
    (/(^|\/)\.env(?:\..+)?$/.test(path) &&
      !path.endsWith('/.env.example') &&
      path !== '.env.example') ||
    /(^|\/)(?:id_rsa|id_ed25519|credentials\.json|service-account[^/]*\.json)$/.test(
      path,
    ) ||
    /\.(?:pem|key|p12|pfx|sqlite3?|db)$/i.test(path) ||
    /(^|\/)(?:data|node_modules|dist|coverage|playwright-report|test-results)\//.test(
      path,
    )
  );
});
if (blocked.length) {
  console.error(
    'Do not commit credentials, private saves, databases, or generated files:',
  );
  for (const file of blocked) console.error(relative(process.cwd(), file));
  process.exitCode = 1;
}
