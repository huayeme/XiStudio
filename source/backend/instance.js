import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { i18n } from '../interface/i18n/index.js';

export async function acquireInstance(root) {
  const directory = join(root, 'temp');
  const path = join(directory, 'instance.lock');
  let lock;
  try {
    await mkdir(directory, { recursive: true, mode: 0o700 });
    lock = new DatabaseSync(path, { timeout: 0 });
    lock.exec('BEGIN EXCLUSIVE');
    return () => lock.close();
  } catch (error) {
    lock?.close();
    if (error.errcode === 5) throw new Error(i18n.server.alreadyRunning(root));
    throw new Error(i18n.server.lockFailed(path, error.code));
  }
}
