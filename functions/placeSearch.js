import {createHash} from "node:crypto";
import admin from "firebase-admin";
import {HttpsError, onCall} from "firebase-functions/v2/https";
import {logger} from "firebase-functions";
import {getCallerHash, sleepUntilAborted} from "./contentTranslation.js";
import {
  ATTRIBUTION,
  MAX_PLACES,
  MIN_REQUEST_INTERVAL_MS,
  PROVIDER_VERSION,
  requestPlaces,
} from "./placeSearchProvider.js";

// 여행지 검색(앱 레포 specs/Localization.md L10N-15, DataModel.md DM-41).
// 제공자(placeSearchProvider.js)의 "앱 전체 초당 1회"를 지키려고 인스턴스를 하나로 묶고, 그 안에서
// 한 줄로 세워 간격을 둔다. maxInstances 를 올리면 한도를 넘게 되므로 함께 고쳐야 한다.
//
// place-search-cache 는 이 함수만 읽고 쓴다. 보안 규칙이 컬렉션을 잠근 뒤에 배포해야 한다 —
// 열려 있으면 누구나 가짜 장소를 심을 수 있다.
//
// 로그에는 검색어·결과·IP·제공자 오류 본문을 남기지 않는다(개수·시간·상태 코드만).

const REGION = "asia-northeast3";
const MAX_INSTANCES = 1;
// 줄에서 기다리는 요청이 자리를 채워 캐시 적중까지 막지 않게 넉넉히 둔다. 1보다 크면 CPU 가 1 이상이어야
// 한다(firebase-functions v2).
const CONCURRENCY = 200;
const CPU = 1;
const TIMEOUT_SECONDS = 30;

const MAX_QUERY_LENGTH = 100;

// 부르는 중인 것을 빼고 기다리는 요청 수. 넘으면 바로 거절한다.
export const MAX_QUEUE_LENGTH = 3;

// 앱은 20초에 포기한다(PlaceSearchService). 아래 넷을 모두 써도 16초 안에 답한다.
// 캐시 둘은 Firestore 가 멈춰도 검색이 답하게 하는 상한이다.
export const CACHE_READ_TIMEOUT_MS = 1500;
export const MAX_QUEUE_WAIT_MS = 6000;
export const PROVIDER_TIMEOUT_MS = 7000;
export const CACHE_WRITE_TIMEOUT_MS = 1000;

export const CALLER_LIMIT = 10;
// 한 사람이 동시에 끝나지 않은 검색(기다림·부르는 중·합쳐짐)을 둘 수 있는 수. 줄을 혼자 채우지 못한다.
export const CALLER_ACTIVE_LIMIT = 2;
const CALLER_WINDOW_MS = 60 * 1000;

// 제공자가 Retry-After 없이 막았을 때 멈추는 시간. 403 은 차단일 수 있어 길게 쉰다.
export const DEFAULT_PAUSE_MS = 60 * 1000;
export const FORBIDDEN_PAUSE_MS = 30 * 60 * 1000;
const MIN_PAUSE_MS = 5 * 1000;
export const MAX_PAUSE_MS = 24 * 60 * 60 * 1000;

const CACHE_COLLECTION = "place-search-cache";
const DAY_MS = 24 * 60 * 60 * 1000;
const CACHE_TTL_MS = 30 * DAY_MS;
const EMPTY_CACHE_TTL_MS = DAY_MS;

export const PlaceSearchLang = Object.freeze({
  EN: "en",
  JA: "ja",
});

if (admin.apps.length === 0) {
  admin.initializeApp();
}

// --- 요청 검증 ---

const throwInvalid = (message) => {
  throw new HttpsError("invalid-argument", message);
};

// 전각·반각, 공백, 보이지 않는 글자의 차이를 없앤다. 캐시 키와 제공자가 이 값을 함께 쓴다.
export const normalizeQuery = (query) =>
  query.normalize("NFKC")
      .replace(/[\u200B\uFEFF]/g, "")
      .replace(/\p{Cc}/gu, " ")
      .trim()
      .replace(/\s+/g, " ")
      .toLowerCase();

