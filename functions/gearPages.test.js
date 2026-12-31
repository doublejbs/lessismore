import {test} from "node:test";
import assert from "node:assert/strict";

import {
  getGearSitemapCount,
  getGearSitemapPaths,
  listGearSitemapPaths,
  parseCatalog,
} from "./gearCatalog.js";
import {createSnapshotBuilder} from "./gearCatalogSnapshot.js";
import {
  GearLanguage,
  JAPANESE_BRAND_LABELS,
  getBrandKey,
  getGearBrandPath,
  getGearPath,
  getIndexableLanguages,
  isRomanizedKoreanName,
  isValidGearKey,
  readGearWeight,
} from "./gearKeys.js";
import {
  formatBrandName,
  formatWeightRange,
  getBrandLabel,
  getDisplayBrand,
  getDisplayName,
  getLabeledProductName,
  getProductName,
  getWeightRange,
  joinBrandName,
} from "./gearProductName.js";
import {
  buildBrandResponse,
  buildGearNotFoundResponse,
  buildGearReadErrorResponse,
  buildGearSitemapResponse,
  buildIndexResponse,
  buildProductResponse,
  createGearHandler,
  createProductReader,
  getBrandRedirectPath,
  getRedirectPath,
  getRelatedProducts,
  parseGearPath,
  prepareTemplate,
  readProductUrl,
  readVariants,
  selectVisibleTrips,
  serializeJsonLd,
  summarizeRatings,
} from "./gearPages.js";
import {GEAR_TEXT, buildSpecRows, getGroupLabel} from "./gearPageText.js";

const {KOREAN, ENGLISH, JAPANESE} = GearLanguage;
const WEB = "https://lessismore-7e070.web.app";
const HTML_CACHE = "public, max-age=3600, s-maxage=86400";
const SITEMAP_CACHE = "public, max-age=600, s-maxage=3600";
const SHORT_CACHE = "public, max-age=600, s-maxage=600";

// getTemplate 이 주는 템플릿 — 홈 전용 구간은 이미 지워졌고 앱 번들은 남아 있다.
const TEMPLATE = `<!doctype html>
<html lang="ko">
  <head>
    <meta charset="UTF-8" />
    <title>USELESS</title>
    <meta name="description" content="old" />
    <meta name="robots" content="index, follow" />
    <meta property="og:title" content="USELESS" />
    <link rel="canonical" href="${WEB}/" />
    <script type="module" crossorigin src="/assets/index-abc.js"></script>
    <link rel="modulepreload" crossorigin href="/assets/vendor.js">
    <script async src="https://www.googletagmanager.com/gtag/js?id=G-X"></script>
  </head>
  <body>
    <div id="root"></div>
  </body>
</html>
`;

const makeGear = (overrides = {}) => ({
  name: "Hornet Osmo 2P",
  nameKorean: "호넷 오스모 2P",
  nameJapanese: "ホーネット オズモ 2P",
  company: "nemo",
  companyKorean: "니모",
  category: "tent",
  weight: 1180,
  color: "Birch",
  colorKorean: "버치",
  size: "2P",
  sizeKorean: "2인용",
  groupId: "nemo_hornet",
  specs: {capacity: 2, wallStructure: "더블월", waterproofRating: 1200},
  productUrl: "https://www.nemoequipment.com/hornet?a=1&b=2",
  isCustom: false,
  imageUrl: "https://img.example/SECRET-IMAGE.jpg",
  productImageUrl: "https://img.example/SECRET-PRODUCT.jpg",
  coupangUrl: "https://link.coupang.com/SECRET",
  bags: ["SECRET-BAG"],
  used: ["SECRET-USED"],
  useless: ["SECRET-USELESS"],
  ...overrides,
});

const toDocs = (gears) => gears.map((data, index) => ({id: `d${index}`, data}));

// 저장된 요약을 읽은 것과 같은 모양(JSON 으로 한 번 왕복한다).
const buildCatalog = (documents) => {
  const builder = createSnapshotBuilder();

  documents.forEach(builder.add);

  return parseCatalog(JSON.stringify(builder.build("2026-12-24T00:00:00.000Z")));
};

// 카탈로그 요약은 따로 주지 않으면 같은 변형들로 만든 것.
const buildProduct = (gears, options = {}) => buildProductResponse({
  template: options.template === undefined ? TEMPLATE : options.template,
  language: options.language || KOREAN,
  key: options.key || "nemo_hornet",
  result: {
    documents: toDocs(gears),
    ratings: [],
    error: null,
    ...options.result,
  },
  catalog: options.catalog === undefined ? buildCatalog(toDocs(gears)) : options.catalog,
});

const readJsonLdBlocks = (html) =>
  [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)]
      .map((match) => JSON.parse(match[1]));

const readLead = (html) => /<p class="gp-lead">([^<]*)<\/p>/.exec(html)[1];
const readDescription = (html) => /<meta name="description" content="([^"]*)"/.exec(html)[1];
const readTitle = (html) => /<title>([^<]*)<\/title>/.exec(html)[1];
const readHeading = (html) => /<h1 class="gp-title">([^<]*)<\/h1>/.exec(html)[1];

const buildBrand = (gears, {language = KOREAN, company = "nemo"} = {}) => buildBrandResponse({
  template: TEMPLATE, language, company, catalog: buildCatalog(toDocs(gears)),
}).html;

// 무게마다 제품 하나. 이름이 달라 중복으로 묶이지 않는다.
const makeProducts = (prefix, weights, overrides = {}) => weights.map((weight, index) =>
  makeGear({groupId: `${prefix}${index}`, name: `${prefix} ${index}`, nameKorean: `${prefix} ${index}`,
    nameJapanese: `ギア ${prefix}${index}`, weight, ...overrides}));

// --- 경로 ---

test("경로: 언어·목록·제품·브랜드·사이트맵", () => {
  assert.deepEqual(parseGearPath("/gear"), {kind: "index", language: "ko"});
  assert.deepEqual(parseGearPath("/en/gear/"), {kind: "index", language: "en"});
  assert.deepEqual(parseGearPath("/gear/nemo_hornet?x=1"),
      {kind: "product", language: "ko", key: "nemo_hornet"});
  assert.deepEqual(
      parseGearPath(`/ja/gear/${encodeURIComponent("black-diamond_bd-선인봉-티")}`),
      {kind: "product", language: "ja", key: "black-diamond_bd-선인봉-티"},
  );
  assert.deepEqual(parseGearPath("/gear/brand/PAAGO%20WORKS"),
      {kind: "brand", language: "ko", company: "PAAGO WORKS"});
  assert.deepEqual(parseGearPath("/sitemap-gear-2.xml"), {kind: "sitemap", page: 2});
});

test("경로: 형식이 틀리면 키가 null 이거나 unknown", () => {
  assert.equal(parseGearPath("/gear/%E0%A4%A").key, null);
  assert.equal(parseGearPath("/gear/a%2Fb").key, null);
  assert.equal(parseGearPath("/gear/%00").key, null);
  assert.equal(parseGearPath("/gear/__x__").key, null);
  assert.equal(parseGearPath("/gear/brand/%20").company, null);
  assert.equal(parseGearPath("/fr/gear/a").kind, "unknown");
  assert.equal(parseGearPath("/gear/a/b").kind, "unknown");
  assert.equal(parseGearPath("/sitemap-gear-0.xml").kind, "unknown");
  assert.equal(isValidGearKey("가".repeat(501)), false);
});

test("경로 만들기: URL 인코딩으로 왕복한다", () => {
  const key = "a b_선인봉&'?#";

  assert.equal(parseGearPath(getGearPath(ENGLISH, key)).key, key);
  assert.equal(parseGearPath(getGearBrandPath(JAPANESE, "Pa'lante")).company, "pa'lante");
});

// --- 표기 ---

test("이름 표기: ko 한글, en 영문, ja 일본어 우선", () => {
  const gear = makeGear();

  assert.equal(getDisplayName(gear, KOREAN), "호넷 오스모 2P");
  assert.equal(getDisplayName(gear, ENGLISH), "Hornet Osmo 2P");
  assert.equal(getDisplayName(gear, JAPANESE), "ホーネット オズモ 2P");

  const partial = {name: "Hornet", nameKorean: "호넷"};

  assert.equal(getDisplayName(partial, JAPANESE), "Hornet");
  assert.equal(getDisplayName({name: "", nameKorean: "호넷"}, ENGLISH), "호넷");
  assert.equal(getDisplayName({name: "Hornet"}, KOREAN), "Hornet");
});

test("브랜드 표기: 슬러그만 읽기 좋게 바꾼다", () => {
  assert.equal(formatBrandName("black-diamond"), "Black Diamond");
  assert.equal(formatBrandName("nemo"), "NEMO");
  assert.equal(formatBrandName("sea-to-summit"), "Sea to Summit");
  assert.equal(formatBrandName("Arc'teryx"), "Arc'teryx");
  assert.equal(getDisplayBrand(makeGear(), KOREAN), "니모");
  assert.equal(getDisplayBrand(makeGear(), ENGLISH), "NEMO");
  assert.equal(getDisplayBrand(makeGear(), JAPANESE), "NEMO");
});

test("제품 이름: 변형의 사이즈·색상 꼬리를 뗀다", () => {
  const sized = ["M", "L"].map((size) => ({
    name: `Merino Glove / ${size}`, nameKorean: `메리노 글러브 ${size}`, size, sizeKorean: size,
  }));

  assert.equal(getProductName(sized, ENGLISH), "Merino Glove");
  assert.equal(getProductName(sized, KOREAN), "메리노 글러브");

  const colored = ["Khaki", "Black"].map((color) =>
    ({name: `Headlamp 650 (${color})`, color}));

  assert.equal(getProductName(colored, ENGLISH), "Headlamp 650");
  // 변형이 하나뿐이면 이름 끝의 값이 모델명일 수 있어 그대로 둔다.
  assert.equal(getProductName([{name: "Skyline 30", size: "30"}], ENGLISH), "Skyline 30");
  assert.equal(getProductName([{name: "M", size: "M"}, {name: "L", size: "L"}], ENGLISH), "M");
});

test("이름이 브랜드로 시작하면 브랜드를 겹쳐 쓰지 않는다", () => {
  assert.equal(joinBrandName("니모", "호넷"), "니모 호넷");
  assert.equal(joinBrandName("NEMO", "Nemo Hornet"), "Nemo Hornet");
  assert.equal(joinBrandName("On", "Onyx Tent"), "On Onyx Tent");
  assert.equal(joinBrandName("", "Hornet"), "Hornet");
});

