import { createOpenAI } from '@ai-sdk/openai';

export async function startCall({ apiKey, signal, speaker, connected, event, fail }) {
  const pc = new RTCPeerConnection();
  const channel = pc.createDataChannel('oai-events');
  let track, disconnected;
  function close() {
    clearTimeout(disconnected);
    track?.stop();
    channel.close();
    pc.close();
    speaker.pause();
    speaker.srcObject = null;
  }
  signal.addEventListener('abort', close, { once:true });
  const provider = createOpenAI({
    apiKey, baseURL: 'https://api.openai.com/v1',
    fetch: (url, options) => fetch(url, { ...options, signal }),
  });
  const stream = await navigator.mediaDevices.getUserMedia({audio:{echoCancellation:true, noiseSuppression:true}});
  track = stream.getAudioTracks()[0];
  if (signal.aborted) { track.stop(); return; }
  track.onended = () => fail('麦克风已断开');
  pc.addTrack(track, stream);
  pc.ontrack = ({track: incoming}) => {
    if (signal.aborted) return;
    speaker.srcObject = new MediaStream([incoming]);
    speaker.play().catch(() => { if (!signal.aborted) event({type:'play-blocked'}); });
  };
  pc.onconnectionstatechange = () => {
    clearTimeout(disconnected);
    if (signal.aborted) return;
    if (pc.connectionState === 'failed') fail('通话连接失败，请检查网络');
    if (pc.connectionState === 'disconnected') disconnected = setTimeout(() => fail('通话连接已中断'), 8000);
  };
  channel.onopen = () => {
    if (!signal.aborted) connected(muted => { track.enabled = !muted; });
  };
  channel.onclose = () => { if (!signal.aborted) fail('通话连接已关闭'); };
  channel.onerror = () => fail('通话数据通道异常');
  channel.onmessage = ({data}) => {
    if (signal.aborted) return;
    let item;
    try { item = JSON.parse(data); } catch { return; }
    if (item.type === 'error') return fail('通话请求失败：' + (item.error?.code || '未知错误'));
    if (item.type === 'response.done' && item.response?.status === 'failed') {
      return fail('语音回复失败：' + (item.response.status_details?.error?.code || '请检查额度'));
    }
    event(item);
  };
  const offer = await pc.createOffer();
  await pc.setLocalDescription(offer);
  const { token } = await provider.experimental_realtime.getToken({
    model: 'gpt-realtime-2.1', api: 'realtime', expiresAfterSeconds: 60,
    sessionConfig: {
      instructions: '默认使用简体中文自然交流，简短回答。听不清时请对方重复。你是独立语音测试助手，未接入工作区或工具。',
      voice: 'marin', outputModalities: ['audio'],
      inputAudioTranscription: { model: 'gpt-transcribe' },
      turnDetection: { type: 'server-vad', silenceDurationMs: 550, prefixPaddingMs: 300 },
    },
  });
  const response = await fetch('https://api.openai.com/v1/realtime/calls', {
    method:'POST', signal, body: offer.sdp,
    headers: {Authorization:`Bearer ${token}`, 'Content-Type':'application/sdp'},
  });
  if (!response.ok) throw Object.assign(new Error(), {statusCode:response.status});
  await pc.setRemoteDescription({type:'answer', sdp:await response.text()});
}
