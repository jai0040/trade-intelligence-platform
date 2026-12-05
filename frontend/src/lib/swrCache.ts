type CacheEntry<T> = {
  value: T;
  fetchedAt: number;
};

const _cache = new Map<string, CacheEntry<unknown>>();
const _inflight = new Map<string, Promise<unknown>>();

export function getSwrCached<T>(key: string, maxAgeMs = 300_000): T | null {
  const hit = _cache.get(key);
  if (!hit) return null;
  if (Date.now() - hit.fetchedAt > maxAgeMs) return null;
  return hit.value as T;
}

export function isSwrFresh(key: string, staleMs: number): boolean {
  const hit = _cache.get(key);
  if (!hit) return false;
  return Date.now() - hit.fetchedAt < staleMs;
}

export function setSwrCached<T>(key: string, value: T): void {
  _cache.set(key, { value, fetchedAt: Date.now() });
}

export function invalidateSwrPrefix(prefix: string): void {
  for (const k of Array.from(_cache.keys())) {
    if (k.startsWith(prefix)) {
      _cache.delete(k);
    }
  }
}

export async function fetchSwrDeduped<T>(
  key: string,
  fetcher: () => Promise<T>,
  staleMs = 0
): Promise<T> {
  if (staleMs > 0) {
    const hit = _cache.get(key);
    if (hit && Date.now() - hit.fetchedAt < staleMs) {
      return hit.value as T;
    }
  }

  const existing = _inflight.get(key);
  if (existing) {
    return (await existing) as T;
  }

  const promise = fetcher()
    .then((res) => {
      setSwrCached(key, res);
      return res;
    })
    .finally(() => {
      _inflight.delete(key);
    });
  _inflight.set(key, promise);
  return promise;
}