test("영문 브랜드 병기: 한국어에서 한글 브랜드 뒤에만 붙인다", () => {
  const label = (company, companyKorean, language = KOREAN) =>
    getBrandLabel({company, companyKorean}, language);

  assert.equal(label("SEALSON", "씰슨"), "씰슨(SEALSON)");
  assert.equal(label("hmg", "하이퍼라이트"), "하이퍼라이트(Hyperlite Mountain Gear)");
  assert.equal(label("cayl", "케일"), "케일(CAYL)");
  assert.equal(label("naturehike", "Naturehike"), "Naturehike");
  assert.equal(label("naturehike", ""), "Naturehike");
  assert.equal(label("", "씰슨"), "씰슨");
  assert.equal(label("제로그램", "제로그램"), "제로그램");
  assert.equal(label("cayl", "케일 CAYL"), "케일 CAYL");
  assert.equal(label("", ""), "");
  assert.equal(label("SEALSON", "씰슨", ENGLISH), "SEALSON");
  assert.equal(label("SEALSON", "씰슨", JAPANESE), "SEALSON");
});

test("영문 브랜드 병기: 제품 이름은 맨 앞 브랜드 뒤에 넣고 겹쳐 쓰지 않는다", () => {
  const getName = (company, companyKorean, name, language = KOREAN) =>
    getLabeledProductName({company, companyKorean}, name, language);

  assert.equal(getName("SEALSON", "씰슨", "RB36"), "씰슨(SEALSON) RB36");
  assert.equal(getName("gossamer-gear", "고싸머기어", "고싸머기어 미니 카라비너"),
      "고싸머기어(Gossamer Gear) 미니 카라비너");
  assert.equal(getName("cayl", "케일", "케일 CAYL x NB 팩"), "케일 CAYL x NB 팩");
  assert.equal(getName("cayl", "케일", "cayl 팩"), "케일 cayl 팩");
  assert.equal(getName("gossamer-gear", "고싸머기어", "GossamerGear 팩"),
      "고싸머기어 GossamerGear 팩");
  // 다른 단어의 일부는 브랜드가 아니다.
  assert.equal(getName("on", "온", "Onyx 텐트"), "온(On) Onyx 텐트");
  // 정규식 기호가 든 브랜드도 글자 그대로 찾는다.
  assert.equal(getName("A+B (C)", "가나", "A+B (C) 컵"), "가나 A+B (C) 컵");
  assert.equal(getName("naturehike", "Naturehike", "클라우드업"), "Naturehike 클라우드업");
  assert.equal(getName("naturehike", "", "클라우드업"), "Naturehike 클라우드업");
  assert.equal(getName("", "씰슨", "RB36"), "씰슨 RB36");
  assert.equal(getName("", "", "RB36"), "RB36");
  assert.equal(getName("SEALSON", "씰슨", "RB36", ENGLISH), "SEALSON RB36");
  assert.equal(getName("SEALSON", "씰슨", "RB36", JAPANESE), "SEALSON RB36");
});

// --- 무게 ---

const formatWeights = (weights, language) =>
  formatWeightRange(getWeightRange(weights.map((weight) => ({weight}))), language);

test("무게 범위: 0·빈 값은 빼고, 같으면 하나만", () => {
  [KOREAN, JAPANESE].forEach((language) => {
    const format = (weights) => formatWeights(weights, language);

    assert.equal(format([1180, 1180]), "1,180g");
    assert.equal(format([460, "420", 0, ""]), "420–460g");
    assert.equal(format([12.5]), "12.5g");
    assert.equal(format([0, "", undefined]), "");
    assert.equal(format([300, "1.2kg", 0.18]), "300g");
  });
});

// 기대값은 1 oz = 28.349523125 g 으로 따로 계산했다.
test("무게 표기: 영어는 파운드·온스 뒤에 그램을 괄호로 쓴다(GP-15)", () => {
  const cases = [
    [[544], "1 lb 3.2 oz (544 g)"],
    [[1180, 1180], "2 lb 9.6 oz (1,180 g)"],
    [[12.5], "0.4 oz (12.5 g)"],
    // 15.94 oz 와 15.98 oz — 반올림해 16 oz 가 되면 1 lb 로 쓴다.
    [[452], "15.9 oz (452 g)"],
    [[453], "1 lb (453 g)"],
    [[454], "1 lb (454 g)"],
    [[1], "<0.1 oz (1 g)"],
    [[2], "0.1 oz (2 g)"],
    [[0, "", undefined], ""],
  ];

  cases.forEach(([weights, expected]) =>
    assert.equal(formatWeights(weights, ENGLISH), expected));
});

test("무게 범위: 영어는 1 lb 를 넘는지, 온스가 같은지에 따라 쓴다(GP-15)", () => {
  const cases = [
    [[431, 450], "15.2–15.9 oz (431–450 g)"],
    [[431, 506], "15.2 oz – 1 lb 1.8 oz (431–506 g)"],
    [[450, 453], "15.9 oz – 1 lb (450–453 g)"],
    [[1180, 1300], "2 lb 9.6 oz – 2 lb 13.9 oz (1,180–1,300 g)"],
    [[100, 100.4], "3.5 oz (100–100.4 g)"],
    [[453, 454], "1 lb (453–454 g)"],
    [[1, 100], "<0.1–3.5 oz (1–100 g)"],
    // 그램으로 같게 보이면 온스가 갈려도(3.45 oz 경계) 범위로 쓰지 않는다.
    [[97.8, 97.81], "3.4 oz (97.8 g)"],
  ];

  cases.forEach(([weights, expected]) =>
    assert.equal(formatWeights(weights, ENGLISH), expected));
});

test("무게: 숫자만으로 된 1 이상 값만 그램으로 읽는다", () => {
  assert.equal(readGearWeight(1180), 1180);
  assert.equal(readGearWeight("1180"), 1180);
  assert.equal(readGearWeight(" 79.95 "), 79.95);
  assert.equal(readGearWeight(1), 1);

  ["1.2kg", "652g", "1,180", "1e3", "-5", "", "abc", 0.18, "0.5", 0, -5, NaN,
    Infinity, null, undefined, true, [500]].forEach((value) =>
    assert.equal(readGearWeight(value), 0, String(value)));
  assert.match(buildProduct([makeGear({weight: "1.2kg"})]).html, /무게 정보는 아직 없습니다/);
  assert.deepEqual(getIndexableLanguages([makeGear({weight: 0.18})]), []);
});

test("무게 범위 문장: 실제로 갈리는 것만 이유로 적는다", () => {
  const lead = (gears, language) =>
    /<p class="gp-lead">([^<]*)<\/p>/.exec(buildProduct(gears, {language}).html)[1];
  const base = {
    nameKorean: "로프", name: "Rope", nameJapanese: "ロープ",
    color: "Red", colorKorean: "빨강", size: "M", sizeKorean: "M",
  };
  const light = makeGear({...base, weight: 100});
  const cases = [
    [{}, ["니모 로프의 무게는 100–200g입니다.",
      "The NEMO Rope weighs 3.5–7.1 oz (100–200 g).", "ロープの重量は100–200gです。"]],
    [{size: "L", sizeKorean: "L"}, ["무게는 사이즈에 따라 100–200g",
      "3.5–7.1 oz (100–200 g), depending on size.", "重量は、サイズにより100–200gです。"]],
    [{color: "Blue", colorKorean: "파랑"}, ["무게는 색상에 따라 100–200g",
      "3.5–7.1 oz (100–200 g), depending on color.", "重量は、カラーにより100–200gです。"]],
    [{color: "Blue", colorKorean: "파랑", size: "L", sizeKorean: "L"},
      ["무게는 색상·사이즈에 따라 100–200g", "3.5–7.1 oz (100–200 g), depending on color and size.",
        "重量は、カラー・サイズにより100–200gです。"]],
  ];

  cases.forEach(([overrides, expected]) => {
    const gears = [light, makeGear({...base, weight: 200, ...overrides})];

    [KOREAN, ENGLISH, JAPANESE].forEach((language, index) =>
      assert.ok(lead(gears, language).includes(expected[index]), lead(gears, language)));
  });
});

