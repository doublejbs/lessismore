import {test} from "node:test";
import assert from "node:assert/strict";
import {gunzipSync} from "node:zlib";

import {
  createSnapshotBuilder,
  findDuplicates,
  normalizeProductName,
  scanCatalog,
  writeCatalogSnapshot,
} from "./gearCatalogSnapshot.js";
import {CATALOG_FILE_PATH, parseCatalog} from "./gearCatalog.js";

const GENERATED_AT = "2026-12-24T19:30:00.000Z";

const makeGear = (overrides = {}) => ({
  name: "Hornet 2P",
  nameKorean: "호넷 2P",
  nameJapanese: "",
  company: "nemo",
  companyKorean: "니모",
  category: "tent",
  weight: 1180,
  groupId: "nemo_hornet",
  isCustom: false,
  bags: ["SECRET"],
  imageUrl: "https://img.example/SECRET.jpg",
  coupangUrl: "https://coupa.ng/SECRET",
  ...overrides,
});

const toDocs = (gears) => gears.map((data, index) => ({id: `d${index}`, data}));

const build = (documents) => {
  const builder = createSnapshotBuilder();

  documents.forEach(builder.add);

  return builder.build(GENERATED_AT);
};

const makeProduct = (key, weight, overrides = {}) => ({
  key,
  names: {en: "Copper Spur"},
  brandKey: "big-agnes",
  weight: weight === null ? null :
    {min: [weight].flat()[0], max: [weight].flat().at(-1)},
  variantCount: 1,
  ...overrides,
});

const findPairs = (products) => Object.fromEntries(findDuplicates(products));

test("이름 정규화: 대소문자·™®·공백·구두점을 무시하고 + 와 음수는 남긴다", () => {
  const same = ["Copper Spur™ HV-UL 1", "copper  spur hv ul 1", "Copper Spur, HV UL (1)", "COPPER SPUR® HV/UL 1 "];

  assert.equal(new Set(same.map(normalizeProductName)).size, 1);
  assert.equal(normalizeProductName("Men's Jacket"), normalizeProductName("Mens Jacket"));
  assert.notEqual(normalizeProductName("Pouch"), normalizeProductName("Pouch+"));
  assert.notEqual(normalizeProductName("Bag -10"), normalizeProductName("Bag 10"));
  assert.notEqual(normalizeProductName("Dome 1.5P"), normalizeProductName("Dome 15P"));
  assert.equal(normalizeProductName("***"), "");
});

test("중복 묶기: 대표는 무게 → 변형 수 → 키 순서이고 입력 순서와 무관하다", () => {
  const products = [
    makeProduct("c", null, {variantCount: 9}),
    makeProduct("b", 1000),
    makeProduct("a", 1050, {variantCount: 1}),
    makeProduct("d", 1000, {variantCount: 3}),
  ];

  assert.deepEqual(findPairs(products), {a: "d", b: "d", c: "d"});
  assert.deepEqual(findPairs([...products].reverse()), {a: "d", b: "d", c: "d"});
  assert.deepEqual(findPairs([makeProduct("y", 10), makeProduct("x", 10)]), {y: "x"});
});

test("중복 묶기: 무게가 크게 다르면 따로 둔다", () => {
  assert.deepEqual(findPairs([makeProduct("part", 170), makeProduct("body", 1790)]), {});
  // 겹치는 범위와 10% 이내만 같은 제품.
  assert.deepEqual(findPairs([makeProduct("a", [100, 200]), makeProduct("b", [180, 300])]), {b: "a"});
  assert.deepEqual(findPairs([makeProduct("a", 100), makeProduct("b", 110)]), {b: "a"});
  assert.deepEqual(findPairs([makeProduct("a", 100), makeProduct("b", 111)]), {});
  // 이웃끼리만 가까운 것이 이어져 한 묶음이 되지 않는다.
  assert.deepEqual(
      findPairs([makeProduct("a", 100), makeProduct("b", 109), makeProduct("c", 118)]), {b: "a"});
  // 무게를 모르면 묶음이 하나일 때만 넣는다.
  assert.deepEqual(findPairs([
    makeProduct("part", 170), makeProduct("body", 1790), makeProduct("unknown", null)]), {});
  assert.deepEqual(findPairs([makeProduct("a", null), makeProduct("b", null)]), {b: "a"});
});

