import {test} from "node:test";
import assert from "node:assert/strict";
import {setImmediate} from "node:timers";

import {
  CACHE_READ_TIMEOUT_MS,
  CACHE_WRITE_TIMEOUT_MS,
  CALLER_ACTIVE_LIMIT,
  CALLER_LIMIT,
  DEFAULT_PAUSE_MS,
  FORBIDDEN_PAUSE_MS,
  MAX_PAUSE_MS,
  MAX_QUEUE_LENGTH,
  MAX_QUEUE_WAIT_MS,
  PROVIDER_TIMEOUT_MS,
  createActiveLimiter,
  createCallerLimiter,
  createPlaceSearchHandler,
  getCacheKey,
  getPauseMs,
  parseRequest,
  readCachedPlaces,
  searchPlaces,
} from "./placeSearch.js";
import {ATTRIBUTION, MIN_REQUEST_INTERVAL_MS} from "./placeSearchProvider.js";

const NOW = Date.parse("2026-12-23T00:00:00Z");
const DAY_MS = 24 * 60 * 60 * 1000;
const PLACE = {name: "槍ヶ岳", latitude: 36.34, longitude: 137.65, subtitle: "長野県, 日本"};
const RAW = [{
  category: "natural", type: "peak", name: PLACE.name, lat: "36.34", lon: "137.65",
  address: {province: "長野県", country: "日本"},
}];

const cachePath = (query, lang = "ja") => `place-search-cache/${getCacheKey({query, lang})}`;
const call = (query, uid = "caller", lang = "ja") => ({data: {query, lang}, auth: {uid}});
const ok = (payload = RAW) => ({ok: true, status: 200, json: async () => payload});
const fail = (status, headers) => ({
  ok: false, status, headers: new Headers(headers), text: async () => "SECRET BODY",
});

/**
 * 가상 시계. 더 진행할 일이 없을 때(다음 매크로태스크) 가장 이른 타이머로 시간을 옮긴다.
 */
const createClock = () => {
  const timers = new Set();
  const clock = {
    now: NOW,
    timers,
    sleep: (ms, signal) => new Promise((resolve) => {
      if (signal && signal.aborted) {
        resolve();

        return;
      }

      const timer = {at: clock.now + ms, fire: null};

      timer.fire = () => {
        timers.delete(timer);
        resolve();
      };
      timers.add(timer);

      if (signal) {
        signal.addEventListener("abort", timer.fire, {once: true});
      }
    }),
    // 시간을 옮기지 않고 밀린 일만 처리한다.
    flush: async () => {
      for (let count = 0; count < 5; count += 1) {
        await new Promise((resolve) => setImmediate(resolve));
      }
    },
    run: async (promise) => {
      let isDone = false;
      const finish = () => {
        isDone = true;
      };

      promise.then(finish, finish);

      while (!isDone) {
        await clock.flush();

        const [next] = isDone ? [] : [...timers].sort((a, b) => a.at - b.at);

        if (next) {
          clock.now = Math.max(clock.now, next.at);
          next.fire();
        }
      }

      return promise;
    },
  };

  return clock;
};

const setup = ({respond = async () => ok(), docs = {}, failReads, failWrites, hangCache} = {}) => {
  const clock = createClock();
  const calls = [];
  const logs = [];
  let active = 0;
  const state = {maxActive: 0};
  const log = Object.fromEntries(["info", "warn", "error"].map((level) =>
    [level, (...args) => logs.push([level, ...args])]));
  const handler = createPlaceSearchHandler({
    now: () => clock.now,
    sleep: clock.sleep,
    log,
    getDb: () => ({
      doc: (path) => ({
        get: async () => {
          if (hangCache) {
            return new Promise(() => {});
          }

          if (failReads) {
            throw new Error("read failed");
          }

          return {exists: docs[path] !== undefined, data: () => docs[path]};
        },
        set: async (data) => {
          if (hangCache) {
            return new Promise(() => {});
          }

          if (failWrites) {
            throw new Error("write failed");
          }

          docs[path] = data;
        },
      }),
    }),
    fetchFn: async (url, options) => {
      const query = new URL(url).searchParams.get("q");

      calls.push({at: clock.now, query, options, url});
      active += 1;
      state.maxActive = Math.max(state.maxActive, active);

      try {
        return await respond({query, index: calls.length - 1, clock, signal: options.signal});
      } finally {
        active -= 1;
      }
    },
  });

  return {calls, clock, docs, handler, logs, state};
};

