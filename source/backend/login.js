import { randomUUID } from 'node:crypto';
import { ChatError, loginProvider } from '../adapter/index.js';

// Each answer belongs to one pending prompt. The SDK owns the actual sign-in flow.
export function createLogins() {
  const answers = new Map();
  const active = new Set();
  return {
    answer(id, value) {
      const resolve = answers.get(id);
      if (!resolve || typeof value !== 'string') throw new ChatError('INVALID_INPUT', 'provider');
      answers.delete(id);
      resolve(value);
    },
    async start({ provider, method }, res) {
      if (active.has(provider)) throw new ChatError('BUSY', 'provider');
      active.add(provider);
      const controller = new AbortController();
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(3 * 60_000)]);
      res.once('close', () => controller.abort());
      res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'X-Accel-Buffering': 'no' });
      function emit(event) {
        if (!res.destroyed) res.write(JSON.stringify(event) + '\n');
      }
      const heartbeat = setInterval(() => emit({type: 'waiting'}), 20000);
      try {
        await loginProvider(provider, method, {
          signal,
          show: notice => emit({ type: 'notice', ...notice }),
          async ask(step, cancel) {
            cancel.throwIfAborted();
            const id = randomUUID();
            const { promise, resolve, reject } = Promise.withResolvers();
            const abort = () => reject(cancel.reason);
            cancel.addEventListener('abort', abort, { once: true });
            answers.set(id, resolve);
            try {
              emit({ type: 'prompt', id, ...step });
              return await promise;
            } finally {
              answers.delete(id);
              cancel.removeEventListener('abort', abort);
            }
          },
        });
        emit({ type: 'end' });
        res.end();
      } finally {
        controller.abort();
        clearInterval(heartbeat);
        active.delete(provider);
      }
    },
  };
}