test("문구: 앱 카탈로그·Other·전각 괄호", () => {
  assert.equal(GEAR_TEXT[ENGLISH].brandSentence("NEMO", 2),
      "The useless app's catalog lists 2 NEMO products.");
  assert.match(GEAR_TEXT[ENGLISH].indexSentence(1, 2), /in the useless app's catalog\.$/);
  assert.equal(getGroupLabel("etc", ENGLISH), "Other");
  assert.equal(GEAR_TEXT[JAPANESE].ratingValue(4.3, 3), "4.3 / 5（レビュー3件）");
});

// --- 색인 기준 ---

test("색인 기준: 무게·영문 이름·일본어 이름", () => {
  assert.deepEqual(getIndexableLanguages([makeGear()]), ["ko", "en", "ja"]);
  assert.deepEqual(getIndexableLanguages([makeGear({weight: 0})]), []);
  assert.deepEqual(
      getIndexableLanguages([makeGear({weight: 0}), makeGear({weight: "300"})]),
      ["ko", "en", "ja"],
  );
  assert.deepEqual(
      getIndexableLanguages([makeGear({name: "호넷 2P", nameJapanese: ""})]),
      ["ko"],
  );
});

test("색인 기준: 한글 발음을 옮긴 영문 이름은 영어 색인에서 뺀다", () => {
  const romanized = [
    ["Yeoseong Hudeu Jaekit / 95", "여성 후드 재킷 95"],
    ["Beurukseugeuraundeu Domswelteo", "브룩스그라운드 돔쉘터"],
    ["Yeoseong Ropeo #Seulrikseu / 235", "여성 로퍼 #슬릭스 235"],
    ["[JerogeuraemXpeurogeureseu]peulrekseobon Seongeulraseu", "[제로그램X프로그레스]플렉서본 선글라스"],
  ];
  const english = [
    ["SEORAK 7 (b-grid)", "SEORAK 7_설악 7 (b-grid)"],
    ["TAE BAEK 2 (xpac) ML 45L", "TAE BAEK 2 _ 태백2 (xpac) ML 45L"],
    ["Neuru Tent 2P", "느루 텐트 2P"],
    ["Odin NEO S", "오딘 네오 S"],
    ["Bora 60", "보라 60"],
    ["[Seoul Exclusive] Graphic Bandana", "[서울 익스클루시브] 그래픽 반다나"],
    ["Yeoseong Hudeu Jaekit", ""],
  ];

  romanized.forEach(([name, nameKorean]) => {
    assert.equal(isRomanizedKoreanName({name, nameKorean}), true, name);
    assert.deepEqual(getIndexableLanguages([makeGear({name, nameKorean})]), ["ko", "ja"]);
  });
  english.forEach(([name, nameKorean]) =>
    assert.equal(isRomanizedKoreanName({name, nameKorean}), false, name));
});

test("바닥글: 같은 언어의 LighterPack 소개 페이지로 연결한다", () => {
  [["ko", ""], ["en", "/en"], ["ja", "/ja"]].forEach(([language, prefix]) => {
    const {html} = buildProduct([makeGear()], {language});
    const footer = html.slice(html.indexOf("<footer"));

    assert.ok(footer.includes(`href="${prefix}/lighterpack-alternative/"`), language);
  });
});

test("바닥글: 무게 안내 페이지 링크는 영어·일본어에만 있다", () => {
  const links = {
    ko: null,
    en: ["/en/gear-weight/", "Backpacking gear weights"],
    ja: ["/ja/gear-weight/", "テント泊装備の重量一覧"],
  };

  Object.entries(links).forEach(([language, expected]) => {
    const {html} = buildProduct([makeGear()], {language});
    const footer = html.slice(html.indexOf("<footer"));
    const found = [...footer.matchAll(/<a [^>]*href="([^"]*gear-weight[^"]*)"[^>]*>([^<]*)<\/a>/g)]
        .map((match) => [match[1], match[2]]);

    assert.deepEqual(found, expected ? [expected] : [], language);
    assert.ok(!footer.includes("undefined"), language);
  });
});

test("robots·canonical·hreflang 이 색인 기준을 따른다", () => {
  const korean = buildProduct([makeGear({nameJapanese: undefined})]).html;

  assert.match(korean, /<meta name="robots" content="index, follow" \/>/);
  assert.ok(korean.includes(`<link rel="canonical" href="${WEB}/gear/nemo_hornet" />`));
  assert.deepEqual(
      [...korean.matchAll(/<link rel="alternate" hreflang="([^"]+)" href="([^"]+)"/g)].map((match) => [match[1], match[2]]),
      [
        ["ko", `${WEB}/gear/nemo_hornet`],
        ["en", `${WEB}/en/gear/nemo_hornet`],
        ["x-default", `${WEB}/gear/nemo_hornet`],
      ],
  );

  const japanese = buildProduct([makeGear({nameJapanese: undefined})], {language: JAPANESE}).html;

  assert.match(japanese, /<meta name="robots" content="noindex, follow" \/>/);
  assert.doesNotMatch(japanese, /<link [^>]*hreflang=/);

  assert.match(buildProduct([makeGear({weight: 0})]).html, /content="noindex, follow"/);
});

// --- 제품 페이지 ---

test("제품 페이지: 제목·첫 문장·언어가 맞는다", () => {
  const korean = buildProduct([makeGear()]);

  assert.equal(korean.status, 200);
  assert.equal(korean.cacheControl, HTML_CACHE);
  assert.match(korean.html, /<html lang="ko">/);
  assert.match(korean.html, /<title>니모\(NEMO\) 호넷 오스모 2P 무게·스펙 \| useless<\/title>/);
  assert.match(korean.html, /<h1 class="gp-title">니모 호넷 오스모 2P<\/h1>/);
  assert.match(korean.html, /<p class="gp-lead">니모 호넷 오스모 2P의 무게는 1,180g입니다\.<\/p>/);
  assert.match(korean.html, /name="description" content="니모 호넷 오스모 2P의 무게는 1,180g입니다\."/);
  assert.match(korean.html, /rel="nofollow noopener"/);
  assert.match(korean.html, /ct=gear_page/);

  const english = buildProduct([makeGear()], {language: ENGLISH}).html;

  assert.match(english, /<html lang="en">/);
  assert.match(english, /<title>NEMO Hornet Osmo 2P Weight &amp; Specs \| useless<\/title>/);
  assert.match(english, /The NEMO Hornet Osmo 2P weighs 2 lb 9\.6 oz \(1,180 g\)\./);

  const japanese = buildProduct([makeGear()], {language: JAPANESE}).html;

  assert.match(japanese, /<html lang="ja">/);
  assert.match(japanese, /<title>ニーモ（NEMO）ホーネット オズモ 2P の重量・スペック \| useless<\/title>/);
});

test("제품 페이지: 영문 브랜드는 제목과 브랜드 행에만 병기한다", () => {
  const gears = [
    makeGear({company: "SEALSON", companyKorean: "씰슨", name: "RB36 Fastpack 36L",
      nameKorean: "RB36 패스트팩 36L", nameJapanese: ""}),
    // 첫 변형의 표기만 쓴다.
    makeGear({company: "sealson-kr", companyKorean: "씰슨", name: "RB36 Fastpack 36L",
      nameKorean: "RB36 패스트팩 36L", nameJapanese: ""}),
  ];
  const {html} = buildProduct(gears);
  const title = "씰슨(SEALSON) RB36 패스트팩 36L 무게·스펙 | useless";

  assert.ok(html.includes(`<title>${title}</title>`));
  assert.ok(html.includes(`<meta property="og:title" content="${title}"`));
  assert.ok(html.includes(`<td><a href="/gear/brand/sealson">씰슨(SEALSON)</a></td>`));
  assert.ok(html.includes(`<h1 class="gp-title">씰슨 RB36 패스트팩 36L</h1>`));
  assert.ok(html.includes(`name="description" content="씰슨 RB36 패스트팩 36L의 무게는`));
  // 제목·og:title(·twitter:title)·브랜드 행 말고는 한글 브랜드만 쓴다.
  assert.equal(html.slice(html.indexOf("<body")).split("SEALSON").length - 1, 1);
  assert.doesNotMatch(/<script type="application\/ld\+json">.*?<\/script>/s.exec(html)[0], /SEALSON/);

  const english = buildProduct(gears, {language: ENGLISH}).html;

  assert.ok(english.includes("<title>SEALSON RB36 Fastpack 36L Weight &amp; Specs | useless</title>"));
  assert.doesNotMatch(english, /씰슨|\(SEALSON\)/);
  assert.doesNotMatch(buildProduct(gears, {language: JAPANESE}).html, /씰슨|\(SEALSON\)/);
  assert.match(buildProduct([makeGear({company: "A&B", companyKorean: "가나"})]).html,
      /<title>가나\(A&amp;B\) /);
});

test("제품 페이지: 무게 범위와 변형 표, 무게 없음 문구", () => {
  const html = buildProduct([
    makeGear({weight: 460, size: "L", sizeKorean: "L"}),
    makeGear({weight: 420, size: "S", sizeKorean: "S"}),
    makeGear({weight: 0, size: "M", sizeKorean: "M"}),
  ]).html;

  assert.match(html, /무게는 사이즈에 따라 420–460g입니다/);
  assert.match(html,
      /<td>S<\/td><td>420g<\/td>[\s\S]*<td>M<\/td><td>무게 정보 없음<\/td>[\s\S]*<td>L<\/td><td>460g<\/td>/);
  assert.match(buildProduct([makeGear({weight: ""})]).html, /무게 정보는 아직 없습니다/);
});

test("영어 제품 페이지: 무게를 쓰는 모든 자리에 파운드·온스와 그램이 함께 있다(GP-15)", () => {
  const gears = [
    makeGear({weight: 431, size: "S"}),
    makeGear({weight: 506, size: "L"}),
    makeGear({weight: 0, size: "M"}),
    makeGear({groupId: "other", name: "Dagger", weight: 453}),
    makeGear({groupId: "none", name: "Unknown", weight: 0}),
  ];
  const {html} = buildProductResponse({
    template: TEMPLATE,
    language: ENGLISH,
    key: "nemo_hornet",
    result: {documents: toDocs(gears.slice(0, 3)), ratings: [{ratingSum: 5, ratingCount: 1}],
      trips: [], error: null},
    catalog: buildCatalog(toDocs(gears)),
  });
  const range = "15.2 oz – 1 lb 1.8 oz (431–506 g)";
  const rangeInTitle = "<span>15.2 oz –</span> <span>1 lb 1.8 oz</span> <span>(431–506 g)</span>";
  const sentence = `The NEMO Hornet Osmo 2P weighs ${range}, depending on size.`;
  const [product] = readJsonLdBlocks(html);

  assert.equal(readLead(html), sentence);
  assert.equal(readDescription(html), sentence);
  assert.equal(product.description, sentence);
  assert.deepEqual(product.weight,
      {"@type": "QuantitativeValue", "unitCode": "GRM", "minValue": 431, "maxValue": 506});
  assert.ok(html.includes(`<p class="gp-weight">${rangeInTitle}</p>`));
  assert.ok(html.includes(`<th scope="row">Weight</th><td>${range}</td>`));
  assert.ok(html.includes("<td>S</td><td>15.2 oz (431 g)</td>"));
  assert.ok(html.includes("<td>M</td><td>No weight listed</td>"));
  assert.ok(html.includes("<td>L</td><td>1 lb 1.8 oz (506 g)</td>"));
  assert.ok(html.includes(`<span class="gp-row-meta">1 lb (453 g) · NEMO · Tent</span>`));
  assert.ok(html.includes(`<span class="gp-row-meta">No weight listed · NEMO · Tent</span>`));
  assert.doesNotMatch(html, /\d+g\b/);
});

test("영어 첫 문장: 온스가 같아도 그램이 갈리면 범위 문장, 0.1 oz 미만은 이스케이프한다(GP-15)", () => {
  const readEnglishLead = (gears) => readLead(buildProduct(gears, {language: ENGLISH}).html);

  assert.equal(
      readEnglishLead([
        makeGear({name: "Rope", weight: 100, size: "S"}),
        makeGear({name: "Rope", weight: 100.4, size: "L"}),
      ]),
      "The NEMO Rope weighs 3.5 oz (100–100.4 g), depending on size.",
  );
  assert.equal(readEnglishLead([makeGear({name: "Clip", weight: 1})]),
      "The NEMO Clip weighs &lt;0.1 oz (1 g).");
  assert.equal(readEnglishLead([makeGear({name: "Clip", weight: 0})]),
      "The weight of the NEMO Clip is not listed yet.");
});

test("출력 금지: 이미지·쿠팡·사용자 필드가 어느 언어에도 없다", () => {
  const gears = [makeGear(), makeGear({productUrl: "https://link.coupang.com/SECRET2"})];
  const catalog = buildCatalog(toDocs([...gears, makeGear({groupId: "nemo_other", name: "Other"})]));

  assert.doesNotMatch(JSON.stringify([catalog.brands, catalog.products]), /SECRET|coupang|http/);

  [KOREAN, ENGLISH, JAPANESE].forEach((language) => {
    const pages = [
      buildProduct(gears, {language, catalog}).html,
      buildBrandResponse({template: TEMPLATE, language, company: "nemo", catalog}).html,
    ];

    pages.forEach((html) => {
      assert.doesNotMatch(html, /SECRET|coupang/);
      // 이미지는 머리글 로고 하나뿐이다.
      assert.deepEqual(html.match(/<img\b[^>]*src="[^"]*"/g), [`<img src="/logo.png"`]);
    });
  });
  ["https://www.coupang.com/vp/1", "https://link.coupang.com/a/x", "https://coupa.ng/abc",
    "https://www.COUPA.NG/abc", "https://coupang.com./vp/1", "https://coupa.ng../x",
    "http://coupang.kr/"].forEach((url) => assert.equal(readProductUrl(url), "", url));
  assert.equal(readProductUrl("https://notcoupang.com/a"), "https://notcoupang.com/a");
  assert.equal(readProductUrl("javascript:alert(1)"), "");
});

test("이스케이프: 본문·메타·JSON-LD 가 깨지지 않는다", () => {
  const attack = `</script><script>alert("x")</script>`;
  const html = buildProduct([makeGear({
    nameKorean: attack, companyKorean: `<b>"니모"</b>`, colorKorean: attack,
    specs: {material: attack},
  })]).html;

  assert.doesNotMatch(html, /<script>alert/);
  assert.doesNotMatch(html, /<b>/);

  const jsonLd = /<script type="application\/ld\+json">([\s\S]*?)<\/script>/.exec(html);

  assert.ok(JSON.parse(jsonLd[1]).name.endsWith(attack));
  assert.doesNotMatch(serializeJsonLd({a: "<!--\u2028&"}), /[<&\u2028]/);
});

test("구조화 데이터: 별점이 있을 때만 Product, 없으면 ItemPage — 별점은 집계가 있을 때만, 가격 없음", () => {
  const readJsonLd = (html) => {
    const blocks = readJsonLdBlocks(html);

    assert.equal(blocks.length, 2);
    assert.equal(blocks[1]["@type"], "BreadcrumbList");

    return blocks[0];
  };
  const gears = [makeGear(), makeGear({weight: 1300})];
  const plain = readJsonLd(buildProduct(gears).html);

  // 별점 없는 Product 는 구글 제품 스니펫 오류가 된다.
  assert.equal(plain["@type"], "ItemPage");
  assert.equal(plain.mainEntity["@type"], "Thing");
  assert.equal(plain.mainEntity.name, "니모 호넷 오스모 2P");
  assert.match(plain.description, /1,180–1,300g/);
  assert.doesNotMatch(JSON.stringify(plain), /Product|offers|aggregateRating/);

  const rated = buildProduct(gears, {
    result: {ratings: [{ratingSum: 9, ratingCount: 2}, {ratingSum: 4, ratingCount: 1}, {}]},
  }).html;
  const product = readJsonLd(rated);

  assert.equal(product["@type"], "Product");
  assert.equal(product.brand.name, "니모");
  assert.deepEqual(product.weight,
      {"@type": "QuantitativeValue", "unitCode": "GRM", "minValue": 1180, "maxValue": 1300});
  assert.equal(product.aggregateRating.ratingValue, 4.3);
  assert.equal(product.aggregateRating.ratingCount, 3);
  assert.equal(product.offers, undefined);
  assert.match(rated, /4\.3 \/ 5 \(리뷰 3개\)/);
  assert.equal(summarizeRatings([{ratingCount: 0, ratingSum: 0}]), null);
});

test("스펙: 아는 라벨만, 한국어 값은 다른 언어에 싣지 않는다", () => {
  const specs = {
    capacity: 2, wallStructure: "더블월", shape: "돔", waterproofRating: "1200",
    vestibuleArea: 0, unknownKey: "x",
  };
  const options = {category: "tent", groupKey: "tent"};

  assert.deepEqual(buildSpecRows([specs], {...options, language: KOREAN}), [
    {label: "수용 인원", value: "2인"},
    {label: "월 구조", value: "더블월"},
    {label: "형태", value: "돔"},
    {label: "내수압", value: "1200mm"},
  ]);
  assert.deepEqual(buildSpecRows([specs], {...options, language: ENGLISH}), [
    {label: "Capacity", value: "2 person"},
    {label: "Waterproof rating", value: "1200mm"},
  ]);
  assert.deepEqual(
      buildSpecRows([{limitTemp: 0, fillMaterial: "down"}, {limitTemp: -5}],
          {category: "sleeping_bag", groupKey: "sleeping_bag", language: JAPANESE}),
      [{label: "中綿", value: "ダウン"}, {label: "下限温度", value: "-5°C / 0°C"}],
  );
});

test("스펙: 충전량은 영어만 온스를 함께 쓰고 그램 차례로 나열한다(GP-15)", () => {
  const build = (weights, language) => buildSpecRows(
      weights.map((fillWeight) => ({fillWeight})),
      {category: "sleeping_bag", groupKey: "sleeping_bag", language},
  ).map(({value}) => value);

  assert.deepEqual(build([500, "450", 1000, 500, 0], ENGLISH),
      ["15.9 oz (450 g) / 1 lb 1.6 oz (500 g) / 2 lb 3.3 oz (1,000 g)"]);
  assert.deepEqual(build([500, "450", 1000, 500, 0], KOREAN), ["450g / 500g / 1000g"]);
  assert.deepEqual(build([500, "450", 1000, 500, 0], JAPANESE), ["450g / 500g / 1000g"]);
  assert.deepEqual(build(["Approx. 500g", 300], ENGLISH),
      ["10.6 oz (300 g) / Approx. 500g"]);
  assert.deepEqual(build([0], ENGLISH), []);
});

test("관련 제품: 같은 카테고리 그룹에서 이 제품 다음 키부터 돌려 가며 12개", () => {
  const pad = (index) => String(index).padStart(2, "0");
  const catalog = buildCatalog(toDocs([
    ...Array.from({length: 20}, (_value, index) =>
      makeGear({groupId: `g${pad(index)}`, name: `Tent ${pad(index)}`})),
    makeGear({groupId: "bag", category: "backpack", name: "Bag"}),
    makeGear({groupId: "custom", isCustom: true, name: "Custom"}),
    makeGear({groupId: "light", weight: 0, name: "No Weight"}),
  ]));
  const list = (key) => getRelatedProducts(catalog, {key, company: "NEMO", category: "tarp"})
      .map((product) => product.key);

  assert.deepEqual(list("g00"), Array.from({length: 12}, (_value, index) => `g${pad(index + 1)}`));
  assert.deepEqual(list("g18").slice(0, 3), ["g19", "g00", "g01"]);

  // 색인 대상은 모두 같은 수의 링크를 받는다.
  const inbound = {};

  Array.from({length: 20}, (_value, index) => list(`g${pad(index)}`)).flat()
      .forEach((key) => {
        inbound[key] = (inbound[key] || 0) + 1;
      });
  assert.deepEqual(new Set(Object.values(inbound)), new Set([12]));
  assert.equal(Object.keys(inbound).length, 20);

  assert.match(buildProduct([makeGear({groupId: "g18"})], {key: "g18", catalog}).html,
      /href="\/gear\/g19"/);
});

test("중복 제품: canonical 은 대표, 목록·관련·사이트맵에서는 뺀다", () => {
  const copy = makeGear({groupId: "zz_copy", name: "HORNET™ Osmo-2P"});
  const documents = toDocs([makeGear(), makeGear(), copy, makeGear({groupId: "x", name: "Other"})]);
  const catalog = buildCatalog(documents);
  const page = buildProduct([copy], {key: "zz_copy", catalog}).html;

  assert.ok(page.includes(`<link rel="canonical" href="${WEB}/gear/nemo_hornet" />`));
  assert.match(page, /<meta name="robots" content="index, follow" \/>/);
  assert.doesNotMatch(page, /<link [^>]*hreflang=/);
  assert.doesNotMatch(page, /href="\/gear\/nemo_hornet"><span/);
  assert.match(buildProduct([makeGear()], {catalog}).html, /<link [^>]*hreflang="en"/);

  const brand = buildBrandResponse(
      {template: TEMPLATE, language: KOREAN, company: "nemo", catalog}).html;

  assert.doesNotMatch(brand, /zz_copy/);
  assert.match(brand, /제품은 2개입니다/);
  assert.ok(listGearSitemapPaths(catalog).every((path) => !path.includes("zz_copy")));

  // 무게 없는 중복은 대표가 색인 대상이어도 noindex.
  const bare = {...copy, weight: 0};
  const bareCatalog = buildCatalog(toDocs([makeGear(), bare]));

  assert.match(buildProduct([bare], {key: "zz_copy", catalog: bareCatalog}).html,
      /content="noindex, follow"/);
});

test("robots 는 요약의 판정을 쓰고, 요약에 없는 제품만 다시 센다", () => {
  // groupId 가 없는 문서 A(무게 있음)와 groupId 가 "A" 인 문서(무게 없음)는 요약에서 한 제품이다.
  const catalog = buildCatalog([
    {id: "A", data: makeGear({groupId: "", weight: 100})},
    {id: "B", data: makeGear({groupId: "A", weight: 0})},
  ]);

  assert.match(buildProduct([makeGear({groupId: "A", weight: 0})], {key: "A", catalog}).html,
      /content="index, follow"/);
  assert.ok(listGearSitemapPaths(catalog).includes("/gear/A"));
  assert.match(buildProduct([makeGear({groupId: "new"})], {key: "new", catalog}).html,
      /content="index, follow"/);
});

test("없음·오류·직접 등록 장비의 상태와 캐시", () => {
  const notFound = buildProduct([]);

  assert.equal(notFound.status, 404);
  assert.equal(notFound.cacheControl, SHORT_CACHE);
  assert.match(notFound.html, /content="noindex, follow"/);
  assert.equal(buildProduct([makeGear({isCustom: true})]).status, 404);
  assert.equal(
      buildProduct([makeGear({name: "", nameKorean: " ", nameJapanese: ""})]).status, 404);

  const failed = buildProduct([], {result: {error: new Error("x")}});

  assert.equal(failed.status, 503);
  assert.equal(failed.cacheControl, "no-store");
  assert.match(buildGearNotFoundResponse(null, ENGLISH).html, /couldn&#39;t find this gear/);
  assert.match(buildGearReadErrorResponse(null, JAPANESE).html, /<html lang="ja">/);
});

test("템플릿·부가 정보를 못 읽은 페이지는 짧게 캐시한다", () => {
  assert.equal(buildProduct([makeGear()], {template: null}).cacheControl, SHORT_CACHE);
  assert.equal(
      buildProduct([makeGear()], {catalog: null}).cacheControl, SHORT_CACHE);
  assert.equal(
      buildProduct([makeGear()], {result: {ratings: null}}).cacheControl, SHORT_CACHE);
});

test("변형 문서 id 로 들어오면 제품 페이지로 보낸다", () => {
  const documents = [{id: "doc1", data: makeGear()}];

  assert.equal(getRedirectPath(ENGLISH, "doc1", documents), "/en/gear/nemo_hornet");
  assert.equal(getRedirectPath(KOREAN, "nemo_hornet", documents), null);
  assert.equal(
      getRedirectPath(KOREAN, "doc1", [{id: "doc1", data: makeGear({groupId: ""})}]), null);
});

test("템플릿: 앱 번들과 root 를 빼고 GA 는 남긴다", () => {
  const prepared = prepareTemplate(TEMPLATE, ENGLISH);

  assert.doesNotMatch(prepared, /type="module"|modulepreload|id="root"/);
  assert.match(prepared, /googletagmanager/);
  assert.match(prepared, /<html lang="en">/);
  assert.match(prepareTemplate("<html><head></head></html>", JAPANESE), /<html lang="ja">/);
});

// --- 브랜드·목록 ---

test("브랜드 페이지: 카테고리별 목록, 없는 브랜드 404, 요약 없음 503, 500개까지", () => {
  const catalog = buildCatalog(toDocs([
    makeGear(),
    makeGear({groupId: "nemo_tensor", nameKorean: "텐서", category: "mat", weight: 400}),
  ]));
  const page = buildBrandResponse({template: TEMPLATE, language: KOREAN, company: "nemo", catalog});

  assert.equal(page.status, 200);
  assert.match(page.html, /<h1 class="gp-title">니모\(NEMO\) 장비 무게 목록<\/h1>/);
  assert.match(page.html, /href="\/gear\/nemo_tensor"><span class="gp-name">텐서<\/span><span class="gp-row-meta">400g · 니모 · 매트/);
  assert.match(page.html, /content="index, follow"/);

  const base = {template: TEMPLATE, language: KOREAN, company: "nemo"};

  assert.equal(buildBrandResponse({...base, company: "msr", catalog}).status, 404);
  assert.equal(buildBrandResponse({...base, catalog: null}).status, 503);

  const many = buildCatalog(toDocs(Array.from({length: 510}, (_value, index) =>
    makeGear({groupId: `g${index}`, name: `Tent ${index}`}))));
  const html = buildBrandResponse({...base, catalog: many}).html;

  assert.equal((html.match(/<li>/g) || []).length, 500);
  assert.match(html, /510개입니다\. 카테고리별로는 텐트 510개입니다\. 이 페이지에는 500개만 보여요/);
});

test("브랜드: 대소문자·공백만 다른 표기를 한 페이지로 모은다", () => {
  assert.equal(getBrandKey(" Black  Diamond"), "black-diamond");
  assert.equal(getBrandKey("Arc'teryx"), "arcteryx");
  assert.equal(getBrandKey("Snow Peak"), "snowpeak");
  assert.equal(getBrandKey("Therm-a-Rest"), "thermarest");
  assert.equal(getBrandRedirectPath(KOREAN, "therm-a-rest"), "/gear/brand/thermarest");
  assert.equal(formatBrandName("arcteryx"), "Arc'teryx");
  assert.equal(formatBrandName("snowpeak"), formatBrandName("Snow Peak"));
  assert.equal(getBrandRedirectPath(ENGLISH, "Black Diamond"), "/en/gear/brand/black-diamond");
  assert.equal(getBrandRedirectPath(KOREAN, "NEMO"), "/gear/brand/nemo");
  assert.equal(getBrandRedirectPath(KOREAN, "nemo"), null);

  const documents = toDocs([
    makeGear({groupId: "a", company: "nemo", name: "Tensor", nameKorean: "텐서"}),
    makeGear({groupId: "a", company: "NEMO", name: "Tensor", nameKorean: "텐서"}),
    makeGear({groupId: "b", company: "NEMO"}),
    makeGear({groupId: "e", company: "nemo", name: "Dagger"}),
    makeGear({groupId: "c", company: "black-diamond", companyKorean: "블랙다이아몬드"}),
    makeGear({groupId: "d", name: "Spot", company: "Black Diamond", companyKorean: "블랙다이아몬드"}),
  ]);
  const catalog = buildCatalog(documents);

  assert.deepEqual(
      catalog.brands.map(({key, company, productCount}) => [key, company, productCount]),
      [["black-diamond", "black-diamond", 2], ["nemo", "nemo", 3]],
  );
  assert.equal(listGearSitemapPaths(catalog)
      .filter((path) => path.startsWith("/gear/brand/")).length, 2);

  const page = buildBrandResponse({
    template: TEMPLATE, language: ENGLISH, company: "nemo", catalog,
  }).html;

  assert.match(page, /<h1 class="gp-title">NEMO /);
  assert.match(page, new RegExp(`rel="canonical" href="${WEB}/en/gear/brand/nemo"`));
  // 제품 페이지의 브랜드 링크도 정규 주소다.
  assert.match(buildProduct([makeGear({company: "NEMO"})]).html, /href="\/gear\/brand\/nemo"/);
});

test("브랜드: 카탈로그 오타를 합치고 영문 표기는 바른 철자로 고정한다", () => {
  const misspelled = {company: "westen-mountaineering", companyKorean: "웨스턴마운티니어링"};
  const catalog = buildCatalog(toDocs([
    makeGear({...misspelled, groupId: "a", name: "UltraLite"}),
    makeGear({...misspelled, groupId: "b", name: "VersaLite"}),
    makeGear({...misspelled, company: "Western Mountaineering", groupId: "c", name: "MegaLite"}),
  ]));
  const build = (language) => buildBrandResponse({
    template: TEMPLATE, language, company: "western-mountaineering", catalog,
  }).html;

  assert.equal(getBrandRedirectPath(KOREAN, "westen-mountaineering"),
      "/gear/brand/western-mountaineering");
  assert.deepEqual(catalog.brands.map(({key, productCount}) => [key, productCount]),
      [["western-mountaineering", 3]]);
  assert.match(build(ENGLISH), /<h1 class="gp-title">Western Mountaineering Gear Weights<\/h1>/);
  assert.match(build(KOREAN),
      /<h1 class="gp-title">웨스턴마운티니어링\(Western Mountaineering\) 장비/);
  assert.doesNotMatch(build(ENGLISH), /westen/i);
});

test("영어 브랜드 제목·링크: Gear 로 끝나는 브랜드에 Gear 를 겹쳐 쓰지 않는다(GP-15)", () => {
  const text = GEAR_TEXT[ENGLISH];

  assert.equal(text.brandTitle("Durston Gear"), "Durston Gear Weights");
  assert.equal(text.brandTitle("Hyperlite Mountain Gear"), "Hyperlite Mountain Gear Weights");
  assert.equal(text.brandTitle("Zpacks"), "Zpacks Gear Weights");
  assert.equal(text.brandTitle("Topgear"), "Topgear Gear Weights");
  assert.equal(text.brandLink("Durston Gear"), "All Durston Gear products");
  assert.equal(text.brandLink("Zpacks"), "All Zpacks gear");

  const gears = [makeGear({company: "durston-gear", companyKorean: "", name: "X-Mid 1"})];
  const brandPage = buildBrand(gears, {language: ENGLISH, company: "durston-gear"});
  const productPage = buildProduct(gears, {language: ENGLISH}).html;

  assert.equal(readTitle(brandPage), "Durston Gear Weights | useless");
  assert.equal(readHeading(brandPage), "Durston Gear Weights");
  assert.equal(readJsonLdBlocks(brandPage)[0].name, "Durston Gear Weights");
  assert.match(brandPage, /<span class="gp-row-meta">2 lb 9\.6 oz \(1,180 g\) · Durston Gear · Tent/);
  assert.match(productPage, />All Durston Gear products<\/a>/);
  assert.doesNotMatch(brandPage + productPage, /gear gear/i);
});

test("시험용 문서(브랜드·이름이 test)는 페이지·목록·사이트맵에 없다", () => {
  const gears = [
    makeGear({company: "Test", groupId: "t1"}),
    makeGear({name: "test", groupId: "t2"}),
    makeGear({nameKorean: "TEST ", groupId: "t3"}),
  ];

  gears.forEach((gear) => assert.equal(buildProduct([gear]).status, 404));
  assert.deepEqual(buildCatalog(toDocs(gears)).products, []);
  assert.deepEqual(buildCatalog(toDocs(gears)).brands, []);
  assert.equal(buildProduct([makeGear({name: "Test Pilot Pack"})]).status, 200);
});

test("일본어 브랜드 표기: 표에 있는 브랜드만 전각 괄호로 병기한다(GP-12)", () => {
  const label = (company, language = JAPANESE) =>
    getBrandLabel({company, companyKorean: "가나"}, language);

  assert.equal(label("montbell"), "モンベル（Montbell）");
  assert.equal(label("Snow Peak"), "スノーピーク（Snow Peak）");
  assert.equal(label("yamatomichi"), "山と道（Yamatomichi）");
  assert.equal(label("hmg"), "ハイパーライトマウンテンギア（Hyperlite Mountain Gear）");
  assert.equal(label("SEALSON"), "SEALSON");
  assert.equal(label("montbell", KOREAN), "가나(Montbell)");
  assert.equal(label("montbell", ENGLISH), "Montbell");
  assert.equal(JAPANESE_BRAND_LABELS.size, 43);
  // 표의 키는 모두 정규 키다 — 아니면 찾지 못한다.
  [...JAPANESE_BRAND_LABELS.keys()].forEach((key) => assert.equal(getBrandKey(key), key));
  // 공유 배낭 화면도 쓰는 표기는 그대로다.
  assert.equal(getDisplayBrand({company: "montbell"}, JAPANESE), "Montbell");
});

test("일본어 제품 페이지: 제목·브랜드 행은 병기, H1·첫 문단·구조화 데이터는 일본어만(GP-12)", () => {
  const read = (overrides) => {
    const {html} = buildProduct([makeGear({company: "snowpeak", ...overrides})], {language: JAPANESE});

    return {html, title: readTitle(html).replace(" の重量・スペック | useless", ""),
      heading: readHeading(html)};
  };
  const {html, title, heading} = read({nameJapanese: "アメニティドーム"});

  assert.equal(title, "スノーピーク（Snow Peak）アメニティドーム");
  assert.ok(html.includes(`<meta property="og:title" content="${title} `));
  assert.ok(html.includes(`<a href="/ja/gear/brand/snowpeak">スノーピーク（Snow Peak）</a></td>`));
  assert.equal(heading, "スノーピーク アメニティドーム");
  assert.equal(readLead(html), "スノーピーク アメニティドームの重量は1,180gです。");
  assert.equal(html.slice(html.indexOf("<body")).split("Snow Peak").length - 1, 1);
  assert.doesNotMatch(JSON.stringify(readJsonLdBlocks(html)), /Snow Peak/);

  // 이름이 브랜드로 시작하면 두 번 쓰지 않는다. 앞의 영문은 일본어 표기로 바꾼다.
  [
    ["Snow Peak Tool Box", "スノーピーク Tool Box", "スノーピーク（Snow Peak）Tool Box"],
    ["SnowPeak Tool Box", "スノーピーク Tool Box", "スノーピーク（Snow Peak）Tool Box"],
    ["スノーピーク トートバック", "スノーピーク トートバック", "スノーピーク（Snow Peak）トートバック"],
    ["スノーピークコット", "スノーピークコット", "スノーピーク（Snow Peak）コット"],
    ["Snow Peaks Tool", "スノーピーク Snow Peaks Tool", "スノーピーク（Snow Peak）Snow Peaks Tool"],
    ["コット Snow Peak 限定", "スノーピーク コット Snow Peak 限定", "スノーピーク コット Snow Peak 限定"],
  ].forEach(([nameJapanese, expectedHeading, expectedTitle]) => {
    const page = read({nameJapanese});

    assert.equal(page.heading, expectedHeading);
    assert.equal(page.title, expectedTitle);
  });
});

test("일본어 브랜드 페이지·목록: 병기 자리와 정렬(GP-12)", () => {
  const gears = [
    makeGear({groupId: "a", company: "montbell", nameJapanese: "ステラリッジ"}),
    makeGear({groupId: "b", company: "montbell", nameJapanese: "", name: "Montbell Pad"}),
    makeGear({groupId: "c", company: "arcteryx"}),
    makeGear({groupId: "d", company: "zzz"}),
  ];
  const html = buildBrand(gears, {language: JAPANESE, company: "montbell"});

  assert.equal(readTitle(html), "モンベル（Montbell）のギア重量一覧 | useless");
  assert.equal(readHeading(html), "モンベル（Montbell）のギア重量一覧");
  assert.equal(readLead(html),
      "uselessのカタログにはモンベル（Montbell）の製品が2件あります。 カテゴリー別では、テント2件です。");
  assert.equal(readDescription(html), readLead(html));
  assert.match(html, /<span class="gp-name">ステラリッジ<\/span><span class="gp-row-meta">1,180g · モンベル · テント/);
  assert.match(html, /<span class="gp-name">モンベル Pad<\/span>/);
  assert.doesNotMatch(JSON.stringify(readJsonLdBlocks(html)), /Montbell/);

  const index = buildIndexResponse({
    template: TEMPLATE, language: JAPANESE, catalog: buildCatalog(toDocs(gears)),
  }).html;

  assert.deepEqual([...index.matchAll(/<span class="gp-name">([^<]*)</g)].map((match) => match[1]),
      ["Zzz", "アークテリクス（Arc&#39;teryx）", "モンベル（Montbell）"]);
});

test("브랜드 첫 문단: 텐트·침낭·배낭·매트 차례로 카테고리별 제품 수를 적는다(GP-13)", () => {
  const tents = makeProducts("Tent", [1000, 1100, 1490]);
  const gears = [
    ...makeProducts("Towel", [100, 200], {category: "towel"}),
    ...makeProducts("Mat", [300], {category: "mat"}),
    // 같은 그룹이지만 텐트·배낭·매트가 아닌 것은 세지 않는다.
    ...makeProducts("Tarp", [250], {category: "tarp"}),
    ...makeProducts("Pouch", [30, 40], {category: "pouch"}),
    ...makeProducts("Pillow", [60], {category: "pillow"}),
    ...makeProducts("Pack", [500, 600], {category: "backpack"}),
    ...makeProducts("Bag", [700, 800], {category: "sleeping_bag"}),
    ...tents,
    // 무게를 모르는 제품도 제품이다.
    makeGear({groupId: "none", name: "No Weight", weight: 0}),
  ];
  const lead = (list, language) => {
    const html = buildBrand(list, {language});
    const text = readLead(html);

    assert.equal(readDescription(html), text);
    // 무게 통계는 쓰지 않는다.
    assert.doesNotMatch(html, /중앙값|평균|median|average|中央値|平均|<table/i);

    return text;
  };

  assert.equal(lead(gears, JAPANESE),
      "uselessのカタログにはニーモ（NEMO）の製品が15件あります。 " +
      "カテゴリー別では、テント4件、寝袋2件、バックパック2件、マット1件です。");
  assert.equal(lead(gears, KOREAN),
      "useless 카탈로그에 있는 니모(NEMO) 제품은 15개입니다. " +
      "카테고리별로는 텐트 4개, 침낭 2개, 배낭 2개, 매트 1개입니다.");
  assert.equal(lead(gears, ENGLISH),
      "The useless app&#39;s catalog lists 15 NEMO products. " +
      "Tents: 4, sleeping bags: 2, backpacks: 2, sleeping pads: 1.");
  // 없는 그룹은 빼고, 넷 다 없으면 문장을 붙이지 않는다.
  assert.match(lead(tents, KOREAN), /카테고리별로는 텐트 3개입니다\.$/);
  assert.equal(lead(makeProducts("Cup", [100, 200], {category: "cup"}), KOREAN),
      "useless 카탈로그에 있는 니모(NEMO) 제품은 2개입니다.");
});

test("브랜드 나열: 카테고리 순서로 모은 뒤 500개를 자르고, 수는 전체에서 센다(GP-13)", () => {
  const html = buildBrand([
    ...makeProducts("A", Array.from({length: 510}, () => 300), {category: "mat"}),
    ...makeProducts("Z", [1000, 1100, 1200, 1300, 1400]),
  ]);
  const names = [...html.matchAll(/<span class="gp-name">([^<]*)</g)].map((match) => match[1]);

  assert.equal(names.length, 500);
  assert.deepEqual(names.slice(0, 6), ["Z 0", "Z 1", "Z 2", "Z 3", "Z 4", "A 0"]);
  assert.match(html,
      /515개입니다\. 카테고리별로는 텐트 5개, 매트 510개입니다\. 이 페이지에는 500개만 보여요</);
  // 메타 설명에는 화면 안내를 넣지 않는다.
  assert.match(readDescription(html), /매트 510개입니다\.$/);
});

test("구조화 데이터: 브랜드 페이지의 ItemList 는 색인 대상만 50개까지(GP-13)", () => {
  const gears = [
    makeGear({groupId: "ko-only", name: "호넷", nameKorean: "가 호넷", nameJapanese: ""}),
    makeGear({groupId: "none", name: "No Weight", weight: 0}),
    ...makeProducts("T", Array.from({length: 55}, (_value, index) => 1000 + index)),
  ];
  const catalog = buildCatalog(toDocs(gears));
  const indexable = new Set(listGearSitemapPaths(catalog).map((path) => `${WEB}${path}`));

  [[KOREAN, ""], [ENGLISH, "/en"], [JAPANESE, "/ja"]].forEach(([language, prefix]) => {
    const [page, crumbs, ...rest] = readJsonLdBlocks(buildBrandResponse(
        {template: TEMPLATE, language, company: "nemo", catalog}).html);
    const items = page.mainEntity.itemListElement;
    const url = `${WEB}${prefix}/gear/brand/nemo`;

    assert.deepEqual(rest, []);
    assert.equal(page["@type"], "CollectionPage");
    assert.equal(page.url, url);
    assert.ok(page.name.length > 0 && page.description.length > 0);
    assert.equal(page.mainEntity["@type"], "ItemList");
    assert.equal(items.length, 50);
    assert.deepEqual(items.map(({position}) => position),
        Array.from({length: 50}, (_value, index) => index + 1));
    items.forEach((item) => assert.ok(indexable.has(item.url), item.url));
    assert.equal(items.some((item) => item.url.endsWith("/ko-only")), language === KOREAN);
    assert.equal(crumbs["@type"], "BreadcrumbList");
    assert.deepEqual(crumbs.itemListElement.map(({position, name, item}) => [position, name, item]), [
      [1, GEAR_TEXT[language].allBrands, `${WEB}${prefix}/gear`],
      [2, {ko: "니모", en: "NEMO", ja: "ニーモ"}[language], url],
    ]);
  });

  // 색인 대상이 없으면 빈 목록을 내지 않는다.
  const [page] = readJsonLdBlocks(buildBrand([makeGear({nameJapanese: ""})], {language: JAPANESE}));

  assert.equal(page.mainEntity, undefined);
});

test("구조화 데이터: 제품의 이동 경로와 브랜드 목록(GP-13)", () => {
  const readCrumbs = (overrides, language) =>
    readJsonLdBlocks(buildProduct([makeGear(overrides)], {language}).html)[1].itemListElement
        .map(({position, name, item}) => [position, name, item]);

  assert.deepEqual(readCrumbs({}, JAPANESE), [
    [1, "すべてのブランド", `${WEB}/ja/gear`],
    [2, "ニーモ", `${WEB}/ja/gear/brand/nemo`],
    [3, "ニーモ ホーネット オズモ 2P", `${WEB}/ja/gear/nemo_hornet`],
  ]);
  assert.deepEqual(readCrumbs({company: "", companyKorean: ""}), [
    [1, "모든 브랜드", `${WEB}/gear`],
    [2, "호넷 오스모 2P", `${WEB}/gear/nemo_hornet`],
  ]);

  const catalog = buildCatalog(toDocs([
    makeGear(), makeGear({groupId: "m", company: "msr", nameJapanese: ""}),
    makeGear({groupId: "z", company: "zzz", weight: 0}),
  ]));
  const readList = (language) => {
    const [page, ...rest] = readJsonLdBlocks(
        buildIndexResponse({template: TEMPLATE, language, catalog}).html);

    assert.deepEqual(rest, []);
    assert.equal(page["@type"], "CollectionPage");

    return page.mainEntity.itemListElement.map(({name, url}) => [name, url]);
  };

  assert.deepEqual(readList(ENGLISH), [
    ["MSR", `${WEB}/en/gear/brand/msr`], ["NEMO", `${WEB}/en/gear/brand/nemo`],
  ]);
  assert.deepEqual(readList(JAPANESE), [["ニーモ", `${WEB}/ja/gear/brand/nemo`]]);
});

test("브랜드 페이지·목록: 한국어 이름에 영문을 병기하고 제품 행과 정렬은 그대로 둔다", () => {
  const catalog = buildCatalog(toDocs([
    makeGear({groupId: "a", company: "zzz", companyKorean: "가나"}),
    // `가나(ZZZ)` 로 정렬하면 `가나 다` 와 순서가 뒤바뀔 수 있다.
    makeGear({groupId: "b", company: "aaa", companyKorean: "가나 다"}),
    makeGear({groupId: "c", company: "bbb", companyKorean: "나라"}),
  ]));
  const page = buildBrandResponse({template: TEMPLATE, language: KOREAN, company: "zzz", catalog}).html;

  assert.match(page, /<title>가나\(Zzz\) 장비 무게 목록 \| useless<\/title>/);
  assert.match(page, /<p class="gp-lead">useless 카탈로그에 있는 가나\(Zzz\) 제품은 1개입니다\./);
  assert.match(page, /<span class="gp-row-meta">1,180g · 가나 · /);

  const listNames = (language) =>
    [...buildIndexResponse({template: TEMPLATE, language, catalog}).html
        .matchAll(/<span class="gp-name">([^<]*)</g)].map((match) => match[1]);

  assert.deepEqual(listNames(KOREAN), ["가나(Zzz)", "가나 다(Aaa)", "나라(Bbb)"]);
  assert.deepEqual(listNames(ENGLISH), ["Aaa", "Bbb", "Zzz"]);
});

// --- 목록·사이트맵 ---

test("브랜드 목록: 요약에서 그리고, 요약이 없으면 503", () => {
  const catalog = buildCatalog(toDocs([
    makeGear(), makeGear({groupId: "m", company: "msr", weight: 0}),
  ]));
  const index = buildIndexResponse({template: TEMPLATE, language: ENGLISH, catalog});

  assert.match(index.html, /href="\/en\/gear\/brand\/nemo"><span class="gp-name">NEMO<\/span>/);
  assert.match(index.html, /2 products from 2 brands/);
  assert.equal(buildIndexResponse({template: TEMPLATE, language: ENGLISH, catalog: null}).status, 503);
});

test("장비 사이트맵: 색인 대상만, 나눠도 빠짐이 없다", () => {
  const catalog = buildCatalog(toDocs([
    makeGear({groupId: "a&b"}),
    makeGear({groupId: "b", name: "Dagger", nameJapanese: ""}),
    makeGear({groupId: "c", name: "Dragonfly", weight: 0}),
  ]));
  const paths = listGearSitemapPaths(catalog);

  assert.deepEqual(paths, [
    "/gear", "/en/gear", "/ja/gear",
    "/gear/brand/nemo", "/en/gear/brand/nemo", "/ja/gear/brand/nemo",
    "/gear/a%26b", "/en/gear/a%26b", "/ja/gear/a%26b",
    "/gear/b", "/en/gear/b",
  ]);
  assert.equal(getGearSitemapCount(catalog, 4), 3);
  assert.deepEqual([1, 2, 3].flatMap((page) => getGearSitemapPaths(catalog, page, 4)), paths);
  assert.deepEqual(getGearSitemapPaths(catalog, 4, 4), []);
});

test("장비 사이트맵 응답: 20,000개로 나누고 없는 파일은 404, 실패는 503", () => {
  const catalog = {
    brands: [],
    products: Array.from({length: 20000}, (_value, index) =>
      ({key: `g${index}`, languages: ["ko"]})),
  };
  const first = buildGearSitemapResponse(catalog, 1);

  assert.equal(getGearSitemapCount(catalog), 2);
  assert.equal((first.body.match(/<url>/g) || []).length, 20000);
  assert.equal(first.cacheControl, SITEMAP_CACHE);
  assert.equal((buildGearSitemapResponse(catalog, 2).body.match(/<url>/g) || []).length, 3);

  const missing = buildGearSitemapResponse(catalog, 3);

  assert.equal(missing.status, 404);
  assert.equal(missing.cacheControl, SHORT_CACHE);

  const failed = buildGearSitemapResponse(null, 1);

  assert.equal(failed.status, 503);
  assert.equal(failed.cacheControl, "no-store");
});

// --- 읽기·요청 처리 ---

// where·select·limit·get 과 doc().get() 만 흉내 낸다.
const createFakeCollection = ({byGroup = [], byId = null}) => {
  const calls = [];
  const query = {
    where: (...args) => (calls.push(["where", ...args]), query),
    select: (...fields) => (calls.push(["select", ...fields]), query),
    limit: (count) => (calls.push(["limit", count]), query),
    get: async () => ({
      empty: byGroup.length === 0,
      docs: byGroup.map(({id, data}) => ({id, data: () => data})),
    }),
    doc: (id) => ({
      get: async () => {
        calls.push(["doc", id]);

        return {id, exists: byId !== null, data: () => byId};
      },
    }),
  };

  return {collection: query, calls};
};

test("변형 조회: groupId 로 찾으면 끝, 없을 때만 문서 id 로 찾는다", async () => {
  const grouped = createFakeCollection({byGroup: toDocs([makeGear()])});

  assert.equal((await readVariants("nemo_hornet", grouped.collection)).length, 1);
  assert.deepEqual(grouped.calls[0], ["where", "groupId", "==", "nemo_hornet"]);
  assert.deepEqual(grouped.calls.at(-1), ["limit", 60]);
  assert.doesNotMatch(JSON.stringify(grouped.calls), /"imageUrl"|coupangUrl|bags/);
  assert.ok(grouped.calls.find(([name]) => name === "select").includes("officialLinks"));

  const single = createFakeCollection({byId: makeGear({groupId: ""})});
  const [document] = await readVariants("doc1", single.collection);

  assert.deepEqual(single.calls.at(-1), ["doc", "doc1"]);
  assert.equal(document.id, "doc1");
  assert.equal(document.data.weight, 1180);
  // 단건 읽기에도 일반 이미지·쿠팡 주소·사용자 필드를 남기지 않는다(제품 링크 미리보기만 예외, GP-11).
  const {productImageUrl, ...rest} = document.data;

  assert.equal(productImageUrl, "https://img.example/SECRET-PRODUCT.jpg");
  assert.doesNotMatch(JSON.stringify(rest), /SECRET/);

  assert.deepEqual(await readVariants("none", createFakeCollection({}).collection), []);
});

test("제품 읽기: 같은 제품은 한 번만 읽고, 실패는 캐시하지 않는다", async () => {
  let clock = 0;
  let calls = 0;
  let ratingCalls = 0;
  let isFailing = false;
  let areRatingsFailing = false;
  const read = createProductReader({
    readProductVariants: async (key) => {
      calls += 1;

      if (isFailing) {
        throw new Error("down");
      }

      return key === "none" ? [] : toDocs([makeGear({groupId: key})]);
    },
    readProductRatings: async (ids) => {
      ratingCalls += 1;
      assert.deepEqual(ids, ["d0"]);

      if (areRatingsFailing) {
        throw new Error("down");
      }

      return [{ratingSum: 5, ratingCount: 1}];
    },
    readProductTrips: async (ids) => {
      assert.deepEqual(ids, ["d0"]);

      return [{id: "t1", data: {name: "설악산", totalWeight: 5400, nights: 1}}];
    },
    now: () => clock,
  });

  const [first] = await Promise.all([read("a"), read("a"), read("a")]);

  assert.equal(first.ratings.length, 1);
  await read("a");
  assert.deepEqual([calls, ratingCalls], [1, 1]);

  clock = 10 * 60 * 1000;
  await read("a");
  assert.equal(calls, 2);

  // 없는 키도 캐시하고 별점은 읽지 않는다.
  await read("none");
  await read("none");
  assert.deepEqual([calls, ratingCalls], [3, 2]);

  // 200개를 넘으면 가장 오래 안 쓴 것부터 버린다.
  for (let index = 0; index < 200; index += 1) {
    await read(`k${index}`);
  }

  await read("a");
  assert.equal(calls, 204);

  isFailing = true;
  assert.ok((await read("b")).error);
  isFailing = false;
  areRatingsFailing = true;
  assert.equal((await read("b")).ratings, null);
  areRatingsFailing = false;
  assert.equal((await read("b")).ratings.length, 1);
  assert.equal(calls, 207);
});

const callHandler = async (path, options = {}) => {
  const documents = options.documents || toDocs([makeGear()]);
  const catalog = options.catalog === undefined ? buildCatalog(documents) : options.catalog;
  const reads = [];
  const previews = [];
  const response = {headers: {}, status: 0, body: "", location: ""};
  const res = {
    set: (name, value) => {
      response.headers[name] = value;
    },
    status: (status) => {
      response.status = status;

      return res;
    },
    send: (body) => {
      response.body = body;
    },
    redirect: (status, location) => {
      response.status = status;
      response.location = location;
    },
  };

  await createGearHandler({
    readTemplate: async () => TEMPLATE,
    readCatalog: async (waitMs) => {
      assert.ok(waitMs > 0 && waitMs <= 10000);

      return catalog;
    },
    readProduct: async (key) => {
      reads.push(key);

      return {documents: [], ratings: [], error: null, ...(options.result || {documents})};
    },
    readPreview: async (url) => {
      previews.push(url);

      return options.preview || "";
    },
  })({method: options.method || "GET", path}, res);

  return {...response, reads, previews, cache: response.headers["Cache-Control"]};
};

test("요청 처리: 200 과 캐시, 목록·브랜드·사이트맵은 제품을 읽지 않는다", async () => {
  const product = await callHandler("/gear/nemo_hornet");

  assert.deepEqual([product.status, product.cache, product.reads],
      [200, HTML_CACHE, ["nemo_hornet"]]);

  for (const [path, cache] of [["/gear", HTML_CACHE], ["/en/gear/brand/nemo", HTML_CACHE],
    ["/sitemap-gear-1.xml", SITEMAP_CACHE]]) {
    const page = await callHandler(path);

    assert.deepEqual([page.status, page.cache, page.reads], [200, cache, []], path);
  }

  assert.equal((await callHandler("/gear", {method: "HEAD"})).status, 200);
});

const readCard = (html) => {
  const [card, href] = /<a class="gp-product-preview" href="([^"]*)"[\s\S]*?<\/a>/.exec(html) || [];

  return card ? {
    href,
    rel: /rel="([^"]*)"/.exec(card)[1],
    image: (/<img src="([^"]*)"/.exec(card) || [])[1] || "",
    label: /<span>([^<]*)<\/span>/.exec(card)[1],
  } : null;
};