// 요청을 검사해 쓰는 값만 남긴다. 틀리면 invalid-argument.
export const parseRequest = (data) => {
  if (!data || typeof data !== "object" ||
    !Object.values(PlaceSearchLang).includes(data.lang)) {
    return throwInvalid("lang is invalid");
  }

  if (typeof data.query !== "string" || !data.query.isWellFormed() ||
    data.query.trim().length > MAX_QUERY_LENGTH) {
    return throwInvalid("query is invalid");
  }

  const query = normalizeQuery(data.query);

  // 글자나 숫자가 없으면 찾을 것이 없다. NFKC 는 글자 수를 늘리기도 한다.
  if (!/[\p{L}\p{N}]/u.test(query) || query.length > MAX_QUERY_LENGTH) {
    return throwInvalid("query is invalid");
  }

  return {query, lang: data.lang};
};

// --- 캐시 ---

// 캐시 문서 id. 검색어 원문은 저장하지 않는다.
export const getCacheKey = ({query, lang}) =>
  createHash("sha256")
      .update(JSON.stringify([PROVIDER_VERSION, lang, query]), "utf8")
      .digest("hex");

const isPlace = (place) =>
  Boolean(place) &&
  typeof place.name === "string" &&
  Number.isFinite(place.latitude) &&
  Number.isFinite(place.longitude);

// 쓸 수 있는 캐시면 장소 목록, 만료됐거나 모양이 틀리면 null.
export const readCachedPlaces = (data, nowMs) => {
  const expireAt = data && data.expireAt && typeof data.expireAt.toMillis === "function" ?
    data.expireAt.toMillis() :
    Number(data && data.expireAt);

  // NaN(만료 시각 없음)도 여기서 걸러진다.
  if (!(expireAt > nowMs) || !Array.isArray(data.places) || !data.places.every(isPlace)) {
    return null;
  }

  return data.places.slice(0, MAX_PLACES);
};

// --- 호출자 상한 ---

/**
 * 호출자별로 최근 1분의 제공자 요청을 센다. 셀 때마다 지난 기록을 지우고, 줄에 들어간 요청만
 * 세므로 기록은 1분 동안 줄이 받아들일 수 있는 수를 넘지 않는다.
 */
export const createCallerLimiter = ({limit = CALLER_LIMIT, windowMs = CALLER_WINDOW_MS} = {}) => {
  const callers = new Map();

  return {
    getSize: () => callers.size,
    isExceeded: (caller, nowMs) => (callers.get(caller) || [])
        .filter((at) => at > nowMs - windowMs).length >= limit,
    record: (caller, nowMs) => {
      callers.forEach((times, key) => {
        const recent = times.filter((at) => at > nowMs - windowMs);

        if (recent.length === 0) {
          callers.delete(key);
        } else {
          callers.set(key, recent);
        }
      });

      callers.set(caller, [...(callers.get(caller) || []), nowMs]);
    },
  };
};

/**
 * 호출자별로 끝나지 않은 검색 수를 센다. acquire 가 true 면 반드시 release 를 부른다.
 */
export const createActiveLimiter = (limit = CALLER_ACTIVE_LIMIT) => {
  const counts = new Map();

  return {
    getSize: () => counts.size,
    acquire: (caller) => {
      const count = counts.get(caller) || 0;

      if (count >= limit) {
        return false;
      }

      counts.set(caller, count + 1);

      return true;
    },
    release: (caller) => {
      const count = counts.get(caller) - 1;

      if (count > 0) {
        counts.set(caller, count);
      } else {
        counts.delete(caller);
      }
    },
  };
};

// --- 줄 ---

const createSearchError = (code) => Object.assign(new Error(code), {code});

const QUEUE_FULL_CODE = "queue-full";
const QUEUE_TIMEOUT_CODE = "queue-timeout";
const CALLER_LIMIT_CODE = "caller-limit";
const CALLER_ACTIVE_CODE = "caller-active";
const PAUSED_CODE = "paused";
const PROVIDER_TIMEOUT_CODE = "provider-timeout";

const BUSY_CODES = new Set([
  QUEUE_FULL_CODE, QUEUE_TIMEOUT_CODE, CALLER_LIMIT_CODE, CALLER_ACTIVE_CODE,
]);

/**
 * 먼저 온 순서대로 하나씩 실행한다. 두 작업의 시작은 intervalMs 이상 떨어지고, 앞 작업이 끝나기
 * 전에는 다음을 시작하지 않는다. 작업이 실패해도 다음 작업은 그대로 돈다.
 */
