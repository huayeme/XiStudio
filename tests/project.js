import { agentRuntime } from '../source/adapter/runtime.js';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export async function project(t) {
  const temp = fileURLToPath(new URL('../temp/', import.meta.url));
  await mkdir(temp, { recursive: true });
  const root = await mkdtemp(join(temp, 'site-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return { root, file: join(root, 'config.json') };
}

export async function isolateAgent(t) {
  const { root } = await project(t);
  await agentRuntime(root);
}
