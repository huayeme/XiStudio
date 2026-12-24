export interface ChatSummary {
  id: string;
  title: string;
  updatedAt: number;
}

export interface Attachment { token: string; name: string; type: string; size: number }
export type ThinkingLevel = 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';
export type Thinking = ThinkingLevel | 'auto';
export function validThinking(level: unknown): level is Thinking;
type Tool = { id: string; name: string; args: Record<string, unknown>; status: 'running' | 'done' | 'failed' | 'stopped' };
export type Activity = { type: 'thinking'; text: string } | ({ type: 'tool'; text: string } & Tool)
  | ({ type: 'result'; text: string } & Pick<Tool, 'id' | 'status'>);
export type ChatMessage = {
  attachments?: Attachment[];
  text: string;
  timestamp: number;
} & ({ role: 'user' | 'assistant' | 'thinking' } | ({ role: 'tool' } & Tool));

export interface ChatInstructions { system?: string; project?: string; session?: string }

export interface Chat {
  readonly id: string;
  readonly busy: boolean;
  readonly thinking: Thinking;
  readonly model: ModelRef | null;
  history(): ChatMessage[];
  send(text: string, onDelta?: (text: string) => void, model?: ModelRef | null, instructions?: ChatInstructions, files?: (Attachment & { path: string })[], level?: Thinking, onActivity?: (event: Activity) => void): Promise<'done' | 'stopped' | 'truncated'>;
  stop(): Promise<void>;
  close(): Promise<void>;
}

export type ChatErrorCode = 'INVALID_WORKSPACE' | 'INVALID_INPUT' | 'NOT_FOUND'
  | 'NO_MODEL' | 'MODEL_UNAVAILABLE' | 'PROVIDER_AUTH'
  | 'CLOSED' | 'BUSY' | 'SEND_FAILED' | 'ENGINE_FAILED';

export type ChatOperation = 'create' | 'open' | 'list' | 'history' | 'send' | 'stop' | 'close' | 'model' | 'catalog' | 'provider' | 'defaultModel';
export class ChatError extends Error {
  constructor(code: ChatErrorCode, operation: ChatOperation);
  readonly code: ChatErrorCode;
  readonly operation: ChatOperation;
}

export function createChat(workspace: string, reservedId?: string): Promise<Chat>;
export function openChat(workspace: string, id: string): Promise<Chat>;
export function listChats(workspace: string): Promise<ChatSummary[]>;

export interface ModelRef { provider: string; id: string }
export interface Catalog {
  readOnly: boolean;
  defaultModel: ModelRef | null;
  providers: Array<{
    id: string; name: string; supports: ('oauth' | 'apikey')[];
    connected: boolean; authMode?: 'oauth' | 'apikey'; removable: boolean;
    models: Array<{
      id: string; name: string; contextWindow: number; maxTokens: number;
      thinking: boolean; levels: ThinkingLevel[]; image: boolean; enabled: boolean;
    }>;
  }>;
}
export function checkModel(model?: ModelRef | null): Promise<void>;
export function getCatalog(workspace: string): Promise<Catalog>;
export function getBuiltinCatalog(): Promise<Catalog>;
export function setProviderKey(provider: string, key: string | null): Promise<void>;
export function setDefaultModel(workspace: string, model: ModelRef): Promise<void>;

export interface LoginPrompt {
  label: string; hint?: string; secret: boolean;
  choices?: { id: string; label: string; description?: string }[];
}
export interface LoginInteraction {
  signal?: AbortSignal;
  ask(step: LoginPrompt, signal: AbortSignal): Promise<string>;
  show(notice: {text?: string; url?: string; code?: string}): void;
}
export function loginProvider(provider: string, method: 'oauth' | 'apikey', interaction: LoginInteraction): Promise<void>;
export function logoutProvider(provider: string): Promise<void>;