export const createRequestQueue = ({
  now,
  sleep,
  intervalMs = MIN_REQUEST_INTERVAL_MS,
  maxLength = MAX_QUEUE_LENGTH,
  maxWaitMs = MAX_QUEUE_WAIT_MS,
}) => {
  const waiting = [];
  let isRunning = false;
  let lastStartedAt = Number.NEGATIVE_INFINITY;

  const getRemainingInterval = () => {
    // 시계가 뒤로 갔으면 지금부터 간격만큼만 기다린다.
    lastStartedAt = Math.min(lastStartedAt, now());

    return intervalMs - (now() - lastStartedAt);
  };

  const drain = async () => {
    if (isRunning) {
      return;
    }

    isRunning = true;

    while (waiting.length > 0) {
      // 타이머가 조금 일찍 끝날 수 있어 다시 확인한다. 기다릴 것이 없으면 바로 시작한다.
      while (getRemainingInterval() > 0) {
        await sleep(getRemainingInterval(), new AbortController().signal);
      }

      // 간격을 기다리는 사이에 시간이 다 돼 빠졌을 수 있다.
      const entry = waiting.shift();

      if (entry) {
        entry.waitScope.abort();

        try {
          entry.resolve(await entry.task(() => {
            lastStartedAt = now();
          }));
        } catch (error) {
          entry.reject(error);
        }
      }
    }

    isRunning = false;
  };

  return {
    isFull: () => waiting.length >= maxLength,
    getLength: () => waiting.length,
    // task 는 제공자를 부르기 직전에 받은 함수를 불러 시작을 알린다.
    add: (task) => new Promise((resolve, reject) => {
      const entry = {task, resolve, reject, waitScope: new AbortController()};

      waiting.push(entry);
      sleep(maxWaitMs, entry.waitScope.signal).then(() => {
        const index = waiting.indexOf(entry);

        if (index >= 0) {
          waiting.splice(index, 1);
          reject(createSearchError(QUEUE_TIMEOUT_CODE));
        }
      });
      drain();
    }),
  };
};

// --- 핸들러 ---

// 오류 메시지에 검색어(URL)나 응답 본문이 섞일 수 있어 종류만 남긴다.
const describeError = (error) => ({
  name: error && error.name ? String(error.name) : "Error",
  code: error && ["string", "number"].includes(typeof error.code) ? error.code : null,
  status: error && typeof error.status === "number" ? error.status : null,
});

export const getPauseMs = ({status, retryAfterMs}) => {
  if (retryAfterMs === null) {
    return status === 403 ? FORBIDDEN_PAUSE_MS : DEFAULT_PAUSE_MS;
  }

  return Math.min(MAX_PAUSE_MS, Math.max(MIN_PAUSE_MS, retryAfterMs));
};

const toHttpsError = ({code}) => BUSY_CODES.has(code) ?
  new HttpsError("resource-exhausted", "place search is busy") :
  new HttpsError("unavailable", "place search is unavailable");

/**
 * callable 본체. 의존성을 받아 네트워크·Firestore 없이 전체를 테스트할 수 있다.
 * 줄·호출자 기록·멈춤 상태는 만들 때 한 번 생겨 동시에 온 요청이 함께 쓴다.
 */
