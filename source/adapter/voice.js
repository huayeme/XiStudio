import { minimaxSpeech, aliyunSpeech, azureSpeech } from './cloud-speech.js';
import { generateSpeech, streamTranscription, transcribe } from 'ai';
import { createOpenAI } from '@ai-sdk/openai';
import { createGoogle } from '@ai-sdk/google';
import { createDeepgram } from '@ai-sdk/deepgram';
import { createElevenLabs } from '@ai-sdk/elevenlabs';
import { createAssemblyAI } from '@ai-sdk/assemblyai';
import { createGroq } from '@ai-sdk/groq';
import { WebSocket } from 'ws';

const factories = { openai: createOpenAI, google: createGoogle, deepgram: createDeepgram,
  elevenlabs: createElevenLabs, assemblyai: createAssemblyAI, groq: createGroq };

export const providers = {
  openai: {
    file: { 'gpt-transcribe': 0.0045 }, live: { 'gpt-live-transcribe': 0.017 },
  },
  google: {
    file: { 'gemini-3.5-transcribe': 0.005 }, live: { 'gemini-3.5-transcribe-live': 0.009 },
  },
  deepgram: {
    file: { 'nova-3': null }, live: { 'nova-3': 0.0048 },
  },
  elevenlabs: {
    file: { scribe_v2: null }, live: { scribe_v2_realtime: null },
  },
  assemblyai: {
    file: { 'assemblyai-stt-3-7': 0.21, 'universal-2': 0.15 }, live: { 'assemblyai-stt-3-7-realtime': 0.30 },
  },
  groq: {
    file: { 'whisper-large-v3-turbo': 0.04, 'whisper-large-v3': 0.111 },
  },
};

function wav(samples, rate) {
  const header = Buffer.alloc(44);
  header.write('RIFF');
  header.writeUInt32LE(samples.length + 36, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(samples.length, 40);
  return Buffer.concat([header, samples]);
}

export async function recognize({ provider, mode, model, key, rate }, audio, abortSignal, update, transport = {}) {
  const sdk = factories[provider]({ apiKey: key, webSocket: WebSocket, ...transport });
  const live = mode === 'live';
  const options = {
    openai: live ? { streaming: { delay: 'low' } } : undefined,
    deepgram: { language: 'zh-CN', smartFormat: true },
    assemblyai: live ? undefined : { languageDetection: true },
  }[provider];
  const config = { model: sdk.transcription(model), abortSignal,
    providerOptions: options ? { [provider]: options } : undefined };
  if (!live) {
    const result = await transcribe({ ...config, audio: wav(audio, rate), maxRetries: 0 });
    return result.text;
  }
  const result = streamTranscription({ ...config, audio, inputAudioFormat: { type: 'audio/pcm', rate } });
  let confirmed = '', delta = '';
  for await (const part of result.fullStream) {
    if (part.type === 'error') throw part.error;
    if (part.type === 'transcript-final') {
      confirmed += part.text;
      delta = '';
      update(confirmed);
    } else if (part.type === 'transcript-delta') {
      delta += part.delta;
      update(confirmed + delta);
    } else if (part.type === 'transcript-partial') update(confirmed + part.text);
  }
  return await result.text;
}

export const callModels = ['gpt-realtime-2.1', 'gpt-realtime-2.1-mini', 'gpt-realtime-2', 'gpt-realtime-1.5', 'gpt-realtime', 'gpt-realtime-mini'];
export const callVoices = ['marin', 'cedar', 'alloy', 'ash', 'ballad', 'coral', 'echo', 'sage', 'shimmer', 'verse'];

export async function callToken(apiKey, { model, voice, instructions, sample }, transport = fetch) {
  const provider = createOpenAI({ apiKey, baseURL: 'https://api.openai.com/v1',
    fetch: (url, options) => transport(url, { ...options, signal: AbortSignal.timeout(15000) }) });
  const { token } = await provider.experimental_realtime.getToken({
    model, api: 'realtime', expiresAfterSeconds: 60,
    sessionConfig: {
      instructions, voice, outputModalities: ['audio'],
      ...(sample ? { turnDetection: { type: 'disabled' } } : {
        inputAudioTranscription: { model: 'gpt-transcribe' },
        turnDetection: { type: 'server-vad', silenceDurationMs: 550, prefixPaddingMs: 300 },
      }),
    },
  });
  return token;
}

export const speechModels = {
  openai: ['gpt-4o-mini-tts'],
  minimax: ['speech-2.8-turbo', 'speech-2.8-hd', 'speech-2.6-turbo', 'speech-2.6-hd', 'speech-02-turbo', 'speech-02-hd'],
  aliyun: ['cosyvoice-v3-flash', 'cosyvoice-v3-plus'],
  google: ['gemini-3.8-flash-lite-tts', 'gemini-3.8-flash-tts'],
  azure: ['Neural'],
  elevenlabs: ['eleven_flash_v2_5', 'eleven_multilingual_v2', 'eleven_v3'],
};
export const speechVoices = [...callVoices, 'fable', 'nova', 'onyx'];

export async function synthesize({ provider, model, voice, region, workspace }, apiKey, text, abortSignal) {
  if (provider === 'minimax') return minimaxSpeech(model, voice, apiKey, text, abortSignal);
  if (provider === 'aliyun') return aliyunSpeech({ model, voice, workspace }, apiKey, text, abortSignal);
  if (provider === 'azure') return azureSpeech(region, voice, apiKey, text, abortSignal);
  const sdk = factories[provider]({ apiKey });
  const { audio } = await generateSpeech({ model: sdk.speech(model), text, voice, abortSignal, maxRetries: 0 });
  return audio.uint8Array;
}
