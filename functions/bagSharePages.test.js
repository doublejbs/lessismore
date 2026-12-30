import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {runInNewContext} from "node:vm";

import {buildMinimalTemplate} from "./campSpotPages.js";
import {GearLanguage} from "./gearKeys.js";
import {
  formatCategoryWeight,
  formatDateRange,
  formatGrams,
  formatKilograms,
  formatOunces,
  formatPoundOunces,
  formatPreviewWeight,
  readDay,
  readOptionalWeight,
  resolveLanguage,
  resolveUnit,
} from "./bagSharePageText.js";
import {
  BAG_SHARE_CACHE_CONTROL,
  buildBagShareMeta,
  buildBagView,
  createBagShareHandler,
  createSharedBagReader,
  fixAnalyticsTitle,
  parseBagShareId,
  renderBagBody,
} from "./bagSharePages.js";

const {KOREAN, ENGLISH, JAPANESE} = GearLanguage;
const WEB = "https://lessismore-7e070.web.app";
const BAG_ID = "sampleBagId1";
const OWNER_ID = "ownerUid123";

const TEMPLATE = `<!doctype html>
<html lang="ko">
  <head>
    <meta charset="UTF-8" />
    <title>USELESS</title>
    <meta name="description" content="old" />
    <meta name="robots" content="index, follow" />
    <meta property="og:title" content="USELESS" />
    <meta property="og:image" content="${WEB}/og-image.png" />
    <script type="module" crossorigin src="/assets/index-abc.js"></script>
    <link rel="modulepreload" crossorigin href="/assets/vendor.js">
  </head>
  <body>
    <div id="root"></div>
  </body>
</html>
`;

const GEARS = [
  {name: "Zpacks Duplex", nameKorean: "듀플렉스", nameJapanese: "デュプレックス",
    company: "zpacks", companyKorean: "지팩스", weight: "539", category: "tent",
    color: "Olive", colorKorean: "올리브"},
  {name: "Windrider", company: "hmg", weight: 907, category: "backpack", color: "White"},
  {name: "Alpinlite", company: "western-mountaineering", weight: 879,
    category: "sleeping_bag"},
  {name: "Pocket Rocket", company: "msr", weight: 73, category: "stove"},
];

const BAG = {
  name: "영알",
  weight: 4351,
  startDate: "2026-11-13T15:00:00.000Z",
  endDate: "2026-11-14T15:00:00.000Z",
  gears: GEARS,
};

const createResponse = () => {
  const response = {headers: {}, statusCode: null, body: null};

  response.set = (key, value) => {
    response.headers[key] = value;

    return response;
  };
  response.status = (status) => {
    response.statusCode = status;

    return response;
  };
  response.send = (body) => {
    response.body = body;

    return response;
  };

  return response;
};

const request = async ({
  bag = BAG, path = `/bag-share/${BAG_ID}`, query = {}, language, method = "GET",
  template = TEMPLATE, readSharedBag = async () => bag,
} = {}) => {
  const handler = createBagShareHandler({readTemplate: async () => template, readSharedBag});
  const headers = language === undefined ? {} : {"accept-language": language};
  const response = createResponse();

  await handler({method, path, query, headers}, response);

  return response;
};

// getAll·fieldMask 만 흉내 내는 Firestore. 읽은 경로와 필드를 남긴다.
const createFirestore = (documents) => {
  const calls = [];
  const toDocument = (path) => ({
    path,
    collection: (name) => toCollection(`${path}/${name}`),
  });
  const toCollection = (path) => ({doc: (id) => toDocument(`${path}/${id}`)});

  return {
    calls,
    collection: toCollection,
    getAll: async (...args) => {
      const {fieldMask} = args.pop();

      calls.push({paths: args.map(({path}) => path), fieldMask});

      return args.map(({path}) => {
        const data = documents[path];

        return {
          exists: data !== undefined,
          data: () => data && Object.keys(data)
              .filter((key) => fieldMask.includes(key))
              .reduce((picked, key) => ({...picked, [key]: data[key]}), {}),
        };
      });
    },
  };
};

const createReader = (documents, overrides = {}, options = {}) => {
  const firestore = {...createFirestore(documents), ...overrides};

  return {firestore, read: createSharedBagReader({getFirestore: () => firestore, ...options})};
};

const getBody = (html) => html.slice(html.indexOf("<div id=\"bag-share-static\""));

// --- 경로·언어·단위 ---

test("주소에서 배낭 id 를 읽고 형식이 다르면 null", () => {
  assert.equal(parseBagShareId("/bag-share/abc"), "abc");
  assert.equal(parseBagShareId("/bag-share/abc/?lang=en"), "abc");
  ["/bag-share", "/bag-share/", "/bag-share/a/b", "/bag-share/a%2Fb", "/bag-share/..",
    "/bag-share/__x__", "/bag-share/%E0%A4%A", "/bag-share/%3Cscript%3E", "/trips/abc", "",
  ].forEach((path) => assert.equal(parseBagShareId(path), null, path));
});

test("언어: ?lang 이 헤더를 이기고, 헤더는 q값 순, 없으면 한국어", () => {
  assert.equal(resolveLanguage("ja", "en-US,en;q=0.9"), JAPANESE);
  assert.equal(resolveLanguage("fr", "en-US"), ENGLISH);
  assert.equal(resolveLanguage(["en", "ja"], "ja"), JAPANESE);
  assert.equal(resolveLanguage(undefined, "en;q=0.5, ja;q=0.9, ko;q=0.1"), JAPANESE);
  assert.equal(resolveLanguage(undefined, "ko-KR,ko;q=0.9,en;q=0.8"), KOREAN);
  assert.equal(resolveLanguage(undefined, "fr-FR,fr;q=0.9,ja;q=0.5"), JAPANESE);
  assert.equal(resolveLanguage(undefined, "ko;q=0, de"), ENGLISH);
  assert.equal(resolveLanguage(undefined, "fr-FR,de;q=0.5"), ENGLISH);
  assert.equal(resolveLanguage(undefined, undefined), KOREAN);
  assert.equal(resolveLanguage(undefined, ""), KOREAN);
  assert.equal(resolveLanguage(undefined, "*"), KOREAN);
});

test("단위는 g·oz 만 받는다", () => {
  assert.equal(resolveUnit("g"), "g");
  assert.equal(resolveUnit("oz"), "oz");
  [undefined, "", "kg", "OZ", ["oz"], {a: "oz"}].forEach((value) =>
    assert.equal(resolveUnit(value), null));
});

// --- 무게 ---

test("무게 환산과 반올림 (kg·g 는 그대로)", () => {
  assert.equal(formatKilograms(4351), "4.35kg");
  assert.equal(formatKilograms(4500), "4.5kg");
  assert.equal(formatKilograms(4000), "4kg");
  assert.equal(formatKilograms(0), "0kg");
  assert.equal(formatGrams(1250), "1250g");
  assert.equal(formatPreviewWeight(1234, KOREAN), "1.2kg");
  assert.equal(formatPreviewWeight(1234, ENGLISH), "1.2 kg");
  assert.equal(formatPreviewWeight(40, KOREAN), "40g");
});

test("총 무게는 파운드 + 온스 정수, 온스는 한 번만 반올림한다", () => {
  assert.equal(formatPoundOunces(4351), "9 lb 9 oz");
  assert.equal(formatPoundOunces(4437), "9 lb 13 oz");
  assert.equal(formatPoundOunces(907), "2 lb");
  assert.equal(formatPoundOunces(454), "1 lb");
  assert.equal(formatPoundOunces(453), "1 lb");
  assert.equal(formatPoundOunces(1), "<1 oz");
  assert.equal(formatPoundOunces(10), "<1 oz");
  assert.equal(formatPoundOunces(0), "0 oz");
  assert.equal(formatPoundOunces(240), "8 oz");
});

