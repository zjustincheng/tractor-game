import { randomUUID } from 'node:crypto';
import { chmodSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import { createConnection, createServer } from 'node:net';
import { join } from 'node:path';

export interface SoloCapture {
  directory: string;
  matchCount: number;
}

export async function startSoloBackupServer(
  socketPath: string,
  directory: string,
  capture: (target: string) => SoloCapture,
) {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const server = createServer((socket) => {
    socket.on('error', () => {});
    socket.setTimeout(120000, () => socket.destroy());
    let input = '';
    let handled = false;
    socket.on('data', (chunk) => {
      if (handled) return;
      input += chunk.toString();
      if (input.length > 32) {
        socket.destroy();
        return;
      }
      if (!input.includes('\n')) return;
      handled = true;
      if (input !== 'capture\n') {
        socket.end('{"error":"Invalid operation"}\n');
        return;
      }
      try {
        // Interrupted clients can leave a capture behind. Never follow symlinks
        // or remove non-capture files from this private directory.
        for (const entry of readdirSync(directory, { withFileTypes: true })) {
          if (!entry.isDirectory() || !/^[0-9a-f-]{36}$/.test(entry.name))
            continue;
          const path = join(directory, entry.name);
          if (statSync(path).mtimeMs < Date.now() - 6 * 60 * 60 * 1000)
            rmSync(path, { recursive: true, force: true });
        }
        const result = capture(join(directory, randomUUID()));
        socket.end(JSON.stringify(result) + '\n');
      } catch {
        socket.end('{"error":"Solo backup capture failed"}\n');
      }
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(socketPath, () => {
      try {
        chmodSync(socketPath, 0o600);
        resolve();
      } catch (error) {
        server.close();
        reject(error);
      }
    });
  });
  return {
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => {
          if (error) {
            reject(error);
            return;
          }
          rmSync(socketPath, { force: true });
          resolve();
        });
      }),
  };
}

export function requestSoloCapture(socketPath: string): Promise<SoloCapture> {
  return new Promise((resolve, reject) => {
    const socket = createConnection(socketPath);
    let content = '';
    socket.setTimeout(120000, () =>
      socket.destroy(new Error('Backup capture timed out')),
    );
    socket.on('connect', () => socket.write('capture\n'));
    socket.on('error', reject);
    socket.on('data', (chunk) => {
      content += chunk.toString();
      if (content.length > 8192)
        socket.destroy(new Error('Invalid backup response'));
    });
    socket.on('end', () => {
      try {
        const value = JSON.parse(content) as SoloCapture & { error?: string };
        if (value.error) throw new Error(value.error);
        if (
          typeof value.directory !== 'string' ||
          !Number.isSafeInteger(value.matchCount)
        )
          throw new Error('Invalid backup response');
        resolve({ directory: value.directory, matchCount: value.matchCount });
      } catch (error) {
        reject(error);
      }
    });
  });
}
