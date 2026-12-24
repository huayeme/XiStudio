import { fixture } from './i18n/index.js';
import { createServer } from 'node:http';
import { mkdir, writeFile } from 'node:fs/promises';
import { project } from './project.js';
import { agentRuntime } from '../source/adapter/runtime.js';
import { join } from 'node:path';

export async function setupModel(t) {
  const { root } = await project(t);
  const dir = join(root, 'agent'), cwd = join(root, 'work');
  await mkdir(cwd);
  process.env.PI_OFFLINE = '1';
  const { sdk: { getAgentDir } } = await agentRuntime(root);
  if (getAgentDir() !== dir) throw new Error(fixture.isolation);
  const requests = [];
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const request = JSON.parse(body);
    requests.push(request);
    const prompt = JSON.stringify(request.messages.at(-1));
    const unauthorized = prompt.includes('simulate-unauthorized');
    if (unauthorized || prompt.includes('simulate-failure')) {
      res.writeHead(unauthorized ? 401 : 400, {'Content-Type':'application/json'});
      return res.end(JSON.stringify({error:{message:fixture.privateDetail}}));
    }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const emit = (delta, finish_reason = null) => res.write(`data: ${JSON.stringify({id:'test',object:'chat.completion.chunk',model:'local',choices:[{index:0,delta,finish_reason}]})}\n\n`);
    if (request.messages.at(-1).role === 'user' && prompt.includes('simulate-tool')) {
      const path = prompt.includes('missing') ? 'absent.txt' : 'sample.txt';
      emit({ role: 'assistant', reasoning_content: fixture.thought });
      emit({ tool_calls: [{ index: 0, id: 'call_test', type: 'function', function: { name: 'read', arguments: JSON.stringify({ path }) } }] });
      emit({}, 'tool_calls');
      return res.end('data: [DONE]\n\n');
    }
    if (request.messages.at(-1).role === 'tool') {
      emit({ role: 'assistant', content: fixture.formatted });
      emit({}, 'stop');
      return res.end('data: [DONE]\n\n');
    }
    emit({role:'assistant',content:fixture.reply[0]});
    if (prompt.includes('wait-for-stop')) return;
    emit({content:fixture.reply.slice(1)}); emit({}, prompt.includes('simulate-length') ? 'length' : 'stop'); res.end('data: [DONE]\n\n');
  });
  t.after(() => {
    server.close(); server.closeAllConnections();
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}/v1`;
  await writeFile(join(dir,'models.json'), JSON.stringify({providers:{fixture:{baseUrl,api:'openai-completions',apiKey:'test',models:[{id:'local'},{id:'alt/model',reasoning:true,input:['text','image']}]}}}));
  await writeFile(join(dir,'settings.json'), JSON.stringify({defaultProvider:'fixture',defaultModel:'local',retry:{enabled:false}}));
  return { root, cwd, requests };
}