const callCard = async (path, gears, options = {}) => {
  const page = await callHandler(path, {...options, documents: toDocs(gears)});

  assert.equal(page.status, 200);

  return {card: readCard(page.body), previews: page.previews, body: page.body};
};

const PRODUCT_PATHS = ["/gear/nemo_hornet", "/en/gear/nemo_hornet", "/ja/gear/nemo_hornet"];
const [KOREAN_PATH, ENGLISH_PATH, JAPANESE_PATH] = PRODUCT_PATHS;
const REL = "nofollow noopener";

test("GP-11 한국어: officialLinks 가 있어도 productUrl 과 그 이미지를 쓴다", async () => {
  const gear = makeGear({
    company: "arcteryx",
    productUrl: "https://thegearshop.co.kr/a?b=1&c=2",
    officialLinks: {us: {url: "https://arcteryx.com/us/en/a"}},
  });
  const card = {
    href: "https://thegearshop.co.kr/a?b=1&amp;c=2",
    rel: REL,
    image: gear.productImageUrl,
    label: "제품 페이지 보기",
  };

  assert.deepEqual((await callCard(KOREAN_PATH, [gear])).card, card);

  const {productImageUrl, ...withoutImage} = gear;
  const loaded = await callCard(KOREAN_PATH, [withoutImage], {preview: "https://img.example/og.jpg"});

  assert.ok(productImageUrl);
  assert.deepEqual(loaded.previews, ["https://thegearshop.co.kr/a?b=1&c=2"]);
  assert.deepEqual(loaded.card, {...card, image: "https://img.example/og.jpg"});
  assert.equal((await callCard(KOREAN_PATH, [makeGear({productUrl: ""})])).card, null);
});

