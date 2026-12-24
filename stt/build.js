import { build } from 'esbuild';
import { readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';

const { outputFiles } = await build({
  entryPoints: ['browser.js'], bundle: true, minify: true, write: false,
  platform: 'browser', format: 'iife', globalName: 'stt', legalComments: 'inline',
});
const page = await readFile('index.html', 'utf8');
const ui = page.split('<script type="module">')[1].split('</script>')[0];
const script = outputFiles[0].text + '\n' + ui;
const hash = createHash('sha256').update(script).digest('base64');
const policy = `default-src 'none'; script-src blob: 'sha256-${hash}'; style-src 'unsafe-inline'; media-src blob:; connect-src https://api.openai.com wss://api.openai.com; base-uri 'none'; form-action 'none'`;
const html = page.split('<script type="module">')[0].replace('<title>', `<meta http-equiv="Content-Security-Policy" content="${policy}"><title>`);
await writeFile(process.argv[2], `${html}<script type="module">${script}</script></html>`, {flag:'wx'});