test("중복 묶기: 브랜드나 이름이 다르거나 없으면 묶지 않는다", () => {
  assert.deepEqual(findPairs([makeProduct("a", 100), makeProduct("b", 100, {brandKey: "msr"})]), {});
  assert.deepEqual(findPairs([
    makeProduct("a", 100, {brandKey: ""}), makeProduct("b", 100, {brandKey: ""})]), {});
  assert.deepEqual(findPairs([
    makeProduct("a", 100, {names: {en: "-"}}), makeProduct("b", 100, {names: {en: "-"}})]), {});
});

test("요약: 제품·대표·브랜드·색인 언어, 별칭 브랜드를 합친다", () => {
  const summary = build(toDocs([
    makeGear({groupId: "arcteryx_rho", company: "arcteryx", companyKorean: "아크테릭스", name: "Rho", nameKorean: "로"}),
    makeGear({groupId: "rho2", company: "Arc'teryx", companyKorean: "아크테릭스", name: "RHO", nameKorean: "로"}),
    makeGear({groupId: "beta", company: "arcteryx", companyKorean: "아크테릭스", name: "Beta", weight: 0}),
    makeGear({groupId: "custom", isCustom: true}),
    makeGear({groupId: "t", company: "Test"}),
    makeGear({weight: 460, nameJapanese: "ホーネット 2P"}),
    makeGear({weight: 420}),
    makeGear({groupId: "", name: "", weight: "1.2kg", company: ""}),
  ]));

  assert.equal(summary.generatedAt, GENERATED_AT);
  assert.deepEqual(summary.brands.map((brand) => [brand.key, brand.companyKorean, brand.productCount, brand.languages]), [
    ["arcteryx", "아크테릭스", 2, ["ko", "en"]],
    ["nemo", "니모", 1, ["ko", "en", "ja"]],
  ]);
  assert.deepEqual(summary.products.map(({key, weight, languages, canonicalKey}) =>
    [key, weight && [weight.min, weight.max], languages, canonicalKey]), [
    ["arcteryx_rho", [1180, 1180], ["ko", "en"], undefined],
    ["beta", null, [], undefined],
    ["d7", null, [], undefined],
    ["nemo_hornet", [420, 460], ["ko", "en", "ja"], undefined],
    ["rho2", [1180, 1180], ["ko", "en"], "arcteryx_rho"],
  ]);
  assert.doesNotMatch(JSON.stringify(summary), /SECRET|http/);
});

test("요약: 오타 브랜드를 합쳐 중복 제품도 하나로 묶는다", () => {
  const summary = build(toDocs([
    makeGear({groupId: "a", company: "western-mountaineering", name: "UltraLite"}),
    makeGear({groupId: "b", company: "westen-mountaineering", name: "UltraLite"}),
    makeGear({groupId: "c", company: "westen-mountaineering", name: "MegaLite"}),
  ]));

  assert.deepEqual(summary.brands.map(({key, productCount}) => [key, productCount]),
      [["western-mountaineering", 2]]);
  assert.equal(summary.products.find(({key}) => key === "b").canonicalKey, "a");
});

test("요약: 생략한 이름을 읽을 때 채운다", () => {
  const read = (overrides) =>
    parseCatalog(JSON.stringify(build(toDocs([makeGear(overrides)])))).products[0].names;

  assert.deepEqual(read({nameJapanese: "ホーネット 2P"}),
      {ko: "호넷 2P", en: "Hornet 2P", ja: "ホーネット 2P"});
  assert.deepEqual(read({}), {ko: "호넷 2P", en: "Hornet 2P", ja: "Hornet 2P"});
  assert.deepEqual(read({nameKorean: ""}), {ko: "Hornet 2P", en: "Hornet 2P", ja: "Hornet 2P"});
  assert.throws(() => parseCatalog(JSON.stringify({version: 99, products: [], brands: []})));
});

test("요약: 제품마다 앞 60개 변형만 본다", () => {
  const gears = [
    ...Array.from({length: 60}, () => makeGear({weight: 0})),
    makeGear({weight: 500}),
  ];

  assert.deepEqual(build(toDocs(gears)).products[0].languages, []);
});

