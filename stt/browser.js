import { createOpenAI } from '@ai-sdk/openai';
import { transcribe } from 'ai';

export async function recognize(blob, apiKey) {
  const provider = createOpenAI({ apiKey, baseURL: 'https://api.openai.com/v1' });
  try {
    const { text } = await transcribe({
      model: provider.transcription('gpt-transcribe'),
      audio: new Uint8Array(await blob.arrayBuffer()),
      maxRetries: 0,
      abortSignal: AbortSignal.timeout(90000),
    });
    return { text };
  } catch (e) {
    const errors = { 400: '音频格式或参数不受支持', 401: 'API Key 无效', 403: '无访问权限', 404: '模型不可用', 429: '请检查 API 额度或请求频率' };
    return { error: errors[e.statusCode] || '转写失败，请检查网络和音频' };
  }
}