const rejectOnAbort = (signal) => new Promise((resolve, reject) => {
  signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
});

test("장소와 출처를 돌려주고 30일 캐시에 원문 없이 저장한다", async () => {
  const {calls, clock, docs, handler} = setup();
  const result = await clock.run(handler(call("  槍ヶ岳 ")));

  assert.deepEqual(result, {places: [PLACE], attribution: ATTRIBUTION});
  assert.deepEqual(docs[cachePath("槍ヶ岳")], {
    places: [PLACE],
    createdAt: new Date(NOW),
    expireAt: new Date(NOW + 30 * DAY_MS),
  });
  assert.equal(calls.length, 1);
  assert.equal(clock.timers.size, 0);

  await clock.run(handler(call("槍ヶ岳", "other")));

  assert.equal(calls.length, 1);
});

test("0건은 하루만 저장하고 만료된 캐시는 쓰지 않는다", async () => {
  const {calls, clock, docs, handler} = setup({respond: async () => ok([])});

  assert.deepEqual((await clock.run(handler(call("x")))).places, []);
  assert.equal(docs[cachePath("x")].expireAt.getTime(), NOW + DAY_MS);

  await clock.run(handler(call("x")));
  assert.equal(calls.length, 1);

  clock.now += DAY_MS;
  await clock.run(handler(call("x")));
  assert.equal(calls.length, 2);
});

test("캐시가 실패하거나 멈춰도 검색은 답한다", async () => {
  for (const options of [{failReads: true, failWrites: true}, {hangCache: true}]) {
    const {clock, handler, logs} = setup(options);

    assert.deepEqual((await clock.run(handler(call("a")))).places, [PLACE]);
    assert.equal(logs.filter(([level]) => level === "warn").length, 2);
    assert.equal(clock.timers.size, 0);
  }
});

test("모양이 틀린 캐시는 미적중이다", () => {
  const expireAt = {toMillis: () => NOW + 1};

  assert.deepEqual(readCachedPlaces({places: [PLACE], expireAt}, NOW), [PLACE]);
  assert.equal(readCachedPlaces({places: [PLACE], expireAt}, NOW + 1), null);
  assert.equal(readCachedPlaces({places: [{name: "x"}], expireAt}, NOW), null);
  assert.equal(readCachedPlaces({places: [PLACE]}, NOW), null);
  assert.equal(readCachedPlaces(undefined, NOW), null);
});

test("요청 형식이 틀리면 invalid-argument", async () => {
  const {calls, handler} = setup();
  const invalid = [
    null, {}, {query: "a"}, {query: "a", lang: "ko"}, {query: 1, lang: "en"},
    {query: " \u3000", lang: "en"}, {query: "a".repeat(101), lang: "en"},
    {query: "\ud800", lang: "en"},
    {query: "?! ...", lang: "en"}, {query: "\u200b\ufeff", lang: "en"},
    {query: "\u0000", lang: "en"},
  ];

  for (const data of invalid) {
    await assert.rejects(handler({data}), {code: "invalid-argument"});
  }

  assert.equal(calls.length, 0);
  assert.equal(parseRequest({query: ` ${"a".repeat(100)} `, lang: "en"}).query.length, 100);
});

test("표기만 다른 검색어는 같은 캐시를 쓰고 언어가 다르면 나눈다", () => {
  const key = (query, lang = "en") => getCacheKey(parseRequest({query, lang}));

  assert.equal(key("Ｍount　 Whitney"), key("mount whitney"));
  assert.equal(key("mount\u0000\n\u200bwhit\ufeffney"), key("mount whitney"));
  assert.equal(parseRequest({query: "K2\u200b", lang: "en"}).query, "k2");
  assert.notEqual(key("zion"), key("zion", "ja"));
  assert.match(key("zion"), /^[0-9a-f]{64}$/);
});