test("GP-11 영어·일본어: 나라별 공식 제품 페이지와 그 링크의 이미지", async () => {
  const gear = makeGear({
    company: "soto",
    productUrl: "https://shop.example.kr/a",
    officialLinks: {
      us: {url: "https://sotooutdoors.com/a?b=1&c=2", imageUrl: "https://img.example/us.jpg"},
      jp: {url: "https://soto.shinfuji.co.jp/a"},
    },
  });
  const english = await callCard(ENGLISH_PATH, [gear]);

  assert.deepEqual(english.card, {
    href: "https://sotooutdoors.com/a?b=1&amp;c=2",
    rel: REL,
    image: "https://img.example/us.jpg",
    label: "View product page",
  });
  assert.deepEqual(english.previews, []);

  // 저장된 이미지가 없으면 그 링크에서 읽는다. 다른 링크의 이미지는 쓰지 않는다.
  const japanese = await callCard(JAPANESE_PATH, [gear], {preview: "https://img.example/jp.jpg"});

  assert.deepEqual(japanese.previews, ["https://soto.shinfuji.co.jp/a"]);
  assert.deepEqual(japanese.card, {
    href: "https://soto.shinfuji.co.jp/a",
    rel: REL,
    image: "https://img.example/jp.jpg",
    label: "製品ページを見る",
  });
  assert.doesNotMatch(english.body + japanese.body, /shop\.example\.kr|SECRET/);
});

