const errors = {
  BUSY: '这个对话正在运行，请稍后再发送。',
  NOT_FOUND: '当前工作区中找不到这个对话。',
  INVALID_INPUT: '请输入有效的文字消息（请求不超过 1 MB）。',
  SEND_FAILED: '回复失败，请检查服务端的模型配置与授权。',
  ENGINE_FAILED: '无法访问会话，请检查服务端配置。',
  FORBIDDEN: '当前站点不允许访问此服务。',
};

export function errorText(error) {
  return errors[error.message] || '连接异常，请重新打开对话核对进度。';
}

async function request(path, data, signal) {
  const response = await fetch('../api/' + path, data && {
    method: 'POST', signal, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
  });
  if (!response.ok) throw new Error((await response.json()).code);
  return response;
}

export const catalog = async () => (await request('models')).json();
export const logout = async provider => (await request('provider-logout', { provider })).json();
export const answer = async (id, value, signal) => (await request('provider-answer', { id, value }, signal)).json();
export async function login(provider, method, signal, onEvent) {
  return readStream(await request('provider-login', { provider, method }, signal), onEvent);
}
export const saveDefault = async selection => (await request('default-model', selection)).json();
export const list = async () => (await request('chats')).json();
export const historyOf = async id => (await request('chat?id=' + encodeURIComponent(id))).json();
export const stop = async id => (await request('stop', { id })).json();

export async function send(id, text, model, onId, onDelta) {
  const response = await request('send', { id, text, model });
  return readStream(response, event => {
    if (event.type === 'chat') onId(event.id);
    if (event.type === 'delta') onDelta(event.text);
  });
}

async function readStream(response, onEvent) {
  let buffer = '';
  for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
    const lines = (buffer + chunk).split('\n');
    buffer = lines.pop();
    for (const line of lines) {
      const event = JSON.parse(line);
      if (event.type === 'error') throw new Error(event.code);
      if (event.type === 'end') return event;
      onEvent(event);
    }
  }
  throw new Error('DISCONNECTED');
}

export function toTurns(messages) {
  const turns = [];
  for (const { role, text } of messages) {
    if (role === 'user') turns.push({ question: text, answer: '' });
    else {
      if (!turns.length) turns.push({ answer: '' });
      const turn = turns.at(-1);
      turn.answer += (turn.answer ? '\n\n' : '') + text;
    }
  }
  return turns;
}