test("먼저 온 순서로 하나씩, 간격을 두고 부른다", async () => {
  const {calls, clock, handler, state} = setup({
    respond: async ({index, clock}) => {
      // 두 번째는 간격보다 오래 걸린다.
      await clock.sleep(index === 1 ? 2000 : 10);

      return ok();
    },
  });

  await clock.run(Promise.all(["a", "b", "c", "d"].map((query) =>
    handler(call(query, query)))));

  assert.deepEqual(calls.map(({query}) => query), ["a", "b", "c", "d"]);
  assert.deepEqual(calls.map(({at}) => at - NOW), [
    0, MIN_REQUEST_INTERVAL_MS, MIN_REQUEST_INTERVAL_MS + 2000,
    2 * MIN_REQUEST_INTERVAL_MS + 2000,
  ]);
  assert.equal(state.maxActive, 1);
});

test("앞 요청이 실패해도 다음 요청은 간격을 지켜 돈다", async () => {
  const {calls, clock, handler} = setup({
    respond: async ({index}) => {
      if (index === 0) {
        throw new TypeError("fetch failed");
      }

      return index === 1 ? fail(500) : ok();
    },
  });
  const results = await clock.run(Promise.allSettled(
      ["a", "b", "c"].map((query) => handler(call(query, query)))));

  assert.equal(results[0].reason.code, "unavailable");
  assert.equal(results[1].reason.code, "unavailable");
  assert.deepEqual(results[2].value.places, [PLACE]);
  // 자동 재시도가 없다.
  assert.equal(calls.length, 3);
  assert.equal(calls[1].at - calls[0].at, MIN_REQUEST_INTERVAL_MS);
});

test("줄이 차면 바로 거절한다", async () => {
  const {calls, clock, handler} = setup({
    respond: async ({clock}) => {
      await clock.sleep(100);

      return ok();
    },
  });
  // 첫 요청은 부르는 중이고 나머지가 줄을 채운다.
  const accepted = Array.from({length: MAX_QUEUE_LENGTH + 1}, (_, index) =>
    handler(call(`q${index}`, `u${index}`)));

  await clock.flush();
  await assert.rejects(handler(call("late")), {code: "resource-exhausted"});
  assert.equal(clock.now, NOW);

  await clock.run(Promise.all(accepted));
  assert.equal(calls.length, MAX_QUEUE_LENGTH + 1);
});

test("제공자가 멈추면 시간 초과로 끝내고, 줄에서 오래 기다린 요청도 거절한다", async () => {
  const {calls, clock, handler} = setup({respond: ({signal}) => rejectOnAbort(signal)});
  const finishedAt = [];
  const results = await clock.run(Promise.allSettled(["a", "b", "c"].map(async (query, index) => {
    try {
      return await handler(call(query, query));
    } finally {
      finishedAt[index] = clock.now - NOW;
    }
  })));

  assert.deepEqual(results.map(({reason}) => reason.code),
      ["unavailable", "resource-exhausted", "resource-exhausted"]);
  assert.deepEqual(finishedAt, [PROVIDER_TIMEOUT_MS, MAX_QUEUE_WAIT_MS, MAX_QUEUE_WAIT_MS]);
  assert.equal(calls.length, 1);
});

test("가장 느린 경우도 앱이 포기하기 전에 답한다", async () => {
  assert.ok(CACHE_READ_TIMEOUT_MS + MAX_QUEUE_WAIT_MS + PROVIDER_TIMEOUT_MS +
    CACHE_WRITE_TIMEOUT_MS <= 16000);

  const {clock, handler} = setup({
    hangCache: true,
    respond: async ({clock}) => {
      await clock.sleep(PROVIDER_TIMEOUT_MS - 1);

      return ok();
    },
  });

  assert.deepEqual((await clock.run(handler(call("a")))).places, [PLACE]);
  // 캐시 저장을 기다린 뒤 답한다.
  assert.equal(clock.now - NOW,
      CACHE_READ_TIMEOUT_MS + PROVIDER_TIMEOUT_MS - 1 + CACHE_WRITE_TIMEOUT_MS);
});

