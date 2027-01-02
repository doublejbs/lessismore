import {test} from "node:test";
import assert from "node:assert/strict";
import {Buffer} from "node:buffer";

import {MAX_QUERY_LENGTH, catalogSearch, createCatalogSearchHandler, parseBody} from "./catalogSearch.js";
import {createGearIndex, createPostIndex} from "./catalogSearchEngine.js";

const GEAR_INDEX = "useless-gear-search";
const POST_INDEX = "useless-community-posts";

const GEARS = createGearIndex([
  {id: "a", name: "Tensor", nameKorean: "텐서", company: "nemo", companyKorean: "니모", weight: 500, count: 1, createDate: 1},
  {id: "b", name: "Chair One", nameKorean: "체어원", company: "Helinox", companyKorean: "헬리녹스", weight: 0, createDate: 2},
]);
const POSTS = createPostIndex([{id: "p", title: "텐트 후기", body: "본문"}]);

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

const call = async (req, {
  readGears = async () => GEARS, readPosts = async () => POSTS, log, clock,
} = {}) => {
  const res = createRes();

  await createCatalogSearchHandler({readGears, readPosts, log, clock})({method: "POST", query: {}, ...req}, res);

  return res;
};
const post = (requests, options) => call({body: {requests}}, options);
const getIds = ({hits}) => hits.map(({objectID}) => objectID);

test("요청 순서대로 결과를 주고 캐시하지 않는다", async () => {
  const res = await post([
    {indexName: GEAR_INDEX, query: "체어원"},
    {indexName: POST_INDEX, query: "텐트", page: 0, hitsPerPage: 20,
      filters: "status:published", attributesToRetrieve: ["objectID"]},
    {indexName: GEAR_INDEX, query: "니모 텐서 알파인", removeWordsIfNoResults: "lastWords",
      analytics: false, clickAnalytics: false, attributesToHighlight: []},
    {indexName: `${GEAR_INDEX}_createDate_desc`, query: "", hitsPerPage: 1},
  ]);

  assert.equal(res.statusCode, 200);
  assert.equal(res.headers["Cache-Control"], "no-store");
  assert.deepEqual(res.body.results.map(getIds), [["b"], ["p"], ["a"], ["b"]]);
  assert.deepEqual(res.body.results[1],
      {hits: [{objectID: "p"}], nbHits: 1, page: 0, nbPages: 1, hitsPerPage: 20});
  assert.equal(res.body.results[2].queryAfterRemoval, "니모 텐서 <em>알파인</em>");
  assert.equal(res.body.results[3].nbPages, 2);
});

test("정렬 인덱스마다 순서가 다르다", async () => {
  const getOrder = async (suffix) =>
    getIds((await post([{indexName: `${GEAR_INDEX}${suffix}`}])).body.results[0]).join("");

  assert.equal(await getOrder(""), "ab");
  assert.equal(await getOrder("_count_desc"), "ab");
  assert.equal(await getOrder("_createDate_desc"), "ba");
  assert.equal(await getOrder("_weight_asc"), "ba");
  assert.equal(await getOrder("_weight_desc"), "ab");
});

test("앱이 보내는 값은 모두 받는다", () => {
  const companies = Array.from({length: 250}, (_, order) =>
    [`companyKorean:브랜드이름${order}`, `company:brand-name-${order}`]).flat();
  const request = {
    indexName: GEAR_INDEX,
    query: `"six moon designs" ${"tent ".repeat(60)}`,
    page: 9,
    hitsPerPage: 100,
    facetFilters: [["category:tent", "category:tarp"], companies, ["company:Six Moon Designs"]],
    numericFilters: ["weight>0"],
    optionalWords: ["\"six moon designs\"", "1.5p"],
    queryType: "prefixNone",
    minWordSizefor1Typo: 7,
    minWordSizefor2Typos: 9,
    ignorePlurals: ["en"],
    advancedSyntax: true,
    advancedSyntaxFeatures: ["exactPhrase"],
    removeWordsIfNoResults: "lastWords",
  };

  assert.equal(parseBody({requests: Array(20).fill(request)}, 64 * 1024).length, 20);
  assert.equal(parseBody({requests: [{indexName: GEAR_INDEX, ignorePlurals: false}]}, 1)[0].hitsPerPage, 20);
});

