// 서버 페이지들이 함께 쓰는 시간 제한·인스턴스 메모리 캐시. 다른 함수 파일을 import 하지 않는다.

export const withTimeout = (promise, timeoutMs, label) => {
  let timer;
  const timeout = new Promise((_resolve, reject) => {
    timer = setTimeout(
        () => reject(new Error(`${label} timed out`)),
        timeoutMs,
    );
  });

  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
};

// TTL 캐시 — 동시 요청은 한 번만 읽는다. 실패는 캐시하지 않고, 이전 값은 getStale 로 꺼낸다.
export const createCachedLoader = ({load, ttlMs, now = () => Date.now()}) => {
  let cache = {hasValue: false, value: null, fetchedAt: 0};
  let pending = null;

  const get = () => {
    if (cache.hasValue && now() - cache.fetchedAt < ttlMs) {
      return Promise.resolve(cache.value);
    }

    if (pending) {
      return pending;
    }

    pending = load().then(
        (value) => {
          cache = {hasValue: true, value, fetchedAt: now()};
          pending = null;

          return value;
        },
        (error) => {
          pending = null;

          throw error;
        },
    );

    return pending;
  };

  const getStale = () => (cache.hasValue ? cache.value : null);

  return {get, getStale};
};

export const createTtlCache = (options) => createCachedLoader(options).get;

// 실패하거나 waitMs 안에 못 읽으면 이전 값(없으면 null)을 준다. 던지지 않는다.
// 실패 뒤 retryDelayMs 동안은 다시 읽지 않는다 — 파일이 없을 때 요청마다 기다리지 않게.
export const createStaleLoader = ({
  load, ttlMs, retryDelayMs, onError = () => {}, now = () => Date.now(),
}) => {
  let failedAt = null;
  const loader = createCachedLoader({
    ttlMs,
    now,
    load: async () => {
      try {
        const value = await load();

        failedAt = null;

        return value;
      } catch (error) {
        failedAt = now();
        onError(error);

        throw error;
      }
    },
  });

  return async (waitMs) => {
    if (failedAt !== null && now() - failedAt < retryDelayMs) {
      return loader.getStale();
    }

    try {
      return await withTimeout(loader.get(), waitMs, "cached value wait");
    } catch (error) {
      return loader.getStale();
    }
  };
};

// 최근에 쓴 maxSize 개만 ttlMs 동안 들고 있는 캐시. 없거나 오래됐으면 undefined.
export const createLruCache = ({maxSize, ttlMs, now = () => Date.now()}) => {
  const entries = new Map();

  const get = (key) => {
    const entry = entries.get(key);

    if (!entry) {
      return undefined;
    }

    entries.delete(key);

    if (now() - entry.savedAt >= ttlMs) {
      return undefined;
    }

    entries.set(key, entry);

    return entry.value;
  };

  const set = (key, value) => {
    entries.delete(key);
    entries.set(key, {value, savedAt: now()});

    if (entries.size > maxSize) {
      entries.delete(entries.keys().next().value);
    }
  };

  const remove = (key) => entries.delete(key);

  return {get, set, remove};
};