test("한 사람은 끝나지 않은 검색을 둘까지만 둔다", async () => {
  const {calls, clock, handler} = setup({
    docs: {[cachePath("cached")]: {places: [PLACE], expireAt: new Date(NOW + DAY_MS)}},
    respond: async ({index, clock}) => {
      await clock.sleep(100);

      return index === 0 ? fail(500) : ok();
    },
  });
  // 하나는 부르는 중, 하나는 같은 검색에 합쳐진다.
  const active = Promise.allSettled([handler(call("a")), handler(call("a"))]);

  await clock.flush();

  for (const query of ["a", "b"]) {
    await assert.rejects(handler(call(query)), {code: "resource-exhausted"});
  }

  // 캐시 적중과 다른 사람은 막지 않는다.
  assert.deepEqual((await handler(call("cached"))).places, [PLACE]);
  const other = handler(call("b", "other"));

  await clock.run(Promise.all([active, other]));
  // 실패해도 자리가 풀린다.
  await clock.run(Promise.all([handler(call("c")), handler(call("d"))]));
  assert.equal(calls.length, 4);
});

test("끝난 호출자는 남지 않는다", () => {
  const limiter = createActiveLimiter(CALLER_ACTIVE_LIMIT);

  assert.deepEqual([1, 2, 3].map(() => limiter.acquire("a")), [true, true, false]);
  limiter.release("a");
  assert.equal(limiter.acquire("a"), true);
  limiter.release("a");
  limiter.release("a");
  assert.equal(limiter.getSize(), 0);
});

test("한 사람이 검색을 쏟아내도 다른 사람의 가끔 하는 검색은 거절되지 않는다", async () => {
  const {calls, clock, handler, state} = setup({
    respond: async ({clock}) => {
      await clock.sleep(500);

      return ok();
    },
  });
  const durationMs = 3 * 60 * 1000;
  const waits = [];
  let greedyRejected = 0;
  const signal = new AbortController().signal;
  const runGreedy = async () => {
    for (let index = 0; clock.now < NOW + durationMs; index += 1) {
      handler(call(`greedy${index}`, "greedy")).catch(() => {
        greedyRejected += 1;
      });
      await clock.sleep(200, signal);
    }
  };
  const runOther = async () => {
    for (let index = 0; clock.now < NOW + durationMs; index += 1) {
      const startedAt = clock.now;

      // 거절되면 여기서 던져 테스트가 실패한다.
      await handler(call(`other${index}`, "other"));
      waits.push(clock.now - startedAt);
      await clock.sleep(7300, signal);
    }
  };

  await clock.run(Promise.all([runGreedy(), runOther()]));

  assert.ok(waits.length >= 18);
  assert.ok(Math.max(...waits) <= 2 * MIN_REQUEST_INTERVAL_MS + 500);
  assert.ok(greedyRejected > 800);
  assert.ok(calls.filter(({query}) => query.startsWith("greedy")).length <= 4 * CALLER_LIMIT);
  assert.equal(state.maxActive, 1);
  calls.slice(1).forEach(({at}, index) =>
    assert.ok(at - calls[index].at >= MIN_REQUEST_INTERVAL_MS));
});

test("같은 검색어가 동시에 오면 한 번만 부르고 실패도 함께 받는다", async () => {
  const good = setup({
    respond: async ({clock}) => {
      await clock.sleep(100);

      return ok();
    },
  });
  const results = await good.clock.run(Promise.all(
      ["Zion", "zion ", "ＺION"].map((query, index) => good.handler(call(query, `u${index}`)))));

  assert.equal(good.calls.length, 1);
  results.forEach(({places}) => assert.deepEqual(places, [PLACE]));

  const bad = setup({respond: async ({index}) => index === 0 ? fail(500) : ok()});
  const failed = await bad.clock.run(Promise.allSettled(
      [bad.handler(call("a")), bad.handler(call("a"))]));

  assert.deepEqual(failed.map(({reason}) => reason.code), ["unavailable", "unavailable"]);
  // 실패한 검색은 남지 않아 다음 요청이 새로 부른다.
  assert.deepEqual((await bad.clock.run(bad.handler(call("a")))).places, [PLACE]);
});

