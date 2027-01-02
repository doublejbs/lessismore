import {test} from "node:test";
import assert from "node:assert/strict";
import {Buffer} from "node:buffer";
import {setTimeout as sleep} from "node:timers/promises";
import {gunzipSync} from "node:zlib";

import {
  SEARCH_FILE_PATH,
  createGearIndexReader,
  createPostIndexReader,
  createSearchFileWriter,
  toSearchGear,
} from "./catalogSearchData.js";
import {
  createGearIndex,
  createIndexFromSegment,
  searchGears,
  searchPosts,
} from "./catalogSearchEngine.js";
import {decodeSearchFile} from "./catalogSearchFile.js";

const GENERATED_AT = "2027-01-01T19:30:00.000Z";
const HOUR_MS = 60 * 60 * 1000;

const makeDocument = (id, data = {}) => ({id, data: {
  name: `Tent ${id}`, nameKorean: "텐트", company: "nemo", companyKorean: "니모",
  category: "tent", weight: 100, color: "", groupId: "g", createDate: 5,
  specs: {capacity: 2}, isCustom: false, imageUrl: "SECRET", coupangUrl: "SECRET",
  bags: ["SECRET"], ...data,
}});

const createFile = ({gearCount, error} = {}) => {
  const saved = [];

  return {
    saved,
    getMetadata: async () => {
      if (error) {
        throw error;
      }

      return [{metadata: gearCount === undefined ? undefined : {gearCount: String(gearCount)}}];
    },
    save: async (...args) => saved.push(args),
  };
};

const write = async ({documents, file = createFile(), readCounts = async () => ({}), generatedAt = GENERATED_AT, log}) => {
  const writer = createSearchFileWriter({file, readCounts, log});

  documents.forEach(writer.add);

  return {result: await writer.save(generatedAt), file};
};

const createContent = async (documents, generatedAt) => {
  const {file} = await write({documents, generatedAt});

  return gunzipSync(file.saved[0][0]);
};

const createLog = () => {
  const entries = [];

  return {entries, info: (...args) => entries.push(args), warn: (...args) => entries.push(args),
    error: (...args) => entries.push(args)};
};

const findIds = (index, query = "") =>
  searchGears(index, {query, page: 0, hitsPerPage: 100}).hits.map(({objectID}) => objectID);

test("장비 값: 정한 필드만 담고 없거나 틀린 값은 뺀다", () => {
  assert.deepEqual(toSearchGear(makeDocument("a")), {
    id: "a", name: "Tent a", nameKorean: "텐트", company: "nemo", companyKorean: "니모",
    category: "tent", color: "", groupId: "g", weight: 100, specs: {capacity: 2}, createDate: 5,
  });
  assert.deepEqual(toSearchGear({id: "b", data: {
    name: 1020, nameKorean: null, weight: "1kg", specs: ["x"], createDate: NaN,
  }}), {id: "b", name: "1020"});
  // 누구나 쓸 수 있는 컬렉션이라 아주 큰 값은 자르거나 뺀다.
  const huge = toSearchGear(makeDocument("c", {name: "x".repeat(9999), specs: {note: "x".repeat(9999)}}));

  assert.equal(huge.name.length, 200);
  assert.equal("specs" in huge, false);
});