test("모르는 값·틀린 타입·한도 초과는 400 이다", async () => {
  const invalidRequests = [
    null, "x", [], {}, {query: "x"},
    {indexName: "other"}, {indexName: `${GEAR_INDEX}_price`},
    {query: 1}, {query: null}, {query: "x".repeat(MAX_QUERY_LENGTH + 1)},
    {page: -1}, {page: 1.5}, {page: "0"}, {hitsPerPage: 101},
    {facetFilters: ["company:a"]}, {facetFilters: [["price:1"]]}, {facetFilters: "company:a"},
    {numericFilters: ["weight>10"]}, {numericFilters: [["weight>0"]]},
    {optionalWords: "a"}, {optionalWords: [1]}, {queryType: "prefixAll"},
    {minWordSizefor1Typo: "7"}, {minWordSizefor1Typo: 0}, {minWordSizefor2Typos: 10}, {ignorePlurals: true}, {ignorePlurals: ["ko"]},
    {advancedSyntax: 1}, {advancedSyntaxFeatures: ["excludeWords"]},
    {removeWordsIfNoResults: "firstWords"}, {filters: "status:hidden"},
    {filters: "status:published"}, {unknown: 1}, {constructor: 1},
    {indexName: POST_INDEX, facetFilters: [["company:a"]]},
  ].map((request) => request && !Array.isArray(request) && typeof request === "object" &&
    Object.keys(request).length > 0 && !("indexName" in request) && request.query !== "x" ?
    {indexName: GEAR_INDEX, ...request} :
    request);

  for (const request of invalidRequests) {
    const res = await post([request]);

    assert.equal(res.statusCode, 400, JSON.stringify(request));
    assert.equal(typeof res.body.error, "string");
  }

  const valid = {indexName: GEAR_INDEX};

  for (const body of [undefined, null, "text", {}, {requests: []}, {requests: "x"},
    {requests: [valid], extra: 1}, {requests: Array(21).fill(valid)}]) {
    assert.equal((await call({body})).statusCode, 400, JSON.stringify(body));
  }

  assert.equal((await call({body: {requests: [valid]}, rawBody: Buffer.alloc(64 * 1024 + 1)})).statusCode, 400);
  assert.equal((await call({body: {requests: [valid]}, rawBody: Buffer.alloc(64 * 1024)})).statusCode, 200);
});

test("한쪽 데이터를 못 읽어도 다른 쪽 검색은 답한다", async () => {
  const none = async () => null;
  const gearRequest = {indexName: GEAR_INDEX, query: "텐서"};
  const postRequest = {indexName: POST_INDEX, query: "텐트"};

  assert.equal((await post([gearRequest], {readPosts: none})).statusCode, 200);
  assert.equal((await post([postRequest], {readGears: none})).statusCode, 200);
  assert.equal((await post([gearRequest], {readGears: none})).statusCode, 503);
  assert.equal((await post([postRequest], {readPosts: none})).statusCode, 503);
  // 필요 없는 쪽은 읽지도 않는다.
  await post([gearRequest], {readPosts: () => assert.fail("읽으면 안 된다")});
});

test("깨우기: 장비를 올리고 204, 못 읽어도 204", async () => {
  let reads = 0;
  const warm = {method: "GET", query: {warm: "1"}};
  const res = await call(warm, {readGears: async ({isWarming}) => {
    assert.equal(isWarming, true);
    reads += 1;

    return null;
  }});

  assert.equal(res.statusCode, 204);
  assert.equal(reads, 1);
  assert.equal((await call({method: "GET", query: {}})).statusCode, 400);
  assert.equal((await call({method: "PUT"})).statusCode, 405);
});

test("뜻밖의 오류는 503 이고 검색어를 기록하지 않는다", async () => {
  const logs = [];
  const res = await post([{indexName: GEAR_INDEX, query: "SECRET"}], {
    readGears: async () => {
      throw new TypeError("SECRET query failed");
    },
    log: {error: (...args) => logs.push(args)},
  });

  assert.equal(res.statusCode, 503);
  assert.equal(logs.length, 1);
  assert.equal(logs[0][1].name, "TypeError");
  assert.doesNotMatch(JSON.stringify([logs, res.body]), /SECRET/);
});

test("검색에 쓸 시간을 넘기면 503 으로 멈춘다", async () => {
  // 시계를 볼 때마다 100ms 씩 간다.
  let time = 0;
  const logs = [];
  const clock = () => (time += 100);
  const log = {error: (...args) => logs.push(args)};
  const request = {indexName: GEAR_INDEX, query: "텐서"};
  const res = await post(Array(20).fill(request), {clock, log});

  assert.equal(res.statusCode, 503);
  assert.equal(logs[0][1].name, "SearchTimeError");
  assert.equal((await post([request], {clock, log})).statusCode, 200);
});

test("함수 설정: 비로그인 공개, 실행 수 상한", () => {
  const {httpsTrigger, maxInstances, minInstances, concurrency, availableMemoryMb, region} =
    catalogSearch.__endpoint;

  assert.deepEqual(httpsTrigger.invoker, ["public"]);
  assert.deepEqual(region, ["asia-northeast3"]);
  assert.deepEqual([maxInstances, minInstances, concurrency, availableMemoryMb], [10, 0, 20, 1024]);
});
