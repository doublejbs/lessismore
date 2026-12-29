import {test} from "node:test";
import assert from "node:assert/strict";

import {CACHE_CONTROL, createUserCountHandler} from "./userCount.js";

const createRes = () => {
  const res = {headers: {}, statusCode: null, body: null};

  res.set = (key, value) => {
    res.headers[key] = value;
  };
  res.status = (code) => {
    res.statusCode = code;

    return res;
  };
  res.json = (body) => {
    res.body = body;
  };
  res.send = res.json;

  return res;
};

const createDb = (get) => ({collection: (name) => {
  assert.equal(name, "users");

  return {count: () => ({get})};
}});

const log = {error: () => {}};

test("개수만 돌려주고 CDN 캐시를 켠다", async () => {
  const res = createRes();
  const db = createDb(async () => ({data: () => ({count: 877})}));

  await createUserCountHandler({getDb: () => db, log})({method: "GET"}, res);

  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, {count: 877});
  assert.equal(res.headers["Cache-Control"], CACHE_CONTROL);
});

test("실패하면 숫자 없이 500을 주고 캐시하지 않는다", async () => {
  const res = createRes();
  const db = createDb(async () => {
    throw new Error("down");
  });

  await createUserCountHandler({getDb: () => db, log})({method: "GET"}, res);

  assert.equal(res.statusCode, 500);
  assert.equal(res.body.count, undefined);
  assert.equal(res.headers["Cache-Control"], "no-store");
});

test("GET·HEAD 외에는 405", async () => {
  const res = createRes();

  await createUserCountHandler({getDb: () => assert.fail(), log})({method: "POST"}, res);

  assert.equal(res.statusCode, 405);
});