test("GP-11 영어·일본어: 공식 홈은 이미지 없이 브랜드 이름으로 보인다", async () => {
  const gears = [makeGear({
    company: "arcteryx", companyKorean: "아크테릭스", productUrl: "https://thegearshop.co.kr/a",
  })];
  const options = {preview: "https://img.example/og.jpg"};
  const english = await callCard(ENGLISH_PATH, gears, options);
  const japanese = await callCard(JAPANESE_PATH, gears, options);

  assert.deepEqual([english.previews, japanese.previews], [[], []]);
  assert.deepEqual(english.card, {
    href: "https://arcteryx.com/us/en",
    rel: REL,
    image: "",
    label: "Arc&#39;teryx official site",
  });
  assert.deepEqual(japanese.card, {
    href: "https://arcteryx.jp/",
    rel: REL,
    image: "",
    label: "アークテリクス 公式サイト",
  });
});

test("GP-11 영어·일본어: 모르는 브랜드와 쿠팡 주소는 링크가 없다", async () => {
  for (const path of [ENGLISH_PATH, JAPANESE_PATH]) {
    const unknown = await callCard(path, [makeGear({company: "nobrand"})]);

    assert.deepEqual([unknown.card, unknown.previews], [null, []]);
  }

  const coupang = "https://link.coupang.com/a";

  for (const path of PRODUCT_PATHS) {
    const {body} = await callCard(path, [makeGear({
      productUrl: coupang, officialLinks: {us: {url: coupang}, jp: {url: coupang}},
    })]);

    assert.doesNotMatch(body, /coupang/);
  }
});

