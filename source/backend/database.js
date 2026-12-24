import { constants } from 'node:fs';
import { access, lstat, mkdir, open } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { i18n } from '../interface/i18n/index.js';

const applicationId = 0x58495354;
const text = i18n.database;

async function prepareFile(directory, path) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  if (!(await lstat(directory)).isDirectory()) throw new Error(text.invalidPath);
  try {
    const file = await open(path, 'wx', 0o600);
    await file.close();
    return true;
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
  const file = await lstat(path);
  if (!file.isFile() || file.nlink !== 1) throw new Error(text.invalidPath);
  if (!file.size) throw new Error(text.damaged);
  await access(path, constants.R_OK | constants.W_OK);
  return false;
}

export async function openDatabase(dataDir) {
  const directory = join(dataDir, 'database');
  const path = join(directory, 'xistudio.db');
  let db;
  try {
    const fresh = await prepareFile(directory, path);
    db = new DatabaseSync(path, { enableForeignKeyConstraints: true, timeout: 3000 });
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA temp_store=MEMORY; PRAGMA synchronous=FULL');
    if (fresh) db.exec(`PRAGMA application_id=${applicationId}`);
    if (db.prepare('PRAGMA application_id').get().application_id !== applicationId) {
      throw new Error(text.foreign);
    }
    if (db.prepare('PRAGMA quick_check(1)').get().quick_check !== 'ok') throw new Error(text.damaged);
    return db;
  } catch (error) {
    db?.close();
    const reason = [11, 26].includes(error.errcode) ? text.damaged : error.errstr ?? error.code ?? error.message;
    throw new Error(text.failed(path, reason), { cause: error });
  }
}