test("장비 무게는 온스 소수 첫째 자리, 1 lb 부터 파운드 + 온스", () => {
  assert.equal(formatOunces(450), "15.9 oz");
  assert.equal(formatOunces(652), "1 lb 7 oz");
  assert.equal(formatOunces(639), "1 lb 6.5 oz");
  assert.equal(formatOunces(539), "1 lb 3 oz");
  assert.equal(formatOunces(1200), "2 lb 10.3 oz");
  assert.equal(formatOunces(453), "1 lb");
  assert.equal(formatOunces(85), "3 oz");
  assert.equal(formatOunces(0), "0 oz");
  assert.equal(formatOunces(0.01), "<0.1 oz");
});

test("온스가 16 으로 찍히지 않는다 (0..20000g 전부)", () => {
  const isSixteen = (text) => /\b16(\.0)? oz\b/.test(text);

  for (let grams = 0; grams <= 20000; grams += 1) {
    const item = formatOunces(grams);
    const total = formatPoundOunces(grams);

    assert.equal(isSixteen(item), false, `item ${grams}g → ${item}`);
    assert.equal(isSixteen(total), false, `total ${grams}g → ${total}`);
  }
});

test("무게가 없거나 숫자가 아니면 null, 0 은 0", () => {
  assert.equal(readOptionalWeight("1,250"), 1250);
  assert.equal(readOptionalWeight(" 652g "), 652);
  assert.equal(readOptionalWeight(0), 0);
  assert.equal(readOptionalWeight("0"), 0);
  [undefined, null, "", " ", "abc", "-5", -5, NaN, Infinity, {}].forEach((value) =>
    assert.equal(readOptionalWeight(value), null, String(value)));
});

// --- 날짜 ---

test("저장된 날짜를 여러 형식에서 읽는다", () => {
  const day = {year: 2026, month: 11, day: 14};
  const milliseconds = Date.parse("2026-11-13T15:00:00.000Z");

  ["2026-11-13T15:00:00.000Z", "2026-11-14T00:00:00+09:00", "2026-11-14T14:59:59Z",
    "2026-11-14T00:00:00", "2026-11-14", "2026.11.14", "2026/11/14",
    milliseconds, new Date(milliseconds), {toMillis: () => milliseconds},
  ].forEach((value) => assert.deepEqual(readDay(value), day, String(value)));

  assert.deepEqual(readDay("2026-11-13T14:59:59.999Z"), {year: 2026, month: 11, day: 13});

  [undefined, null, "", "abc", "2026-02-30", "2026-13-01T00:00:00Z", "Invalid Date",
    NaN, new Date(NaN), {}, true,
  ].forEach((value) => assert.equal(readDay(value), null, String(value)));
});

test("정시는 고른 현지 자정으로, 그 밖은 서울 날짜로 읽는다", () => {
  const getText = (value) => formatDateRange(value, value, KOREAN);

  assert.equal(getText("2026-11-13T15:00:00.000Z"), "2026.11.14"); // 서울 자정
  assert.equal(getText("2026-12-28T13:00:00.000Z"), "2026.12.29"); // 시드니 자정
  assert.equal(getText("2026-12-29T08:00:00.000Z"), "2026.12.29"); // 로스앤젤레스 자정
  assert.equal(getText("2026-12-28T13:20:31.123Z"), "2026.12.28"); // 서울 22시 20분
  assert.equal(getText("2026-12-28T15:20:31.123Z"), "2026.12.29"); // 서울 0시 20분
  assert.equal(getText("2026-12-28T13:00:00.001Z"), "2026.12.28");
  assert.equal(getText("2026-12-29"), "2026.12.29");
});

test("날짜 표기는 언어를 따르고 하루면 하나만", () => {
  const [start, end] = ["2026-09-11T15:00:00.000Z", "2026-09-12T15:00:00.000Z"];

  assert.equal(formatDateRange(start, end, KOREAN), "2026.09.12 ~ 2026.09.13");
  assert.equal(formatDateRange(start, end, ENGLISH), "Sep 12, 2026 – Sep 13, 2026");
  assert.equal(formatDateRange(start, end, JAPANESE), "2026/09/12～2026/09/13");
  assert.equal(formatDateRange(start, start, KOREAN), "2026.09.12");
  assert.equal(formatDateRange(start, undefined, ENGLISH), "Sep 12, 2026");
  assert.equal(formatDateRange(undefined, "x", KOREAN), "");
});

// --- 화면 값 ---

test("카테고리는 앱 칩 순서, 구성은 핵심 장비로 묶어 무거운 순", () => {
  const view = buildBagView({...BAG, gears: [
    ...GEARS, {name: "Chair", weight: 2325, category: "chair"}, {name: "?", category: "new"},
  ]}, KOREAN);

  assert.deepEqual(view.groups.map(({key}) => key),
      ["backpack", "tent", "sleeping_bag", "cooking", "furniture", "etc"]);
  assert.deepEqual(
      view.breakdown.map(({label, percentage, color}) => [label, Math.round(percentage), color]),
      [["핵심 장비", 49, "#4A90E2"], ["가구", 49, "#50C878"],
        ["조리", 2, "#FFD700"], ["기타", 0, "#FF6B6B"]]);
});

test("묶음 안은 보이는 이름순", () => {
  const gears = ["다", "가", "나"].map((name) => ({name, category: "food"}));

  assert.deepEqual(buildBagView({gears}, KOREAN).groups[0].rows.map(({name}) => name),
      ["가", "나", "다"]);
});

test("총 무게는 저장값, 읽을 수 없으면 장비 합", () => {
  assert.equal(buildBagView({...BAG, weight: "4351"}, KOREAN).totalWeight, 4351);
  assert.equal(buildBagView({...BAG, weight: undefined}, KOREAN).totalWeight, 2398);
  assert.equal(buildBagView({...BAG, weight: "NaN"}, KOREAN).totalWeight, 2398);
});

test("미리보기 제목·설명·주소", () => {
  const getMeta = (bag, language) => buildBagShareMeta(BAG_ID, buildBagView(bag, language), language);

  assert.deepEqual(getMeta(BAG, KOREAN), {
    title: "영알 · 4.35kg",
    description: "장비 4개 · 배낭 0.9kg · 침낭 0.9kg · 텐트 0.5kg",
    url: `${WEB}/bag-share/${BAG_ID}`,
    robots: "noindex, follow",
  });
  assert.equal(getMeta(BAG, ENGLISH).title, "영알 · 4.35 kg (9 lb 9 oz)");
  assert.equal(getMeta(BAG, ENGLISH).description,
      "4 items · Backpack 0.9 kg · Sleeping bag 0.9 kg · Tent 0.5 kg");
  assert.equal(getMeta(BAG, JAPANESE).title, "영알 · 4.35kg");
  assert.equal(getMeta({...BAG, name: " "}, KOREAN).title, "배낭 · 4.35kg");
  assert.equal(getMeta({...BAG, name: null}, ENGLISH).title, "Pack · 4.35 kg (9 lb 9 oz)");
  assert.equal(getMeta({...BAG, name: undefined}, JAPANESE).title, "バックパック · 4.35kg");
});

test("영어·일본어에서는 한글이 든 색상을 뺀다", () => {
  const getColor = (gear, language) => buildBagView({gears: [gear]}, language).groups[0].rows[0].color;
  const gear = {name: "Pad", color: "와비 사비"};

  assert.equal(getColor(gear, KOREAN), "와비 사비");
  assert.equal(getColor(gear, ENGLISH), "");
  assert.equal(getColor(gear, JAPANESE), "");
  assert.equal(getColor({...gear, color: "Black / 블랙"}, ENGLISH), "");
  assert.equal(getColor({...gear, color: "Olive", colorKorean: "올리브"}, ENGLISH), "Olive");
});