test("파일: 보유 수와 함께 저장하고 그대로 다시 읽는다", async () => {
  const {result, file} = await write({
    documents: [makeDocument("b"), makeDocument("a", {name: "줄\n바꿈"})],
    readCounts: async () => ({b: 3}),
  });
  const [compressed, options] = file.saved[0];
  const content = gunzipSync(compressed);
  const {generatedAt, segment} = decodeSearchFile(content);
  const index = createIndexFromSegment(segment);

  assert.equal(result.gearCount, 2);
  assert.equal(generatedAt, GENERATED_AT);
  assert.deepEqual([index.readGear(0), index.readGear(1)].map(({id, name}) => [id, name]),
      [["a", "줄\n바꿈"], ["b", "Tent b"]]);
  assert.deepEqual([...index.counts], [0, 3]);
  assert.doesNotMatch(content.toString(), /SECRET/);
  assert.equal(options.metadata.metadata.gearCount, "2");
  assert.equal(options.contentEncoding, undefined);
  assert.equal(options.public, undefined);
  assert.match(SEARCH_FILE_PATH, /^bags\/_seo\//);
});

test("파일: 0건이거나 직전의 90% 미만이면 저장하지 않는다", async () => {
  const documents = Array.from({length: 9}, (_, order) => makeDocument(`d${order}`));
  const missing = createFile({error: Object.assign(new Error("none"), {code: 404})});
  const broken = createFile({error: Object.assign(new Error("denied"), {code: 403})});
  const larger = createFile({gearCount: 11});

  await assert.rejects(write({documents: []}));
  // 다시 해도 같은 결과라 던지지 않고 기록만 남긴다.
  const log = createLog();
  const refused = (await write({documents, file: larger, log})).result;

  assert.deepEqual(refused, {isSaved: false, gearCount: 9});
  assert.deepEqual(log.entries[0][1], {previousCount: 11, gearCount: 9});
  await assert.rejects(write({documents, file: broken}));
  assert.equal(larger.saved.length + broken.saved.length, 0);
  assert.equal((await write({documents, file: createFile({gearCount: 10})})).result.gearCount, 9);
  assert.equal((await write({documents, file: missing})).result.gearCount, 9);
  assert.equal((await write({documents, file: createFile()})).result.gearCount, 9);
});

test("파일: 보유 수를 못 읽으면 저장하지 않는다", async () => {
  const file = createFile();

  await assert.rejects(write({documents: [makeDocument("a")], file, readCounts: async () => {
    throw new Error("down");
  }}));
  assert.equal(file.saved.length, 0);
});

test("파일: 버전이 다르거나 잘린 파일은 쓰지 않는다", async () => {
  const content = await createContent([makeDocument("a"), makeDocument("b")]);

  assert.throws(() => decodeSearchFile(Buffer.from(content.toString("latin1")
      .replace("\"version\":2", "\"version\":9"), "latin1")));
  assert.throws(() => decodeSearchFile(content.subarray(0, content.length - 8)));
  assert.throws(() => decodeSearchFile(Buffer.from("")));
});

const readSamples = (index) => [
  {query: ""}, {query: "텐트"}, {query: "니모텐트"}, {query: "tnet"}, {query: "\"tent b\"", advancedSyntax: true},
  {query: "nemo 없음", removeWordsIfNoResults: "lastWords"}, {query: "tent", sort: "count_desc"},
  {query: "", sort: "createDate_desc"}, {query: "", sort: "weight_asc", facetFilters: [["company:NEMO"]]},
].map((request) => searchGears(index, {page: 0, hitsPerPage: 100, ...request}));

test("파일: 새로 더한 장비까지 결과가 한 번에 만든 색인과 같다", async () => {
  const documents = ["b", "d", "f", "h"].map((id, order) =>
    makeDocument(id, {weight: [100, 0, undefined, 50][order], createDate: order}));
  const added = ["a", "e", "z"].map((id) => toSearchGear(makeDocument(id, {createDate: 9})));
  const counts = {b: 1, d: 7};
  const {file} = await write({documents, readCounts: async () => counts});
  const expected = readSamples(createGearIndex([
    ...documents.map((document) => ({...toSearchGear(document), count: counts[document.id]})),
    ...added,
  ]));

  const {segment} = decodeSearchFile(gunzipSync(file.saved[0][0]));

  assert.deepEqual(readSamples(createIndexFromSegment(segment, added)), expected);
});

const fail = async () => {
  throw new Error("down");
};

test("색인: 새 장비를 5분마다 합치고, 바뀐 것이 없으면 다시 만들지 않는다", async () => {
  const content = await createContent([makeDocument("b"), makeDocument("d")]);
  const clock = {now: 0};
  const since = [];
  let fileReads = 0;
  let recent = [];
  const read = createGearIndexReader({
    now: () => clock.now,
    log: createLog(),
    readFile: async () => {
      fileReads += 1;

      return content;
    },
    readRecent: async (time) => {
      since.push(time);
      await sleep(10);

      return recent;
    },
  });
  const first = await read();

  assert.deepEqual(findIds(first), ["b", "d"]);
  // 파일에도 있는 장비는 파일 것을 쓴다.
  recent = [toSearchGear(makeDocument("c", {name: "새 장비"})), toSearchGear(makeDocument("d", {name: "겹침"}))];
  clock.now += 4 * 60 * 1000;
  assert.equal(await read(), first);
  clock.now += 2 * 60 * 1000;

  // 기한이 지난 첫 요청이 새로 읽기를 기다리고, 겹친 요청은 같은 읽기를 함께 쓴다.
  const [second, shared] = await Promise.all([read(), read()]);

  assert.equal(shared, second);
  assert.deepEqual(findIds(second), ["b", "c", "d"]);
  assert.deepEqual(findIds(second, "새 장비"), ["c"]);
  assert.deepEqual(findIds(second, "겹침"), []);
  clock.now += 6 * 60 * 1000;
  recent = recent.map((gear) => ({...gear}));
  assert.equal(await read(), second);
  // 첫 번째는 파일을 읽기 전이라 사흘 전부터 읽는다.
  assert.deepEqual(since,
      [-3 * 24 * HOUR_MS, Date.parse(GENERATED_AT), Date.parse(GENERATED_AT)]);
  assert.equal(fileReads, 1);
});

test("색인: 새로 읽기가 늦으면 쓰던 값으로 답하고, 깨우기는 끝까지 기다린다", async () => {
  const clock = {now: 0};
  let recent = [];
  const content = await createContent([makeDocument("a")]);
  const read = createGearIndexReader({
    now: () => clock.now,
    log: createLog(),
    refreshWaitMs: 5,
    readFile: async () => content,
    readRecent: async () => {
      await sleep(40);

      return recent;
    },
  });

  assert.deepEqual(findIds(await read()), ["a"]);
  recent = [toSearchGear(makeDocument("b"))];
  clock.now += 6 * 60 * 1000;
  assert.deepEqual(findIds(await read()), ["a"]);
  assert.deepEqual(findIds(await read({isWarming: true})), ["a", "b"]);
});

test("색인: 새 장비 읽기가 실패하면 5분이 아니라 10초 뒤에 다시 읽는다", async () => {
  const clock = {now: 0};
  let readRecent = fail;
  let reads = 0;
  const content = await createContent([makeDocument("a")]);
  const read = createGearIndexReader({
    now: () => clock.now,
    log: createLog(),
    readFile: async () => content,
    readRecent: () => {
      reads += 1;

      return readRecent();
    },
  });

  assert.deepEqual(findIds(await read()), ["a"]);
  readRecent = async () => [toSearchGear(makeDocument("b"))];
  clock.now += 9 * 1000;
  assert.deepEqual(findIds(await read()), ["a"]);
  assert.equal(reads, 1);
  clock.now += 2 * 1000;
  assert.deepEqual(findIds(await read()), ["a", "b"]);
});

test("색인: 1시간 뒤 새 파일을 읽고, 실패하면 쓰던 데이터로 답한다", async () => {
  const clock = {now: 0};
  const log = createLog();
  let readFile = async () => createContent([makeDocument("a")]);
  let readRecent = async () => [toSearchGear(makeDocument("new"))];
  const read = createGearIndexReader({
    now: () => clock.now, log, readFile: () => readFile(), readRecent: () => readRecent(),
  });
  const refresh = async (elapsedMs) => {
    clock.now += elapsedMs;

    return findIds(await read());
  };

  assert.deepEqual(await refresh(0), ["a", "new"]);
  readFile = fail;
  readRecent = fail;
  assert.deepEqual(await refresh(HOUR_MS + 1), ["a", "new"]);
  assert.equal(log.entries.filter(([message]) => /failed/.test(message)).length, 2);
  // 파일이 새로 만들어지면 그 안의 장비와 겹치지 않는다.
  readFile = async () => createContent([makeDocument("a"), makeDocument("b"), makeDocument("new")]);
  assert.deepEqual(await refresh(11 * 1000), ["a", "b", "new"]);
});

test("첫 읽기: 실패하면 null 이고, 다음 요청이 기다리지 않고 바로 다시 읽는다", async () => {
  const clock = {now: 0};
  const log = createLog();
  let readFile = fail;
  let readPosts = fail;
  const read = createGearIndexReader({
    now: () => clock.now, log, readFile: () => readFile(), readRecent: fail,
  });
  const readPostIndex = createPostIndexReader({now: () => clock.now, log, readPosts: () => readPosts()});

  assert.equal(await read(), null);
  assert.equal(await readPostIndex(), null);
  readFile = async () => createContent([makeDocument("a")]);
  readPosts = async () => [{id: "p", title: "텐트"}];
  assert.deepEqual(findIds(await read()), ["a"]);
  assert.deepEqual((await readPostIndex()).ids, ["p"]);
});

// 읽기가 멈춰 있다가 제한 시간이 먼저 터지는 것을 흉내 낸다. 두 번째 읽기부터 성공한다.
const createStalled = (value) => {
  let stop;
  const state = {reads: 0, stop: () => stop(new Error("timed out"))};

  state.read = () => {
    state.reads += 1;

    return state.reads > 1 ? Promise.resolve(value) : new Promise((_, reject) => {
      stop = reject;
    });
  };

  return state;
};

test("첫 읽기: 앞 요청이 시작한 읽기가 멈췄다 실패하면 그 요청 안에서 다시 읽는다", async () => {
  const file = createStalled(await createContent([makeDocument("a")]));
  const posts = createStalled([{id: "p", title: "텐트"}]);
  const read = createGearIndexReader({
    log: createLog(), readFile: file.read, readRecent: async () => [],
  });
  const readPosts = createPostIndexReader({log: createLog(), readPosts: posts.read});

  for (const [state, request] of [[file, read], [posts, readPosts]]) {
    const first = request();
    const others = Array.from({length: 20}, () => request());

    await sleep(5);
    state.stop();
    assert.equal(await first, null);

    const results = await Promise.all(others);

    assert.ok(results[0]);
    assert.equal(new Set(results).size, 1);
    assert.equal(state.reads, 2);
  }
});

test("첫 읽기: 함께 온 요청 20개는 한 번만 읽는다", async () => {
  const content = await createContent([makeDocument("a")]);
  const reads = {file: 0, recent: 0, posts: 0};
  const count = (name, value) => async () => {
    reads[name] += 1;
    await sleep(5);

    return value;
  };
  const read = createGearIndexReader({
    log: createLog(), readFile: count("file", content), readRecent: count("recent", []),
  });
  const readPosts = createPostIndexReader({log: createLog(), readPosts: count("posts", [])});
  const results = await Promise.all(Array.from({length: 20}, () =>
    Promise.all([read(), readPosts()])));

  assert.ok(results.every(([gears, posts]) => gears && posts));
  assert.deepEqual(reads, {file: 1, recent: 1, posts: 1});
});

test("보유 수: 객체에 원래 있는 이름과 같은 id 도 0 으로 읽는다", async () => {
  const ids = ["__proto__", "constructor", "toString"];
  const read = createGearIndexReader({
    readFile: async () => createContent(ids.map((id) => makeDocument(id))),
    readRecent: async () => [toSearchGear(makeDocument("valueOf"))],
    log: createLog(),
  });
  const index = await read();

  assert.deepEqual([...index.counts], [0, 0, 0, 0]);
  assert.deepEqual(findIds(index, "텐트"), [...ids, "valueOf"]);
});

test("게시글: 5분 동안 다시 읽지 않고, 실패하면 쓰던 글로 답한다", async () => {
  const clock = {now: 0};
  let reads = 0;
  let readPosts = async () => [{id: "p", title: "텐트"}];
  const read = createPostIndexReader({
    now: () => clock.now,
    log: createLog(),
    readPosts: () => {
      reads += 1;

      return readPosts();
    },
  });
  const countPosts = async () =>
    searchPosts(await read(), {query: "텐트", page: 0, hitsPerPage: 20}).nbHits;

  assert.equal(await countPosts(), 1);
  assert.equal(await countPosts(), 1);
  assert.equal(reads, 1);
  readPosts = fail;
  clock.now += 6 * 60 * 1000;
  assert.equal(await countPosts(), 1);
  assert.equal(await countPosts(), 1);
  assert.equal(reads, 2);
});