test("스캔·저장: 페이지를 나눠 읽어 gzip 으로 저장하고, 빈 결과는 저장하지 않는다", async () => {
  const pages = [toDocs([makeGear({weight: 0})]), toDocs([makeGear()])];
  const cursors = [];
  const saved = [];
  const readPage = async (cursor) => {
    cursors.push(cursor);

    return {documents: pages[cursors.length - 1], nextCursor: cursors.length === 1 ? "d0" : null};
  };
  const file = {save: async (...args) => saved.push(args)};
  const result = await writeCatalogSnapshot({readPage, file, now: () => new Date(GENERATED_AT)});

  assert.deepEqual(cursors, [null, "d0"]);
  assert.equal(result.productCount, 1);

  const [compressed, options] = saved[0];
  const catalog = parseCatalog(gunzipSync(compressed).toString("utf8"));

  assert.equal(catalog.generatedAt, GENERATED_AT);
  assert.deepEqual(catalog.productsByKey.get("nemo_hornet").languages, ["ko", "en"]);
  assert.equal(options.contentEncoding, undefined);
  assert.equal(options.public, undefined);
  // 배포된 Storage 규칙이 클라이언트에 닫아 둔 접두다.
  assert.match(CATALOG_FILE_PATH, /^bags\/_seo\//);

  const emptyPage = async () => ({documents: [], nextCursor: null});

  await assert.rejects(writeCatalogSnapshot({readPage: emptyPage, file}));
  assert.equal(saved.length, 1);
  assert.deepEqual((await scanCatalog(emptyPage, GENERATED_AT)).products, []);
});

test("스캔·저장: 한 번의 스캔으로 검색 파일도 만들고, 웹 요약은 달라지지 않는다", async () => {
  const documents = toDocs([
    makeGear({specs: {capacity: 2}, createDate: 7}),
    makeGear({groupId: "b", name: "Other", specs: {capacity: 3}, createDate: 8}),
  ]);
  const save = async (searchWriter) => {
    const saved = [];

    await writeCatalogSnapshot({
      readPage: async () => ({documents, nextCursor: null}),
      file: {save: async (content) => saved.push(gunzipSync(content).toString("utf8"))},
      searchWriter,
      now: () => new Date(GENERATED_AT),
    });

    return saved;
  };
  const added = [];
  const saves = [];
  const withSearch = await save({
    add: (document) => added.push(document),
    save: async (generatedAt) => saves.push(generatedAt),
  });

  assert.deepEqual(withSearch, await save());
  assert.deepEqual(withSearch, [JSON.stringify(build(toDocs([
    makeGear(), makeGear({groupId: "b", name: "Other"})])))]);
  assert.deepEqual(added, documents);
  assert.deepEqual(saves, [GENERATED_AT]);
});

test("스캔·저장: 한쪽 저장이 실패해도 다른 쪽은 저장하고, 끝에 던진다", async () => {
  const run = (isSummaryBroken, isSearchBroken) => {
    const saved = [];
    const save = (name, isBroken) => async () => {
      if (isBroken) {
        throw new Error(`${name} failed`);
      }

      saved.push(name);
    };

    return {saved, promise: writeCatalogSnapshot({
      readPage: async () => ({documents: toDocs([makeGear()]), nextCursor: null}),
      file: {save: save("summary", isSummaryBroken)},
      searchWriter: {add: () => {}, save: save("search", isSearchBroken)},
    })};
  };
  const brokenSummary = run(true, false);
  const brokenSearch = run(false, true);
  const broken = run(true, true);

  await Promise.all([
    assert.rejects(brokenSummary.promise, /summary failed/),
    assert.rejects(brokenSearch.promise, /search failed/),
    assert.rejects(broken.promise, /summary failed; search failed/),
  ]);
  assert.deepEqual([brokenSummary.saved, brokenSearch.saved, broken.saved], [["search"], ["summary"], []]);
});

test("스캔·저장: 검색 쪽 add 가 던져도 웹 요약은 저장하고, 검색 파일은 저장하지 않는다", async () => {
  const saved = [];

  await assert.rejects(writeCatalogSnapshot({
    readPage: async () => ({documents: toDocs([makeGear(), makeGear()]), nextCursor: null}),
    file: {save: async () => saved.push("summary")},
    searchWriter: {
      add: () => {
        throw new Error("bad gear");
      },
      save: async () => saved.push("search"),
    },
  }), /bad gear/);
  assert.deepEqual(saved, ["summary"]);
});