// --- 기본 무게(BS-9) ---

const ROLE_GEARS = {
  tentId: {name: "Tent", weight: 1200, category: "tent"},
  jacketId: {name: "Jacket", weight: "300", category: "clothing", color: "Black"},
  foodId: {name: "Food", weight: 500, category: "food"},
};

const createRoleReader = (gearRoles, {weight = 2000, gears = Object.keys(ROLE_GEARS)} = {}) => {
  const documents = {[`bag/${BAG_ID}`]: {name: "Trip", weight, shared: true, userId: OWNER_ID,
    gears, ...(gearRoles === undefined ? {} : {gearRoles})}};

  Object.entries(ROLE_GEARS).forEach(([id, gear]) => {
    documents[`users/${OWNER_ID}/gears/${id}`] = gear;
  });

  return createReader(documents).read;
};

const readRoleWeights = async (gearRoles, options) => {
  const view = buildBagView(await createRoleReader(gearRoles, options)(BAG_ID), KOREAN);

  return [view.totalWeight, view.baseWeight, view.wornWeight, view.consumableWeight];
};

// 한 단위만 남기고 태그를 뺀 글.
const readText = (html, isOunce = false) => html
    .replace(new RegExp(`<span class="bs-num ${isOunce ? "bs-g" : "bs-oz"}">[^<]*</span>`, "g"), "")
    .replace(/<[^>]*>/g, "");

// 태그를 뺀 기본 무게 줄. isOunce 면 lb·oz, 아니면 kg·g 만 남긴다. 줄이 없으면 null.
const getRoleLine = (html, isOunce = false) => {
  const match = /<p class="bs-roles">(.*?)<\/p>/.exec(getBody(html));

  return match && readText(match[1], isOunce);
};

test("기본 무게는 총 무게에서 착용과 소모품을 뺀 값", async () => {
  assert.deepEqual(await readRoleWeights({jacketId: "worn"}), [2000, 1200, 300, 500]);
  assert.deepEqual(await readRoleWeights({jacketId: "worn", foodId: "worn"}), [2000, 1200, 800, 0]);
});

test("역할이 없으면 음식만 소모품이고, carried 로 끌 수 있다", async () => {
  assert.deepEqual(await readRoleWeights(undefined), [2000, 1500, 0, 500]);
  assert.deepEqual(await readRoleWeights({foodId: "carried"}), [2000, 2000, 0, 0]);
});

test("이상한 gearRoles 는 기본값으로 읽는다", async () => {
  const values = [null, "worn", 3, true, ["worn"], {}, {jacketId: "WORN", foodId: null},
    {jacketId: {worn: true}, foodId: ["worn"]}, {unknownId: "worn"},
    JSON.parse(`{"__proto__": {"jacketId": "worn"}, "constructor": "worn"}`),
    Object.create({jacketId: "worn"})];

  for (const value of values) {
    assert.deepEqual(await readRoleWeights(value), [2000, 1500, 0, 500], JSON.stringify(value));
  }

  assert.deepEqual(await readRoleWeights({}, {gears: ["constructor", "toString", "tentId"]}),
      [2000, 2000, 0, 0]);
});

test("삭제된 장비가 섞여도 역할이 다른 장비로 밀리지 않는다", async () => {
  const gears = ["gone1", "tentId", "gone2", "jacketId", "foodId"];
  const roles = {gone1: "worn", gone2: "consumable", jacketId: "worn"};

  assert.deepEqual(await readRoleWeights(roles, {gears}), [2000, 1200, 300, 500]);
});

test("기본 무게는 화면의 총 무게를 따르고 음수가 되지 않는다", async () => {
  const roles = {jacketId: "worn"};

  assert.deepEqual(await readRoleWeights(roles, {weight: 2400}), [2400, 1600, 300, 500]);
  assert.deepEqual(await readRoleWeights(roles, {weight: "NaN"}), [2000, 1200, 300, 500]);
  assert.deepEqual(await readRoleWeights(roles, {weight: 600}), [600, 0, 300, 500]);
});

test("소수 무게를 빼고 남은 오차를 무게로 보지 않는다", () => {
  const gears = [0.3, 0.2, 0.1].map((weight) => ({name: "x", weight, category: "food"}));

  assert.equal(buildBagView({weight: 0.6000000000000001, gears}, KOREAN).baseWeight, 0);
});

test("기본 무게 줄과 장비 메타는 언어와 단위를 따른다", async () => {
  const readSharedBag = createRoleReader({jacketId: "worn"});
  const expected = {
    ko: ["기본 무게 1.2kg · 착용 0.3kg · 소모품 0.5kg",
      "기본 무게 2 lb 10 oz · 착용 11 oz · 소모품 1 lb 2 oz", "착용", "소모품", "핵심 장비"],
    en: ["Base weight 1.2kg · Worn 0.3kg · Consumables 0.5kg",
      "Base weight 2 lb 10 oz · Worn 11 oz · Consumables 1 lb 2 oz",
      "Worn", "Consumable", "Big 3"],
    ja: ["ベースウェイト 1.2kg · 着用 0.3kg · 消耗品 0.5kg",
      "ベースウェイト 2 lb 10 oz · 着用 11 oz · 消耗品 1 lb 2 oz", "着用", "消耗品", "主要装備"],
  };

  for (const [language, texts] of Object.entries(expected)) {
    const [grams, ounces, worn, consumable, core] = texts;
    const {body} = await request({language, readSharedBag});

    assert.equal(getRoleLine(body), grams);
    assert.equal(getRoleLine(body, true), ounces);
    assert.ok(body.includes(`>10.6 oz</span> · Black · <span class="bs-role">${worn}</span></p>`), worn);
    assert.ok(body.includes(`>1 lb 1.6 oz</span> · <span class="bs-role">${consumable}</span></p>`), consumable);
    assert.ok(body.includes(`>${core}</span>`), core);
    assert.ok(body.includes(">60%</span>"));
    assert.doesNotMatch(getBody(body), /tentId|jacketId|foodId/);
  }
});

test("값이 0인 조각은 빼고, 둘 다 0이면 줄이 없다", async () => {
  const getLine = async (roles) =>
    getRoleLine((await request({readSharedBag: createRoleReader(roles)})).body);

  assert.equal(await getLine(undefined), "기본 무게 1.5kg · 소모품 0.5kg");
  assert.equal(await getLine({jacketId: "worn", foodId: "carried"}), "기본 무게 1.7kg · 착용 0.3kg");
  assert.equal(await getLine({foodId: "carried"}), null);
  assert.equal(getRoleLine((await request({bag: {...BAG, gears: []}})).body), null);
});

test("링크 미리보기에는 기본 무게가 없다", async () => {
  const {body} = await request({readSharedBag: createRoleReader({jacketId: "worn"})});

  assert.match(body, /<title>Trip · 2kg<\/title>/);
  assert.doesNotMatch(body.slice(0, body.indexOf("</head>")).replace(/<style[\s\S]*?<\/style>/g, ""),
      /기본 무게|착용|소모품/);
});

// --- 무게 구성표(BS-5) ---

const BREAKDOWN_GEARS = [["mat", 520], ["sleeping_bag", 820], ["tent", 1140], ["backpack", 600],
  ["furniture", 680], ["clothing", 369], ["cooking", 175], ["electronic", 150], ["lantern", 73],
].map(([category, weight]) => ({name: `gear-${category}`, category, weight}));

