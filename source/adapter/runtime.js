import { lstat, mkdir, realpath } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { projectRoot } from '../project.js';
import { i18n } from '../interface/i18n/index.js';

const sdkName = '@earendil-works/pi-coding-agent';
const inherited = new Set([
  'PATH', 'PATHEXT', 'SYSTEMROOT', 'WINDIR', 'COMSPEC', 'SHELL', 'USER', 'USERNAME', 'LOGNAME', 'PWD',
  'LD_LIBRARY_PATH', 'DYLD_LIBRARY_PATH', 'LANG', 'LANGUAGE', 'TZ', 'TERM', 'COLORTERM', 'NO_COLOR',
  'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY', 'NODE_USE_ENV_PROXY',
  'NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE', 'SSL_CERT_DIR', 'PI_OFFLINE', 'PI_SKIP_VERSION_CHECK', 'PI_TELEMETRY',
]);
let runtime;

async function localPath(path, directory = true) {
  if (directory) await mkdir(path, { recursive: true, mode: 0o700 });
  const info = await lstat(path).catch(error => {
    if (error.code !== 'ENOENT' || directory) throw error;
  });
  if (info && (info.isSymbolicLink() || (directory ? !info.isDirectory() : !info.isFile() || info.nlink !== 1))) {
    throw new Error(i18n.agent.invalidPath(path));
  }
  return path;
}

async function initialize(root) {
  const base = await realpath(root);
  if (base !== resolve(projectRoot) && !base.startsWith(projectRoot)) throw new Error(i18n.agent.isolation);
  const packageDir = resolve(projectRoot, 'node_modules', sdkName);
  let entry;
  try {
    entry = await realpath(fileURLToPath(import.meta.resolve(sdkName)));
  } catch {
    throw new Error(i18n.agent.packageMissing);
  }
  if (!entry.startsWith(packageDir + sep)) throw new Error(i18n.agent.packageMissing);
  const agentDir = await localPath(join(base, 'agent'));
  const temp = await localPath(join(base, 'temp'));
  const home = await localPath(join(agentDir, 'home'));
  for (const name of ['sessions', 'extensions', 'skills', 'prompts', 'themes', 'bin']) {
    await localPath(join(agentDir, name));
  }
  for (const name of ['auth.json', 'settings.json', 'models.json', 'models-store.json', 'mcp.json', 'mcp-auth.json']) {
    await localPath(join(agentDir, name), false);
  }
  for (const name of Object.keys(process.env)) {
    if (!inherited.has(name.toUpperCase()) && !name.startsWith('LC_')) delete process.env[name];
  }
  Object.assign(process.env, {
    PI_CODING_AGENT_DIR: agentDir,
    PI_CODING_AGENT_SESSION_DIR: join(agentDir, 'sessions'),
    PI_PACKAGE_DIR: packageDir,
    HOME: home, USERPROFILE: home,
    TMPDIR: temp, TMP: temp, TEMP: temp,
  });
  const sdk = await import(sdkName);
  if (sdk.getAgentDir() !== agentDir || sdk.getPackageDir() !== packageDir) throw new Error(i18n.agent.isolation);
  return { sdk, agentDir };
}

export async function agentRuntime(root) {
  runtime ??= initialize(root ?? projectRoot).catch(error => {
    runtime = undefined;
    throw error;
  });
  const result = await runtime;
  if (root && join(root, 'agent') !== result.agentDir) throw new Error(i18n.agent.isolation);
  return result;
}