test("한 사람의 1분 상한은 제공자를 부르는 검색만 센다", async () => {
  const {calls, clock, handler} = setup({docs: {
    [cachePath("cached")]: {places: [PLACE], expireAt: new Date(NOW + DAY_MS)},
  }});

  // 간격(1.5초) 때문에 15초 안에 상한을 채운다.
  for (let index = 0; index < CALLER_LIMIT; index += 1) {
    await clock.run(handler(call(`q${index}`)));
  }

  await assert.rejects(clock.run(handler(call("more"))), {code: "resource-exhausted"});
  assert.equal(calls.length, CALLER_LIMIT);
  await clock.run(handler(call("cached")));
  await clock.run(handler(call("more", "other")));

  clock.now = NOW + 60 * 1000 + MIN_REQUEST_INTERVAL_MS;
  await clock.run(handler(call("again")));
  assert.equal(calls.length, CALLER_LIMIT + 2);
});

test("지난 호출자 기록은 지워진다", () => {
  const limiter = createCallerLimiter({limit: 1, windowMs: 1000});

  Array.from({length: 50}, (_, index) => limiter.record(`c${index}`, NOW));
  assert.equal(limiter.getSize(), 50);
  assert.equal(limiter.isExceeded("c0", NOW + 999), true);
  assert.equal(limiter.isExceeded("c0", NOW + 1000), false);

  limiter.record("new", NOW + 1000);
  assert.equal(limiter.getSize(), 1);
});

test("429·403 이면 줄에 있던 요청까지 멈췄다가 시간이 지나면 다시 부른다", async () => {
  for (const [status, headers, pauseMs] of [
    [429, {"retry-after": "120"}, 120000],
    [429, {"retry-after": "-1"}, DEFAULT_PAUSE_MS],
    [403, {}, FORBIDDEN_PAUSE_MS],
  ]) {
    const {calls, clock, handler} = setup({
      respond: async ({index}) => index === 0 ? fail(status, headers) : ok(),
    });
    const results = await clock.run(Promise.allSettled(
        ["a", "b"].map((query) => handler(call(query)))));

    assert.deepEqual(results.map(({reason}) => reason.code), ["unavailable", "unavailable"]);

    clock.now = NOW + pauseMs - 1;
    await assert.rejects(clock.run(handler(call("c"))), {code: "unavailable"});
    assert.equal(calls.length, 1);

    clock.now = NOW + pauseMs;
    await clock.run(handler(call("c")));
    assert.equal(calls.length, 2);
  }
});

test("멈춤 시간은 Retry-After 를 따르되 범위 안에 둔다", () => {
  const pause = (retryAfterMs, status = 429) => getPauseMs({status, retryAfterMs});

  assert.equal(pause(null), 60 * 1000);
  assert.equal(pause(null, 403), 30 * 60 * 1000);
  assert.equal(pause(90000, 403), 90000);
  assert.equal(pause(Number.MAX_SAFE_INTEGER), MAX_PAUSE_MS);
  assert.ok(pause(0) >= MIN_REQUEST_INTERVAL_MS);
});

test("로그와 제공자 요청에 검색어·결과·사용자 정보를 남기지 않는다", async () => {
  const {calls, clock, handler, logs} = setup({
    respond: async ({index, url}) => {
      if (index === 1) {
        throw new Error(`failed ${url} SECRETQUERY`);
      }

      return index === 0 ? ok() : fail(500);
    },
  });
  const request = (query) => ({
    data: {query, lang: "ja"},
    auth: {uid: "SECRETUID"},
    rawRequest: {headers: {"x-forwarded-for": "203.0.113.7"}},
  });

  await clock.run(handler(request("secretquery")));
  await clock.run(handler(request("secretquery 2")).catch(() => {}));
  await clock.run(handler(request("secretquery 3")).catch(() => {}));

  assert.equal(logs.length, 3);
  assert.doesNotMatch(JSON.stringify(logs), /secret|203\.0|槍/i);
  assert.doesNotMatch(JSON.stringify(calls), /SECRETUID|203\.0/);
});

test("인스턴스 하나로 배포한다", () => {
  const {__endpoint: endpoint} = searchPlaces;

  assert.equal(endpoint.maxInstances, 1);
  assert.equal(endpoint.concurrency, 200);
  assert.equal(endpoint.cpu, 1);
  assert.equal(endpoint.timeoutSeconds, 30);
  assert.deepEqual(endpoint.region, ["asia-northeast3"]);
});