const renderBreakdownBody = (gears, language = KOREAN) =>
  renderBagBody(buildBagView({name: "굴업도", gears}, language), language);

const readBreakdown = (body, isOunce = false) => {
  const match = /<ul class="bs-legend"[^>]*>(.*?)<\/ul>/.exec(body);

  return match && [...match[1].matchAll(/<li>(.*?)<\/li>/g)].map(([, row]) => readText(row, isOunce));
};

const readGroupTitles = (body, isOunce = false) =>
  [...body.matchAll(/<h3 class="bs-group-title">(.*?)<\/h3>/g)]
      .map(([, title]) => readText(title, isOunce));

test("카테고리 무게는 1kg 부터 kg, 그 아래는 g", () => {
  assert.equal(formatCategoryWeight(3080), "3.08kg");
  assert.equal(formatCategoryWeight(1000), "1kg");
  assert.equal(formatCategoryWeight(999), "999g");
  assert.equal(formatCategoryWeight(999.999), "1kg");
  assert.equal(formatCategoryWeight(0.1 + 0.2), "0.3g");
  assert.equal(formatCategoryWeight(1234.5678), "1.23kg");
  assert.equal(formatCategoryWeight(0), "0g");
});

test("구성표는 카테고리마다 이름·무게·비중, 핵심 장비 아래에 구성을 적는다", () => {
  const body = renderBreakdownBody(BREAKDOWN_GEARS);

  assert.deepEqual(readBreakdown(body), [
    "핵심 장비 3.08kg 68%배낭 600g · 텐트 1.14kg · 침낭 820g · 매트 520g",
    "가구 680g 15%", "의류 369g 8%", "조리 175g 4%", "전자기기 150g 3%", "랜턴 73g 2%",
  ]);
  assert.match(body, /<ul class="bs-legend" role="list" aria-label="카테고리별 무게">/);

  const total = buildBagView({gears: BREAKDOWN_GEARS}, KOREAN).breakdown
      .reduce((sum, {weight}) => sum + weight, 0);

  assert.equal(total, 4527);
});

test("구성표는 언어와 단위를 따른다", () => {
  const english = renderBreakdownBody(BREAKDOWN_GEARS, ENGLISH);
  const japanese = renderBreakdownBody(BREAKDOWN_GEARS, JAPANESE);

  assert.equal(readBreakdown(english)[0],
      "Big 3 3.08kg 68%Backpack 600g · Tent 1.14kg · Sleeping bag 820g · Sleeping pad 520g");
  assert.equal(readBreakdown(english, true)[0], "Big 3 6 lb 13 oz 68%" +
    "Backpack 1 lb 5 oz · Tent 2 lb 8 oz · Sleeping bag 1 lb 13 oz · Sleeping pad 1 lb 2 oz");
  assert.equal(readBreakdown(english, true)[1], "Furniture 1 lb 8 oz 15%");
  assert.match(english, /aria-label="Weight by category"/);
  assert.match(readBreakdown(japanese)[0], /^主要装備 3\.08kg 68%/);
  assert.match(japanese, /aria-label="カテゴリー別の重量"/);
});

test("핵심 장비는 담긴 것만 적고, 넷 다 없으면 행이 없다", () => {
  const pick = (...categories) =>
    BREAKDOWN_GEARS.filter(({category}) => categories.includes(category));

  assert.deepEqual(readBreakdown(renderBreakdownBody(pick("tent", "furniture"))),
      ["핵심 장비 1.14kg 63%텐트 1.14kg", "가구 680g 37%"]);
  assert.deepEqual(readBreakdown(renderBreakdownBody(pick("furniture"))), ["가구 680g 100%"]);
});

test("무게가 0인 카테고리는 0 으로 적고, 하나도 모르면 막대와 표가 없다", () => {
  const unknown = [{name: "텐트", category: "tent"}, {name: "수저", category: "cooking", weight: 0}];
  const body = renderBreakdownBody([...unknown, {name: "의자", category: "furniture", weight: 500}]);

  assert.deepEqual(readBreakdown(body), ["가구 500g 100%", "핵심 장비 0g 0%텐트 0g", "조리 0g 0%"]);
  assert.equal(readBreakdown(body, true)[2], "조리 0 oz 0%");
  assert.equal(/<div class="bs-bar"[^>]*>(.*?)<\/div>/.exec(body)[1].split("<span").length - 1, 1);
  assert.doesNotMatch(renderBreakdownBody(unknown), /class="bs-(bar|legend)"/);
});

test("목록의 카테고리 제목에 소계를 붙이고 0이면 이름만, 칩은 이름만", () => {
  const body = renderBreakdownBody([
    BREAKDOWN_GEARS[2], {name: "폴", category: "tent", weight: 60.5}, {name: "컵", category: "cooking"},
  ]);

  assert.deepEqual(readGroupTitles(body), ["텐트 1.2kg", "조리"]);
  assert.deepEqual(readGroupTitles(body, true), ["텐트 2 lb 10 oz", "조리"]);
  assert.match(body, /<a href="#gear-tent"><span>텐트<\/span><\/a>/);
  assert.match(body, /<section class="bs-group" id="gear-tent">/);
});

// --- 장비 수량(BS-10) ---

const QUANTITY_GEARS = {
  sockId: {name: "Socks", weight: 60, category: "clothing", color: "Black"},
  gasId: {name: "Gas", weight: "370", category: "cooking"},
  padId: {name: "Pad", weight: 410, category: "mat"},
  tentId: {name: "Tent", weight: 1140, category: "tent"},
  strapId: {name: "Strap", category: "etc"},
};
const QUANTITIES = {sockId: 3, gasId: 2, padId: 2, strapId: 3};
const QUANTITY_ROLES = {sockId: "worn", gasId: "consumable"};

const createQuantityReader = (fields = {}) => {
  const documents = {[`bag/${BAG_ID}`]: {name: "Trip", weight: 2880, shared: true,
    userId: OWNER_ID, gears: Object.keys(QUANTITY_GEARS), ...fields}};

  Object.entries(QUANTITY_GEARS).forEach(([id, gear]) => {
    documents[`users/${OWNER_ID}/gears/${id}`] = gear;
  });

  return createReader(documents).read;
};

const readMetas = (body, isOunce = false) =>
  [...body.matchAll(/<p class="bs-meta">(.*?)<\/p>/g)].map(([, meta]) => readText(meta, isOunce));

test("총 무게 = 기본 + 착용 + 소모품 = 구성표 합 = 소계 합, 착용은 한 개만", async () => {
  const sum = (entries) => entries.reduce((total, {weight}) => total + weight, 0);
  const getView = async (fields) =>
    buildBagView(await createQuantityReader(fields)(BAG_ID), KOREAN);

  for (const weight of [2880, undefined]) {
    const view = await getView({gearQuantities: QUANTITIES, gearRoles: QUANTITY_ROLES, weight});

    assert.deepEqual([view.totalWeight, view.baseWeight, view.wornWeight, view.consumableWeight],
        [2880, 2080, 60, 740]);
    assert.equal(sum(view.breakdown), 2880);
    assert.equal(sum(view.groups), 2880);
    assert.equal(view.gearCount, 5);
  }

  const consumable = await getView({gearQuantities: QUANTITIES,
    gearRoles: {sockId: "consumable", gasId: "carried"}});

  assert.deepEqual([consumable.baseWeight, consumable.wornWeight, consumable.consumableWeight],
      [2700, 0, 180]);
});