export const createPlaceSearchHandler = ({
  getDb,
  fetchFn,
  now = () => Date.now(),
  sleep = sleepUntilAborted,
  log = logger,
}) => {
  const queue = createRequestQueue({now, sleep});
  const limiter = createCallerLimiter();
  const activeLimiter = createActiveLimiter();
  // 캐시 키 → 진행 중인 검색.
  const inFlight = new Map();
  let pausedUntil = Number.NEGATIVE_INFINITY;

  // run 이 ms 안에 끝나지 않으면 code 로 던지고 signal 을 끊는다.
  const runWithTimeout = async (run, ms, code) => {
    const scope = new AbortController();
    const timeout = sleep(ms, scope.signal).then(() => {
      throw createSearchError(code);
    });

    try {
      return await Promise.race([run(scope.signal), timeout]);
    } finally {
      scope.abort();
      // scope 를 끊으면 timeout 도 거부된다. race 가 이미 받아 처리되지 않은 거부로 남지 않는다.
    }
  };

  const loadCache = async (key) => {
    try {
      const snapshot = await runWithTimeout(
          async () => getDb().doc(`${CACHE_COLLECTION}/${key}`).get(),
          CACHE_READ_TIMEOUT_MS,
          "cache-timeout",
      );

      return snapshot.exists ? readCachedPlaces(snapshot.data(), now()) : null;
    } catch (error) {
      log.warn("place search cache read failed", describeError(error));

      return null;
    }
  };

  // 저장에 실패해도 결과는 돌려준다.
  const saveCache = async (key, places) => {
    const createdAt = new Date(now());
    const ttlMs = places.length === 0 ? EMPTY_CACHE_TTL_MS : CACHE_TTL_MS;
    const expireAt = new Date(createdAt.getTime() + ttlMs);

    try {
      await runWithTimeout(
          async () => getDb().doc(`${CACHE_COLLECTION}/${key}`)
              .set({places, createdAt, expireAt}),
          CACHE_WRITE_TIMEOUT_MS,
          "cache-timeout",
      );
    } catch (error) {
      log.warn("place search cache write failed", describeError(error));
    }
  };

  const assertNotPaused = () => {
    if (now() < pausedUntil) {
      throw createSearchError(PAUSED_CODE);
    }
  };

  const callProvider = async ({query, lang, markStarted}) => {
    // 줄에서 기다리는 사이에 앞 요청이 막혔을 수 있다.
    assertNotPaused();
    markStarted();

    try {
      return await runWithTimeout(
          (signal) => requestPlaces({query, lang, fetchFn, signal, now}),
          PROVIDER_TIMEOUT_MS,
          PROVIDER_TIMEOUT_CODE,
      );
    } catch (error) {
      if (error.isBlocked) {
        pausedUntil = now() + getPauseMs(error);
      }

      throw error;
    }
  };

  // 줄에 들어갈 수 있는지 보고 제공자를 부른다. await 없이 줄까지 들어가야 상한이 새지 않는다.
  const startSearch = ({query, lang, key, caller}) => {
    assertNotPaused();

    if (queue.isFull()) {
      throw createSearchError(QUEUE_FULL_CODE);
    }

    if (limiter.isExceeded(caller, now())) {
      throw createSearchError(CALLER_LIMIT_CODE);
    }

    limiter.record(caller, now());

    const search = queue
        .add((markStarted) => callProvider({query, lang, markStarted}))
        .then(async (places) => {
          await saveCache(key, places);

          return places;
        })
        .finally(() => inFlight.delete(key));

    inFlight.set(key, search);

    return search;
  };

  // 같은 검색이 진행 중이면 그 결과를 함께 받는다. 합쳐진 검색도 호출자의 자리를 하나 쓴다.
  const joinOrStartSearch = async ({key, caller, ...search}) => {
    if (!activeLimiter.acquire(caller)) {
      throw createSearchError(CALLER_ACTIVE_CODE);
    }

    try {
      return await (inFlight.get(key) || startSearch({key, caller, ...search}));
    } finally {
      activeLimiter.release(caller);
    }
  };

  return async (request) => {
    const startedAt = now();
    const {query, lang} = parseRequest(request.data);
    const key = getCacheKey({query, lang});
    const cached = await loadCache(key);
    const isShared = cached === null && inFlight.has(key);
    const logResult = (method, fields) => log[method]("place search", {
      lang,
      queryLength: query.length,
      isCacheHit: cached !== null,
      isShared,
      queueLength: queue.getLength(),
      durationMs: now() - startedAt,
      ...fields,
    });

    try {
      const places = cached ||
        await joinOrStartSearch({query, lang, key, caller: getCallerHash(request)});

      logResult("info", {placeCount: places.length});

      return {places, attribution: ATTRIBUTION};
    } catch (error) {
      logResult("warn", describeError(error));

      throw toHttpsError(error);
    }
  };
};

export const searchPlaces = onCall({
  region: REGION,
  maxInstances: MAX_INSTANCES,
  concurrency: CONCURRENCY,
  cpu: CPU,
  timeoutSeconds: TIMEOUT_SECONDS,
  // 비로그인도 쓴다(DM-41).
  invoker: "public",
}, createPlaceSearchHandler({
  getDb: () => admin.firestore(),
  fetchFn: (...args) => globalThis.fetch(...args),
}));
