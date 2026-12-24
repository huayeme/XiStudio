export interface ChatSummary {
  id: string;
  title: string;
  updatedAt: number;
}

export interface ChatMessage {
  role: 'user' | 'assistant';
  text: string;
  timestamp: number;
}

export interface Chat {
  readonly id: string;
  readonly busy: boolean;
  history(): ChatMessage[];
  send(text: string, onDelta?: (text: string) => void): Promise<'done' | 'stopped' | 'truncated'>;
  stop(): Promise<void>;
  close(): Promise<void>;
}

export type ChatErrorCode = 'INVALID_WORKSPACE' | 'INVALID_INPUT' | 'NOT_FOUND'
  | 'CLOSED' | 'BUSY' | 'SEND_FAILED' | 'ENGINE_FAILED';

export type ChatOperation = 'create' | 'open' | 'list' | 'history' | 'send' | 'stop' | 'close';
export class ChatError extends Error {
  constructor(code: ChatErrorCode, operation: ChatOperation);
  readonly code: ChatErrorCode;
  readonly operation: ChatOperation;
}

export function createChat(workspace: string): Promise<Chat>;
export function openChat(workspace: string, id: string): Promise<Chat>;
export function listChats(workspace: string): Promise<ChatSummary[]>;