test("수량은 세 언어와 두 단위로 적고 장비 N개는 종류 수다", async () => {
  const readSharedBag =
    createQuantityReader({gearQuantities: QUANTITIES, gearRoles: QUANTITY_ROLES});
  const expected = {
    ko: {count: "장비 5개", worn: "착용 1개", consumable: "소모품",
      core: "핵심 장비 1.96kg 68%텐트 1.14kg · 매트 ×2 820g",
      ounceCore: "핵심 장비 4 lb 5 oz 68%텐트 2 lb 8 oz · 매트 ×2 1 lb 13 oz"},
    en: {count: "5 items", worn: "1 worn", consumable: "Consumable",
      core: "Big 3 1.96kg 68%Tent 1.14kg · Sleeping pad ×2 820g",
      ounceCore: "Big 3 4 lb 5 oz 68%Tent 2 lb 8 oz · Sleeping pad ×2 1 lb 13 oz"},
    ja: {count: "ギア5個", worn: "着用1個", consumable: "消耗品",
      core: "主要装備 1.96kg 68%テント 1.14kg · マット ×2 820g",
      ounceCore: "主要装備 4 lb 5 oz 68%テント 2 lb 8 oz · マット ×2 1 lb 13 oz"},
  };

  for (const [language, {count, worn, consumable, core, ounceCore}] of Object.entries(expected)) {
    const {body} = await request({language, readSharedBag});

    assert.deepEqual(readMetas(body), ["1140g", "820g · 410g × 2",
      `740g · 370g × 2 · ${consumable}`, `180g · 60g × 3 · Black · ${worn}`, "×3"]);
    assert.deepEqual(readMetas(body, true), ["2 lb 8.2 oz", "1 lb 12.9 oz · 14.5 oz × 2",
      `1 lb 10.1 oz · 13.1 oz × 2 · ${consumable}`, `6.3 oz · 2.1 oz × 3 · Black · ${worn}`, "×3"]);
    assert.equal(readBreakdown(body)[0], core);
    assert.equal(readBreakdown(body, true)[0], ounceCore);
    assert.ok(body.includes(`>${count}</h2>`), count);
    assert.doesNotMatch(getBody(body), /sockId|gasId|padId|strapId/);
  }

  const {body} = await request({readSharedBag});

  assert.equal(getRoleLine(body), "기본 무게 2.08kg · 착용 0.06kg · 소모품 0.74kg");
  assert.deepEqual(readGroupTitles(body), ["텐트 1.14kg", "매트 820g", "조리 740g", "의류 180g", "기타"]);
  assert.match(body, /content="장비 5개 · 텐트 1\.1kg · 매트 0\.8kg · 조리 0\.7kg"/);
});

test("핵심 장비 구성의 수량은 그 묶음에 한 종류만 있을 때 적는다", () => {
  const pads = [{name: "A", category: "mat", weight: 400, quantity: 2}, {name: "B", category: "mat", weight: 100}];

  assert.deepEqual(readBreakdown(renderBreakdownBody(pads)), ["핵심 장비 900g 100%매트 900g"]);
  assert.deepEqual(readBreakdown(renderBreakdownBody(pads.slice(0, 1))),
      ["핵심 장비 800g 100%매트 ×2 800g"]);
});

test("구분 라벨은 글자가 커져도 라벨 안에서 줄을 바꾸지 않는다", async () => {
  const readSharedBag =
    createQuantityReader({gearQuantities: QUANTITIES, gearRoles: QUANTITY_ROLES});

  for (const [language, label] of [["ko", "착용 1개"], ["en", "1 worn"], ["ja", "着用1個"]]) {
    const {body} = await request({language, readSharedBag});

    assert.ok(body.includes(`<span class="bs-role">${label}</span></p>`), label);
    assert.match(body, /\.bs-role \{ white-space: nowrap; \}/);
  }
});

test("무게가 0인 장비는 2개 이상이면 수량만, 1개면 0g", () => {
  const getMetas = (quantity) =>
    readMetas(renderBreakdownBody([{name: "컵", category: "cooking", weight: 0, quantity}]));

  assert.deepEqual(getMetas(3), ["×3"]);
  assert.deepEqual(getMetas(1), ["0g"]);
});

test("핵심 장비 구성: 무게를 모르거나 0인 묶음은 2개 이상이면 수량만, 1개면 0g", () => {
  const tent = {name: "텐트", category: "tent", weight: 500};

  for (const weight of [undefined, 0]) {
    const getCore = (quantity, isOunce) => readBreakdown(renderBreakdownBody(
        [tent, {name: "매트", category: "mat", weight, quantity}]), isOunce)[0];

    assert.equal(getCore(2), "핵심 장비 500g 100%텐트 500g · 매트 ×2");
    assert.equal(getCore(2, true), "핵심 장비 1 lb 2 oz 100%텐트 1 lb 2 oz · 매트 ×2");
    assert.equal(getCore(1), "핵심 장비 500g 100%텐트 500g · 매트 0g");
  }
});

test("수량이 없거나 이상하면 지금과 같은 화면이다", async () => {
  const fields = {weight: 1980, gearRoles: QUANTITY_ROLES};
  const {body} = await request({readSharedBag: createQuantityReader(fields)});

  assert.doesNotMatch(getBody(body).replace(/<script>[\s\S]*?<\/script>/g, ""), /×|착용 1개/);
  assert.deepEqual(readMetas(body), ["1140g", "410g", "370g · 소모품", "60g · Black · 착용"]);

  const values = [null, 3, "sockId", [], {}, {goneId: 5}, {sockId: 1}, {sockId: 0, gasId: -2,
    padId: 1.5, tentId: 100, strapId: "3"}, Object.create({sockId: 3})];

  for (const gearQuantities of values) {
    const other = await request({readSharedBag: createQuantityReader({...fields, gearQuantities})});

    assert.equal(other.body, body, JSON.stringify(gearQuantities));
  }
});

// --- 지표 ---

// 페이지의 GA 인라인 스크립트를 실행해 dataLayer 에 쌓인 명령을 돌려준다.
const runAnalytics = (html) => {
  const scripts = html.match(/<script>[\s\S]*?<\/script>/g).filter((script) => script.includes("dataLayer"));
  const context = {location: {pathname: "/bag-share/b1"}};

  context.window = context;
  scripts.forEach((script) =>
    runInNewContext(script.replace(/^<script>|<\/script>$/g, ""), context));

  return JSON.parse(JSON.stringify(context.dataLayer.map((entry) => Array.from(entry))));
};

// dist/index.html 은 레포에 없으므로 그 원본인 index.html 을 쓴다(GA 구간은 빌드가 바꾸지 않는다).
const SITE_TEMPLATE = readFileSync(new URL("../index.html", import.meta.url), "utf8");

test("GA 에는 배낭 이름 대신 고정 제목을 보낸다", async () => {
  const [site, minimal] = await Promise.all([
    request({template: SITE_TEMPLATE}), request({template: null})]);

  [site, minimal].forEach(({body}) => {
    assert.match(body, /<title>영알 · 4\.35kg<\/title>/);
    assert.deepEqual(runAnalytics(body).slice(1), [
      ["set", {page_title: "bag-share"}],
      ["config", "G-NC0J0766BX", {page_title: "bag-share"}],
    ]);
  });
  assert.match(site.body, /ga-disable-G-NC0J0766BX/);
});

test("GA config 의 공백·따옴표가 달라도 바꾼다", () => {
  const html = fixAnalyticsTitle(`<script>gtag ( "config" ,\n "G-ABC123" );</script>`);

  assert.match(html, /gtag\('config', 'G-ABC123', \{page_title: 'bag-share'\}\);/);
});

