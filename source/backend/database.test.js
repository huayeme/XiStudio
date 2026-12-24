import test from 'node:test';
import assert from 'node:assert/strict';
import { link, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fixture } from '../../tests/i18n/index.js';
import { project } from '../../tests/project.js';
import { i18n } from '../interface/i18n/index.js';
import { openDatabase } from './database.js';

const text = i18n.database;

test(fixture.database, async t => {
  const { root } = await project(t);
  const dataDir = join(root, 'storage');
  const directory = join(dataDir, 'database');
  const path = join(directory, 'xistudio.db');
  const db = await openDatabase(dataDir);
  try {
    assert.equal(db.location(), path);
    if (process.platform !== 'win32') assert.equal((await stat(path)).mode & 0o077, 0);
    db.exec(`CREATE TABLE parent(id INTEGER PRIMARY KEY);
      CREATE TABLE child(parent_id INTEGER REFERENCES parent(id));
      INSERT INTO parent VALUES(1);
      INSERT INTO child VALUES(1)`);
  } finally { db.close(); }
  const reopened = await openDatabase(dataDir);
  try {
    assert.equal(reopened.prepare('SELECT parent_id FROM child').get().parent_id, 1);
    assert.throws(() => reopened.exec('INSERT INTO child VALUES(2)'), { errcode: 787 });
    assert.equal(reopened.prepare('PRAGMA trusted_schema').get().trusted_schema, 0);
  } finally { reopened.close(); }
  assert.deepEqual(await readdir(directory), ['xistudio.db']);
});

test(fixture.databaseIntegrity, async t => {
  const { root } = await project(t);
  const directory = join(root, 'database');
  await mkdir(directory);
  const path = join(directory, 'xistudio.db');
  for (const bytes of [Buffer.alloc(0), Buffer.alloc(4096, 255)]) {
    await writeFile(path, bytes);
    await assert.rejects(openDatabase(root), { message: text.failed(path, text.damaged) });
    assert.deepEqual(await readFile(path), bytes);
  }
  await rm(path);
  const other = new DatabaseSync(path);
  other.exec('CREATE TABLE other(id INTEGER)');
  other.close();
  const before = await readFile(path);
  await assert.rejects(openDatabase(root), { message: text.failed(path, text.foreign) });
  assert.deepEqual(await readFile(path), before);
});

test(fixture.databasePath, async t => {
  const { root } = await project(t);
  const directory = join(root, 'database');
  const path = join(directory, 'xistudio.db');
  await writeFile(directory, '');
  await assert.rejects(openDatabase(root), /EEXIST|ENOTDIR/);
  await rm(directory);
  await mkdir(directory);
  const outside = join(root, 'outside');
  await writeFile(outside, '');
  await link(outside, path);
  await assert.rejects(openDatabase(root), { message: text.failed(path, text.invalidPath) });
  assert.equal((await stat(outside)).size, 0);
});
