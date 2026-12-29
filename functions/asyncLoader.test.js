import {test} from "node:test";
import assert from "node:assert/strict";

import {createLruCache, createStaleLoader} from "./asyncLoader.js";

const createLoader = (load, clock) => {
  const errors = [];
  const read = createStaleLoader({
    load,
    ttlMs: 1000,
    retryDelayMs: 100,
    onError: (error) => errors.push(error.message),
    now: () => clock.now,
  });

  return {read, errors};
};

test("요약 로더: 동시 호출은 한 번만 읽고 TTL 뒤에 다시 읽는다", async () => {
  const clock = {now: 0};
  let calls = 0;
  const {read} = createLoader(async () => {
    calls += 1;

    return calls;
  }, clock);

  assert.deepEqual(await Promise.all([read(50), read(50), read(50)]), [1, 1, 1]);
  clock.now = 999;
  assert.equal(await read(50), 1);
  clock.now = 1000;
  assert.equal(await read(50), 2);
  assert.equal(calls, 2);
});

test("요약 로더: 실패하면 이전 값, 잠시 다시 읽지 않는다", async () => {
  const clock = {now: 0};
  let calls = 0;
  let isFailing = true;
  const {read, errors} = createLoader(async () => {
    calls += 1;

    if (isFailing) {
      throw new Error("no file");
    }

    return "summary";
  }, clock);

  assert.equal(await read(50), null);
  assert.equal(await read(50), null);
  assert.equal(calls, 1);

  isFailing = false;
  clock.now = 100;
  assert.equal(await read(50), "summary");

  isFailing = true;
  clock.now = 2000;
  assert.equal(await read(50), "summary");
  assert.equal(await read(50), "summary");
  assert.equal(calls, 3);
  assert.deepEqual(errors, ["no file", "no file"]);
});

test("요약 로더: 기다리는 시간을 넘기면 폴백하고, 끝난 읽기는 다음 호출이 쓴다", async () => {
  let finish;
  const {read} = createLoader(() => new Promise((resolve) => {
    finish = resolve;
  }), {now: 0});
  const startedAt = Date.now();

  assert.equal(await read(20), null);
  assert.ok(Date.now() - startedAt < 1000);
  finish("late");
  assert.equal(await read(20), "late");
});

test("LRU: 최근에 쓴 것만 남기고 오래된 값은 버린다", () => {
  let clock = 0;
  const cache = createLruCache({maxSize: 2, ttlMs: 10, now: () => clock});

  cache.set("a", 1);
  cache.set("b", 2);
  assert.equal(cache.get("a"), 1);
  cache.set("c", 3);
  assert.equal(cache.get("b"), undefined);
  assert.equal(cache.get("a"), 1);
  clock = 10;
  assert.equal(cache.get("a"), undefined);
});