test("모르는 꼴의 GA 코드는 뺀다", () => {
  const tag = `<script async src="https://www.googletagmanager.com/gtag/js?id=G-X"></script>`;
  const other = `<script src="/other.js"></script>`;
  const known = `gtag('config', 'G-X');`;

  [`gtag('config', ID);`, `gtag('config', 'G-X', {debug: true});`, `${known} gtag('config', ID);`,
    `gtag('js', new Date());`,
  ].forEach((code) => assert.equal(
      fixAnalyticsTitle(`${tag}${other}<script>${code}</script>`), other, code));

  const minimal = buildMinimalTemplate().replace("gtag('config', ", "gtag('config', window.id || ");

  assert.doesNotMatch(fixAnalyticsTitle(minimal), /gtag|dataLayer/);
});

// --- 응답 ---

test("공유 배낭: 언어별 문구·이름·날짜", async () => {
  const korean = await request({language: "ko-KR"});

  assert.equal(korean.statusCode, 200);
  assert.match(korean.body, /<html lang="ko">/);
  assert.match(korean.body, /data-bag-share-state="ok"/);
  ["총 무게", "장비 4개", "2026.11.14 ~ 2026.11.15", "지팩스", "듀플렉스", " · 올리브", ">핵심 장비<", ">97%<",
  ].forEach((text) => assert.ok(korean.body.includes(text), text));

  const english = await request({language: "ko-KR", query: {lang: "en"}});

  assert.match(english.body, /<html lang="en">/);
  ["Total weight", "4 items", "Nov 14, 2026 – Nov 15, 2026", "Zpacks Duplex", " · Olive",
    "Hyperlite Mountain Gear", "영알",
  ].forEach((text) => assert.ok(english.body.includes(text), text));
  assert.doesNotMatch(english.body, /올리브|듀플렉스/);

  const japanese = await request({language: "ja"});

  ["総重量", "ギア4個", "2026/11/14～2026/11/15", "デュプレックス"].forEach((text) =>
    assert.ok(japanese.body.includes(text), text));
});