test("GP-11 깨진 officialLinks 로도 페이지가 나온다", async () => {
  for (const officialLinks of [null, "x", [null], {us: null}, {us: {url: 3, imageUrl: {}}}]) {
    for (const path of PRODUCT_PATHS) {
      await callCard(path, [makeGear({officialLinks, productUrl: {}, productImageUrl: []})]);
    }
  }
});

test("요청 처리: 301 은 변형 id·정규화 전 브랜드", async () => {
  const variant = await callHandler("/en/gear/d0");

  assert.deepEqual([variant.status, variant.location, variant.cache],
      [301, "/en/gear/nemo_hornet", HTML_CACHE]);

  const brand = await callHandler("/gear/brand/Snow%20Peak");

  assert.deepEqual([brand.status, brand.location], [301, "/gear/brand/snowpeak"]);

  const misspelled = await callHandler("/en/gear/brand/westen-mountaineering");

  assert.deepEqual([misspelled.status, misspelled.location],
      [301, "/en/gear/brand/western-mountaineering"]);
});

test("요청 처리: 404·405·503 과 캐시", async () => {
  for (const [path, options] of [
    ["/gear/none", {result: {documents: []}}],
    ["/gear/a%2Fb", {}],
    ["/gear/a/b", {}],
    ["/gear/brand/nope", {}],
    ["/sitemap-gear-2.xml", {}],
  ]) {
    const page = await callHandler(path, options);

    assert.deepEqual([page.status, page.cache], [404, SHORT_CACHE], path);
  }

  assert.deepEqual((await callHandler("/gear/a%2Fb")).reads, []);

  const post = await callHandler("/gear", {method: "POST"});

  assert.deepEqual([post.status, post.headers.Allow], [405, "GET, HEAD"]);

  for (const path of ["/gear", "/gear/brand/nemo", "/sitemap-gear-1.xml"]) {
    const page = await callHandler(path, {catalog: null});

    assert.deepEqual([page.status, page.cache], [503, "no-store"], path);
  }

  const failed = await callHandler("/gear/x", {result: {error: new Error("x")}});

  assert.deepEqual([failed.status, failed.cache], [503, "no-store"]);

  // 요약이 없어도 제품 페이지는 나온다(관련 제품만 빠지고 짧게 캐시).
  const partial = await callHandler("/gear/nemo_hornet", {catalog: null});

  assert.deepEqual([partial.status, partial.cache], [200, SHORT_CACHE]);
  assert.match(partial.body, /content="index, follow"/);
});

