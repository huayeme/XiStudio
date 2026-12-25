export function createCache(maxEntries = 64) {
  const entries = new Map();
  function lookup(scope) {
    return entries.get(JSON.stringify(scope));
  }
  function store(scope, entry) {
    const key = JSON.stringify(scope);
    entries.delete(key);
    entries.set(key, entry);
    for (const [id, candidate] of entries) {
      if (entries.size <= maxEntries) break;
      if (!candidate.pending && candidate !== entry) entries.delete(id);
    }
  }
  function put(scope, value, ttl = 30000) {
    store(scope, { scope, value, expires: Date.now() + ttl });
    return value;
  }
  function invalidate(...prefix) {
    for (const [key, entry] of entries) {
      if (prefix.every((part, i) => entry.scope[i] === part)) entries.delete(key);
    }
  }
  function fresh(scope) {
    return lookup(scope)?.expires > Date.now();
  }
  function read(scope, load, { ttl = 30000, force = false, write = false } = {}) {
    const previous = lookup(scope);
    if (!write && previous?.pending) return previous.pending;
    if (!write && !force && fresh(scope)) return Promise.resolve(previous.value);
    const entry = { scope, value: previous?.value, expires: 0, write };
    entry.pending = Promise.resolve().then(load).then(value => {
      if (lookup(scope) !== entry) throw new DOMException('Aborted', 'AbortError');
      return put(scope, value, ttl);
    }).finally(() => {
      if (lookup(scope) === entry) {
        entry.pending = null;
        entry.write = false;
      }
    });
    store(scope, entry);
    return entry.pending;
  }
  return { put, invalidate, read, fresh, peek: scope => lookup(scope)?.value,
    pending: scope => !!lookup(scope)?.pending, saving: scope => !!lookup(scope)?.write };
}

export const cache = createCache();