test("두 단위를 모두 그리고 처음에는 g 이 보인다", async () => {
  const {body} = await request();

  assert.match(body, /data-unit="g"/);
  assert.match(body, /bs-g">4\.35kg<\/span><span class="bs-num bs-oz">9 lb 9 oz</);
  assert.match(body, /bs-g">539g<\/span><span class="bs-num bs-oz">1 lb 3 oz</);
  assert.match((await request({query: {unit: "oz"}})).body, /data-unit="oz"/);
});

test("1 oz 미만 표기의 < 는 한 번만 이스케이프한다", () => {
  const body = renderBagBody(buildBagView({...BAG, weight: "10"}, ENGLISH), ENGLISH, "oz");

  assert.match(body, /bs-oz">&lt;1 oz</);
  assert.doesNotMatch(body, /&amp;lt;/);
});

test("언어 링크는 unit 을 유지하고 현재 언어를 표시한다", async () => {
  const {body} = await request({query: {lang: "en", unit: "oz"}});

  assert.match(body, /href="\?lang=en&amp;unit=oz" hreflang="en" lang="en" aria-current="page"/);
  assert.match(body, /href="\?lang=ja&amp;unit=oz" hreflang="ja" lang="ja">/);
  assert.match((await request({query: {unit: "\"><script>"}})).body, /href="\?lang=ja" /);
});

test("모든 응답은 캐시하지 않고 noindex", async () => {
  const responses = await Promise.all([
    request(), request({bag: null}), request({method: "POST"}),
    request({readSharedBag: async () => {
      throw new Error("down");
    }}),
  ]);

  assert.deepEqual(responses.map(({statusCode}) => statusCode), [200, 404, 405, 503]);
  responses.forEach(({headers}) => {
    assert.equal(headers["Cache-Control"], "private, no-store");
    assert.equal(headers["Cache-Control"], BAG_SHARE_CACHE_CONTROL);
    assert.equal(headers["Vary"], "Accept-Language");
    assert.equal(headers["X-Robots-Tag"], "noindex, follow");
  });
  assert.equal(responses[2].headers["Allow"], "GET, HEAD");
  [0, 1, 3].forEach((index) => {
    assert.match(responses[index].body, /<meta name="robots" content="noindex, follow" \/>/);
    assert.equal(responses[index].headers["Content-Type"], "text/html; charset=utf-8");
  });
  assert.equal((await request({method: "HEAD"})).statusCode, 200);
});

test("앱 번들을 싣지 않고, 템플릿이 없으면 최소 HTML", async () => {
  assert.doesNotMatch((await request()).body, /type="module"|modulepreload|id="root"/);

  const {statusCode, body} = await request({template: null});

  assert.equal(statusCode, 200);
  assert.match(body, /듀플렉스/);
  assert.match(body, /og:image" content="[^"]*\/og-image\.png"/);
  assert.doesNotMatch(body, /logo\.JPG/);
});

test("없는 배낭·비공유·잘못된 id 는 같은 404 본문", async () => {
  const {read} = createReader({
    "bag/private": {...BAG, name: "비밀여행", shared: false, reviewShared: true, gears: ["g1"]},
    "bag/truthy": {...BAG, name: "비밀여행", shared: "true", gears: ["g1"]},
  });
  const responses = await Promise.all([
    "/bag-share/missing", "/bag-share/private", "/bag-share/truthy", "/bag-share/..",
    "/bag-share/a/b", "/bag-share/",
  ].map((path) => request({path, readSharedBag: read})));

  responses.forEach(({statusCode, body}) => {
    assert.equal(statusCode, 404);
    assert.equal(body, responses[0].body);
  });
  assert.match(responses[0].body, /data-bag-share-state="not-found"/);
  assert.doesNotMatch(responses[0].body, /비밀여행/);
});

test("읽기 실패는 503 과 다시 시도", async () => {
  const {statusCode, body} = await request({readSharedBag: async () => {
    throw new Error("unavailable");
  }});

  assert.equal(statusCode, 503);
  assert.match(body, /data-bag-share-state="error"/);
  assert.match(body, /다시 시도/);
  assert.doesNotMatch(body, /배낭을 찾을 수 없어요/);
});

test("사용자가 쓴 글은 모두 이스케이프한다", async () => {
  const attack = `</title><script>alert("1")</script>'$&`;
  const {body} = await request({bag: {...BAG, name: attack, gears: [
    {name: attack, company: attack, color: attack, colorKorean: attack, weight: 1, category: attack},
  ]}});

  assert.doesNotMatch(body, /<script>alert/);
  assert.equal(body.split("&lt;script&gt;alert(&quot;1&quot;)").length - 1 >= 6, true);
  assert.ok(body.includes("&#39;$&amp;"));
});

test("장비가 없으면 막대·칩 없이 안내한다", async () => {
  const body = getBody((await request({bag: {...BAG, weight: 0, gears: []}})).body);

  assert.match(body, /담긴 장비가 없어요/);
  assert.match(body, /장비 0개/);
  assert.doesNotMatch(body, /class="bs-(bar|legend|chips|group)"/);
});

test("무게·브랜드·날짜가 없으면 그 조각을 그리지 않는다", async () => {
  const body = getBody((await request({bag: {
    name: "이름", gears: [{name: "수건", category: "towel", color: "Blue"}, {category: "food"}],
  }})).body);

  assert.match(body, /<li><p class="bs-name">수건<\/p><p class="bs-meta">Blue<\/p><\/li>/);
  assert.match(body, /<li><p class="bs-name">이름 없는 장비<\/p><p class="bs-meta"><span class="bs-role">소모품<\/span><\/p><\/li>/);
  assert.doesNotMatch(body, /class="bs-(date|bar)"|NaN|undefined|null</);
  assert.match(body, />0kg</);
});

// --- 읽기 ---

test("표시 필드만 읽고 id·주인·사진이 HTML 에 없다", async () => {
  const {firestore, read} = createReader({
    [`bag/${BAG_ID}`]: {...BAG, shared: true, userId: OWNER_ID, memo: "비밀메모",
      gears: ["gearIdOne", "gearIdTwo", "gearIdOne", "gone", "", "a/b", 3]},
    [`users/${OWNER_ID}/gears/gearIdOne`]: {...GEARS[0], imageUrl: "https://img.test/p.jpg",
      memo: "장비메모", used: [BAG_ID]},
    [`users/${OWNER_ID}/gears/gearIdTwo`]: GEARS[1],
  });
  const {statusCode, body} = await request({readSharedBag: read});

  assert.equal(statusCode, 200);
  assert.match(body, /장비 2개/);
  assert.deepEqual(firestore.calls[1].paths, ["gearIdOne", "gearIdTwo", "gone"]
      .map((id) => `users/${OWNER_ID}/gears/${id}`));
  assert.deepEqual(firestore.calls[1].fieldMask, ["name", "nameKorean", "nameJapanese",
    "company", "companyKorean", "weight", "category", "color", "colorKorean"]);
  [OWNER_ID, "gearIdOne", "gearIdTwo", "gone\"", "img.test", "메모"].forEach((text) =>
    assert.ok(!body.includes(text), text));
});

test("공유하지 않은 배낭은 장비를 읽지 않는다", async () => {
  const {firestore, read} = createReader({
    "bag/b1": {shared: false, userId: OWNER_ID, gears: ["g1"]},
  });

  assert.equal(await read("b1"), null);
  assert.equal(firestore.calls.length, 1);
});

test("장비가 많아도 나눠서 모두 읽는다", async () => {
  const ids = Array.from({length: 230}, (_, index) => `g${index}`);
  const documents = {"bag/b1": {shared: true, userId: OWNER_ID, gears: ids}};

  ids.forEach((id) => {
    documents[`users/${OWNER_ID}/gears/${id}`] = {name: `장비 ${id}`, weight: 10, category: "etc"};
  });

  const {firestore, read} = createReader(documents);

  assert.equal((await read("b1")).gears.length, 230);
  assert.deepEqual(firestore.calls.slice(1).map(({paths}) => paths.length), [100, 100, 30]);

  const {body} = await request({path: "/bag-share/b1", readSharedBag: read});

  assert.match(body, /장비 230개/);
  assert.equal(getBody(body).split("class=\"bs-name\"").length - 1, 230);
});

test("읽기가 늦으면 실패로 끝낸다", async () => {
  const firestore = {...createFirestore({}), getAll: () => new Promise(() => {})};
  const read = createSharedBagReader({getFirestore: () => firestore, timeoutMs: 10});

  await assert.rejects(read("b1"), /timed out/);
});

// --- 카탈로그 이름 보충 ---

const ZOR = {name: "조르 숏/머미", company: "nemo", weight: 295, category: "mat", color: "네이비"};
const ZOR_CATALOG = {name: "Zor Short Mummy", nameKorean: "조르 숏/머미 ", color: "Navy",
  colorKorean: "네이비", company: "other", weight: 999, category: "tent"};

const createCatalogDocuments = (gear, catalog) => ({
  [`bag/${BAG_ID}`]: {...BAG, shared: true, userId: OWNER_ID, gears: ["gearIdOne"]},
  [`users/${OWNER_ID}/gears/gearIdOne`]: gear,
  ...(catalog ? {"gear/gearIdOne": catalog} : {}),
});

const readFilledGear = async (gear, catalog, language) =>
  (await createReader(createCatalogDocuments(gear, catalog)).read(BAG_ID, language)).gears[0];

test("한글 이름·색상을 카탈로그 값으로 바꾸고 나머지는 그대로 둔다", async () => {
  const {firestore, read} = createReader(createCatalogDocuments(ZOR, ZOR_CATALOG));
  const {statusCode, body} = await request({language: "en", readSharedBag: read});

  assert.equal(statusCode, 200);
  assert.match(body, /<p class="bs-label">Nemo<|<p class="bs-label">NEMO</);
  assert.match(body, />Zor Short Mummy</);
  assert.match(body, />295g<.* · Navy</);
  assert.match(body, /id="gear-mat"/);
  assert.doesNotMatch(body, /조르|네이비|gearIdOne|999g/);
  assert.deepEqual(firestore.calls[2], {paths: ["gear/gearIdOne"],
    fieldMask: ["name", "nameKorean", "nameJapanese", "color", "colorKorean"]});
});

test("일본어는 카탈로그의 일본어 이름이 먼저다", async () => {
  const catalog = {...ZOR_CATALOG, nameJapanese: "ゾア ショート"};
  const getName = async (entry) =>
    buildBagView({gears: [await readFilledGear(ZOR, entry, JAPANESE)]}, JAPANESE)
        .groups[0].rows[0].name;

  assert.equal(await getName(catalog), "ゾア ショート");
  assert.equal(await getName(ZOR_CATALOG), "Zor Short Mummy");
});

test("주인이 고쳤거나 카탈로그에 쓸 값이 없으면 바꾸지 않는다", async () => {
  const renamed = {...ZOR, name: "내 매트", color: "남색"};
  const hangulCatalog = {...ZOR_CATALOG, name: "조르 숏/머미", color: "네이비"};

  assert.deepEqual(await readFilledGear(renamed, ZOR_CATALOG, ENGLISH), renamed);
  assert.deepEqual(await readFilledGear(ZOR, null, ENGLISH), ZOR);
  assert.deepEqual(await readFilledGear(ZOR, hangulCatalog, ENGLISH), ZOR);
  assert.deepEqual(await readFilledGear(ZOR, {}, ENGLISH), ZOR);
});

test("이름과 색상은 따로 판단한다", async () => {
  const renamed = await readFilledGear({...ZOR, name: "내 매트"}, ZOR_CATALOG, ENGLISH);
  const recolored = await readFilledGear({...ZOR, color: "Red"}, ZOR_CATALOG, ENGLISH);
  const koreanOnly = await readFilledGear(
      {name: "Zor", color: "", colorKorean: "네이비"}, ZOR_CATALOG, ENGLISH);

  assert.deepEqual([renamed.name, renamed.color], ["내 매트", "Navy"]);
  assert.deepEqual([recolored.name, recolored.color], ["Zor Short Mummy", "Red"]);
  assert.deepEqual([koreanOnly.name, koreanOnly.color], ["Zor", "Navy"]);
});

test("한국어이거나 한글이 없으면 카탈로그를 읽지 않는다", async () => {
  const korean = createReader(createCatalogDocuments(ZOR, ZOR_CATALOG));
  const english = createReader(createCatalogDocuments({name: "Duplex", color: "Olive"}, ZOR_CATALOG));

  assert.match((await request({language: "ko", readSharedBag: korean.read})).body, /조르 숏\/머미/);
  await english.read(BAG_ID, ENGLISH);
  assert.equal(korean.firestore.calls.length, 2);
  assert.equal(english.firestore.calls.length, 2);
});

test("카탈로그 읽기가 실패하거나 늦어도 원래 이름으로 200", async () => {
  const documents = createCatalogDocuments(ZOR, ZOR_CATALOG);
  const base = createFirestore(documents);
  const readWith = (readCatalog) => createReader(documents, {
    getAll: (...args) => (args[0].path.startsWith("gear/") ? readCatalog() : base.getAll(...args)),
  }, {catalogTimeoutMs: 10}).read;

  for (const readCatalog of [
    () => Promise.reject(new Error("unavailable")), () => new Promise(() => {}),
  ]) {
    const {statusCode, body} = await request({language: "en", readSharedBag: readWith(readCatalog)});

    assert.equal(statusCode, 200);
    assert.match(body, /조르 숏\/머미/);
  }
});

test("공유하지 않은 배낭은 영어 화면에서도 배낭만 읽는다", async () => {
  const {firestore, read} = createReader({
    ...createCatalogDocuments(ZOR, ZOR_CATALOG),
    [`bag/${BAG_ID}`]: {...BAG, shared: false, userId: OWNER_ID, gears: ["gearIdOne"]},
  });

  assert.equal((await request({language: "en", readSharedBag: read})).statusCode, 404);
  assert.deepEqual(firestore.calls.map(({paths}) => paths), [[`bag/${BAG_ID}`]]);
});

// --- 스크립트 ---

// 본문의 인라인 스크립트 중 text 가 든 것.
const findScript = (html, text) =>
  [...getBody(html).matchAll(/<script>([\s\S]*?)<\/script>/g)]
      .map((match) => match[1]).find((script) => script.includes(text));

const runUnitScript = async ({search = "", stored = null, language = "ko-KR", isBlocked = false}) => {
  const {body} = await request();
  const script = findScript(body, "document.currentScript.parentNode");
  let unit = null;

  runInNewContext(script, {
    URLSearchParams,
    navigator: {language},
    document: {currentScript: {parentNode: {setAttribute: (_name, value) => {
      unit = value;
    }}}},
    window: {
      location: {search},
      get localStorage() {
        if (isBlocked) {
          throw new Error("blocked");
        }

        return {getItem: () => stored};
      },
    },
  });

  return unit;
};

test("처음 단위: 주소 → 저장값 → en-US → g, 저장소가 막혀도 동작한다", async () => {
  assert.equal(await runUnitScript({search: "?unit=g", stored: "oz", language: "en-US"}), "g");
  assert.equal(await runUnitScript({search: "?unit=x", stored: "oz"}), "oz");
  assert.equal(await runUnitScript({stored: "g", language: "en-US"}), "g");
  assert.equal(await runUnitScript({language: "en-US"}), "oz");
  assert.equal(await runUnitScript({language: "en-GB"}), "g");
  assert.equal(await runUnitScript({language: "en-US", isBlocked: true}), "oz");
  assert.equal(await runUnitScript({isBlocked: true}), "g");
});

// --- 앱 설치 배너(BS-8) ---

const DAY_MS = 24 * 60 * 60 * 1000;
const UserAgent = Object.freeze({
  ANDROID: "Mozilla/5.0 (Linux; Android 16; Pixel 9) Chrome/143.0 Mobile Safari/537.36",
  IPHONE: "Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) Mobile/15E148 Safari/604.1",
  MAC: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Version/26.0 Safari/605.1.15",
  WINDOWS: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/143.0 Safari/537.36",
});

const runBannerScript = async ({
  userAgent = UserAgent.ANDROID, maxTouchPoints = 5, stored = null, isBlocked = false,
} = {}) => {
  const links = {android: {hidden: true}, ios: {hidden: true}};
  const saved = {};
  let close = null;
  const button = {addEventListener: (type, listener) => {
    assert.equal(type, "click");
    close = listener;
  }};
  const banner = {
    hidden: true,
    querySelector: (selector) =>
      (selector === "button" ? button : links[/"(\w+)"/.exec(selector)[1]]),
  };

  runInNewContext(findScript((await request()).body, "previousElementSibling"), {
    navigator: {userAgent, maxTouchPoints},
    document: {currentScript: {previousElementSibling: banner}},
    window: {
      get localStorage() {
        if (isBlocked) {
          throw new Error("blocked");
        }

        return {
          getItem: (key) => (key === "app-banner-dismissed" ? stored : null),
          setItem: (key, value) => {
            saved[key] = value;
          },
        };
      },
    },
  });

  const shown = banner.hidden ?
    [] :
    Object.keys(links).filter((platform) => !links[platform].hidden);

  return {shown, banner, saved, close};
};

test("배너는 공유 배낭 화면 맨 앞에 숨긴 채로 있고 문구는 언어를 따른다", async () => {
  const texts = {
    ko: ["배낭 무게를 재는 백패킹 앱", "설치", "배너 닫기"],
    en: ["Pack weight app for backpackers", "Get app", "Close banner"],
    ja: ["ザックの重量がわかる登山アプリ", "入手", "バナーを閉じる"],
  };

  for (const [language, [line, install, close]] of Object.entries(texts)) {
    const body = getBody((await request({language})).body);

    assert.match(body, /^<div id="bag-share-static"[^>]*><aside class="bs-banner"[^>]* hidden>/);
    assert.ok(body.includes(`<p class="bs-banner-body">${line}</p>`));
    assert.ok(body.includes(`<button type="button" aria-label="${close}">`));
    assert.equal(body.split(` hidden>${install}</a>`).length - 1, 2);
    assert.match(body, /<\/aside><script>/);
  }
});

test("배너의 스토어 링크는 banner, 꼬리는 server_page", async () => {
  const [banner, rest] = getBody((await request()).body).split("</aside>");

  assert.match(banner, /data-platform="android" href="https:\/\/play\.google\.com[^"]*utm_medium%3Dbanner%26utm_campaign%3Dbag_share"/);
  assert.match(banner, /data-platform="ios" href="https:\/\/apps\.apple\.com[^"]*pt=129546318&amp;ct=bag_share&amp;mt=8"/);
  assert.doesNotMatch(banner, /server_page/);
  assert.match(rest, /utm_medium%3Dserver_page%26utm_campaign%3Dbag_share/);
  assert.doesNotMatch(rest, /utm_medium%3Dbanner/);
});

test("404·503 에는 배너가 없다", async () => {
  const responses = [await request({bag: null}), await request({readSharedBag: async () => {
    throw new Error("down");
  }})];

  assert.deepEqual(responses.map(({statusCode}) => statusCode), [404, 503]);
  responses.forEach(({body}) =>
    assert.doesNotMatch(getBody(body), /bs-banner|app-banner-dismissed/));
});

test("배너는 휴대폰에서만 기기에 맞는 버튼으로 보인다", async () => {
  const getShown = async (options) => (await runBannerScript(options)).shown;

  assert.deepEqual(await getShown({userAgent: UserAgent.ANDROID}), ["android"]);
  assert.deepEqual(await getShown({userAgent: UserAgent.IPHONE}), ["ios"]);
  assert.deepEqual(await getShown({userAgent: UserAgent.MAC, maxTouchPoints: 5}), ["ios"]);
  assert.deepEqual(await getShown({userAgent: UserAgent.MAC, maxTouchPoints: 0}), []);
  assert.deepEqual(await getShown({userAgent: UserAgent.WINDOWS, maxTouchPoints: 10}), []);
});

test("닫은 지 7일이 안 되면 숨기고, 이상한 값·막힌 저장소에서는 보인다", async () => {
  const getShown = async (options) => (await runBannerScript(options)).shown;

  assert.deepEqual(await getShown({stored: String(Date.now() - DAY_MS)}), []);
  assert.deepEqual(await getShown({stored: String(Date.now() - 8 * DAY_MS)}), ["android"]);
  assert.deepEqual(await getShown({stored: "garbage"}), ["android"]);
  assert.deepEqual(await getShown({stored: ""}), ["android"]);
  assert.deepEqual(await getShown({isBlocked: true}), ["android"]);
});

test("배너를 닫으면 숨기고 닫은 시각을 저장한다", async () => {
  const before = Date.now();
  const {banner, saved, close} = await runBannerScript();

  close();
  assert.equal(banner.hidden, true);
  assert.ok(Number(saved["app-banner-dismissed"]) >= before);

  const blocked = await runBannerScript({isBlocked: true});

  blocked.close();
  assert.equal(blocked.banner.hidden, true);
});