test("selectVisibleTrips: 중복 제거·숨김 제외·최신 공유순 최대 6개", () => {
  const trips = [
    {id: "t1", data: {sharedAt: {seconds: 100}}},
    {id: "t1", data: {sharedAt: {seconds: 999}}},
    {id: "hidden", data: {hidden: true, sharedAt: {seconds: 500}}},
    {id: "t2", data: {sharedAt: "2026-12-20T00:00:00Z"}},
    {id: "t3", data: {sharedAt: {toMillis: () => 200000}}},
    {id: "t4", data: {sharedAt: {seconds: 300}}},
    {id: "t5", data: {sharedAt: {seconds: 400}}},
    {id: "t6", data: {sharedAt: {seconds: 500}}},
    {id: "t7", data: {sharedAt: {seconds: 600}}},
  ];
  const selected = selectVisibleTrips(trips);

  assert.deepEqual(selected.map((trip) => trip.id),
      ["t2", "t7", "t6", "t5", "t4", "t3"]);
});

test("제품 페이지: 공개 여행 섹션(한·영·일, 이스케이프, 실패 시 짧게 캐시)", () => {
  const gears = [makeGear()];
  const trips = [{
    id: "trip:1",
    data: {
      name: "<지리산>",
      locationName: "세석평전",
      totalWeight: 5400.4,
      nights: 1,
    },
  }];
  const ko = buildProduct(gears, {
    language: GearLanguage.KOREAN,
    result: {trips},
  });

  assert.equal(ko.cacheControl, HTML_CACHE);
  assert.match(ko.html, /이 장비를 챙긴 공개 여행/);
  assert.match(ko.html, /href="\/trips\/trip%3A1"/);
  assert.match(ko.html, /&lt;지리산&gt;/);
  assert.match(ko.html, /5,400g · 1박 · 세석평전/);

  const en = buildProduct(gears, {
    language: GearLanguage.ENGLISH,
    result: {trips},
  });

  assert.match(en.html, /Public trips with this gear/);
  assert.match(en.html, /11 lb 14 oz \(5,400 g\) · 1 night · 세석평전/);

  const ja = buildProduct(gears, {
    language: GearLanguage.JAPANESE,
    result: {trips},
  });

  assert.match(ja.html, /このギアを使った公開トリップ/);
  assert.match(ja.html, /5,400g · 1泊 · 세석평전/);

  // 공개 여행 읽기 실패는 섹션만 빼고 짧게 캐시한다.
  const failed = buildProduct(gears, {
    language: GearLanguage.KOREAN,
    result: {trips: null},
  });

  assert.equal(failed.cacheControl, SHORT_CACHE);
  assert.doesNotMatch(failed.html, /이 장비를 챙긴 공개 여행/);
});

test("createProductReader: 공개 여행 읽기 실패는 캐시하지 않는다", async () => {
  let tripsCalls = 0;
  let shouldFail = true;
  const read = createProductReader({
    readProductVariants: async (key) => toDocs([makeGear({groupId: key})]),
    readProductRatings: async () => [],
    readProductTrips: async () => {
      tripsCalls += 1;

      if (shouldFail) {
        throw new Error("trips down");
      }

      return [{id: "t1", data: {name: "설악산"}}];
    },
  });

  const first = await read("nemo_hornet");

  assert.equal(first.trips, null);
  shouldFail = false;

  const second = await read("nemo_hornet");

  assert.equal(second.trips.length, 1);
  assert.equal(tripsCalls, 2);
});
