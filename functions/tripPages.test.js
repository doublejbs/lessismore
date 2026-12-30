import {test} from "node:test";
import assert from "node:assert/strict";

import {
  buildCategoryBreakdown,
  buildGearMeta,
  buildGearResponse,
  buildTripMeta,
  buildTripNotFoundResponse,
  buildTripResponse,
  buildTripRowMeta,
  formatGrams,
  formatKg,
  formatMonth,
  formatPeriod,
  formatWeatherDay,
  getCategoryLabel,
  getWeatherLabel,
  isValidTripId,
  parseTripPath,
  APP_LINK_SCRIPT,
  TRIP_ERROR_CACHE_CONTROL,
  TRIP_HTML_CACHE_CONTROL,
  TRIP_NOT_FOUND_CACHE_CONTROL,
  renderGearBody,
  renderTripBody,
  resolveGearInfo,
  resolveGearTripTotal,
} from "./tripPages.js";
import {
  MAX_SITEMAP_URLS,
  buildTripSitemapEntries,
  getTripGearPath,
  getTripPath,
  toLastmod,
} from "./tripSitemap.js";
import {createTtlCache} from "./asyncLoader.js";
import {buildSitemapResponse, buildSitemapXml} from "./campSpotPages.js";

const WEB = "https://lessismore-7e070.web.app";

const TEMPLATE = `<!doctype html>
<html lang="ko">
  <head>
    <meta charset="UTF-8" />
    <title>USELESS</title>
    <meta property="og:title" content="USELESS" />
    <meta property="og:description" content="old" />
    <meta property="og:url" content="${WEB}" />
  </head>
  <body>
    <div id="root"></div>
  </body>
</html>
`;

const makeGear = (overrides = {}) => ({
  id: "g1",
  name: "Copper Spur",
  nameKorean: "카퍼스퍼",
  company: "Big Agnes",
  companyKorean: "빅아그네스",
  category: "tent",
  weight: 1250,
  isCustom: false,
  ...overrides,
});

const makeTrip = (overrides = {}) => ({
  ownerId: "u1",
  ownerName: "hiker1",
  name: "겨울 설악",
  month: "2026-01",
  season: "winter",
  nights: 1,
  nightsBucket: "1",
  totalWeight: 5830,
  gearCount: 3,
  gears: [
    makeGear(),
    makeGear({id: "g2", nameKorean: "", name: "Sleeping bag", category: "sleeping_bag",
      weight: 900, companyKorean: "", company: "Nemo"}),
    makeGear({id: "c1", nameKorean: "<내 컵>", isCustom: true, category: "cup",
      weight: 80}),
  ],
  gearIds: ["g1", "g2"],
  campSpotName: "설악 대피소",
  sharedAt: {toDate: () => new Date("2026-12-01T10:00:00Z")},
  ...overrides,
});

// --- 경로 ---

test("parseTripPath: 여행·장비·잘못된 id", () => {
  assert.deepEqual(parseTripPath("/trips/abcDEF123"), {kind: "trip", id: "abcDEF123"});
  assert.deepEqual(parseTripPath("/trips/abc/?x=1"), {kind: "trip", id: "abc"});
  assert.deepEqual(parseTripPath("/trips/gear/g_1-2"), {kind: "gear", id: "g_1-2"});
  assert.deepEqual(parseTripPath("/trips/a%2Fb"), {kind: "trip", id: null});
  assert.deepEqual(parseTripPath("/trips/%3Cscript%3E"), {kind: "trip", id: null});
  assert.deepEqual(parseTripPath("/trips/.."), {kind: "trip", id: null});
  assert.deepEqual(parseTripPath("/trips/__x__"), {kind: "trip", id: null});
  assert.deepEqual(parseTripPath("/trips/%E0%A4%A"), {kind: "trip", id: null});
  assert.deepEqual(parseTripPath("/trips"), {kind: "unknown"});
  assert.deepEqual(parseTripPath("/trips/a/b"), {kind: "unknown"});
  assert.deepEqual(parseTripPath("/trips/gear/a/b"), {kind: "unknown"});
  assert.deepEqual(parseTripPath("/camp-share/a"), {kind: "unknown"});
});

test("isValidTripId", () => {
  assert.equal(isValidTripId("Ab3_x-9"), true);
  assert.equal(isValidTripId(""), false);
  assert.equal(isValidTripId("a b"), false);
  assert.equal(isValidTripId("a/b"), false);
  assert.equal(isValidTripId("x".repeat(201)), false);
  assert.equal(isValidTripId(undefined), false);
});

// --- 표시 값 ---

test("무게·기간·월 표기", () => {
  assert.equal(formatKg(5830), "5.8kg");
  assert.equal(formatKg(undefined), "0.0kg");
  assert.equal(formatGrams(1250), "1,250g");
  assert.equal(formatGrams(652.4), "652g");
  assert.equal(formatPeriod(0), "당일");
  assert.equal(formatPeriod(1), "1박 2일");
  assert.equal(formatPeriod(3), "3박 4일");
  assert.equal(formatPeriod(undefined), "");
  assert.equal(formatMonth("2026-01"), "2026년 1월");
  assert.equal(formatMonth("2026-12"), "2026년 12월");
  assert.equal(formatMonth(undefined), "");
});

test("카테고리 라벨: 세분 라벨, 모르는 키는 그룹(기타)", () => {
  assert.equal(getCategoryLabel("headlamp"), "헤드랜턴");
  assert.equal(getCategoryLabel("sleeping_bag"), "침낭");
  assert.equal(getCategoryLabel("lantern"), "랜턴");
  assert.equal(getCategoryLabel("unknown_key"), "기타");
  assert.equal(getCategoryLabel(""), "");
});

test("카테고리별 무게: 그룹으로 묶고 무거운 순", () => {
  const breakdown = buildCategoryBreakdown([
    {category: "tent", weight: 1000},
    {category: "tarp", weight: 300},
    {category: "cup", weight: 80},
    {category: "stove", weight: 100},
    {category: "mystery", weight: 50},
    {category: "sleeping_bag", weight: 1300},
  ]);

  assert.deepEqual(breakdown.map((entry) => [entry.label, entry.weight, entry.count]), [
    ["텐트", 1300, 2],
    ["침낭", 1300, 1],
    ["조리", 180, 2],
    ["기타", 50, 1],
  ]);
  assert.deepEqual(buildCategoryBreakdown(undefined), []);
});

test("목록 행 메타: 숫자 먼저", () => {
  assert.equal(buildTripRowMeta(makeTrip()), "5.8kg · 1박 2일 · 1월 · hiker1");
  assert.equal(
      buildTripRowMeta(makeTrip({nights: undefined, month: undefined, ownerName: ""})),
      "5.8kg",
  );
});

// --- 여행 페이지 ---

test("여행 메타: 제목·설명·canonical·index", () => {
  const meta = buildTripMeta("b1", makeTrip());

  assert.equal(meta.title, "겨울 설악 — 5.8kg 백패킹 장비 목록 | useless");
  assert.equal(meta.description,
      "총 5.8kg · 1박 2일 · 2026년 1월 · 장비 3개. hiker1님의 백패킹 장비 목록과 카테고리별 무게");
  assert.equal(meta.url, `${WEB}/trips/b1`);
  assert.equal(meta.robots, "index, follow");

  const dayTrip = buildTripMeta("b1", makeTrip({nights: 0, month: undefined}));

  assert.match(dayTrip.description, /^총 5\.8kg · 당일 · 장비 3개\./);
});

test("여행 본문: 이스케이프·카탈로그 링크·커스텀은 링크 없음·딥링크", () => {
  const html = renderTripBody("b1", makeTrip({name: "<b>설악</b>"}));

  assert.match(html, /<h1 class="tp-title">&lt;b&gt;설악&lt;\/b&gt;<\/h1>/);
  assert.match(html, /1박 2일 · 2026년 1월 · 장비 3개 · hiker1/);
  assert.match(html, /여행지 설악 대피소/);
  assert.match(html, /<a class="tp-name" href="\/trips\/gear\/g1">카퍼스퍼<\/a>/);
  assert.match(html, /1,250g · 빅아그네스 · 텐트/);
  assert.match(html, /href="\/trips\/gear\/g2">Sleeping bag<\/a>/);
  assert.match(html, /900g · Nemo · 침낭/);
  assert.match(html, /<span class="tp-name">&lt;내 컵&gt;<\/span>/);
  assert.doesNotMatch(html, /\/trips\/gear\/c1/);
  assert.match(html, /href="lessismoreapp:\/\/trip-exchange\/b1"/);
  assert.match(html, /앱에서 이 배낭 복사하기/);
  assert.match(html, /apps\.apple\.com[^"]*ct=trip_exchange/);
  assert.match(html, /카테고리별 무게/);
  assert.doesNotMatch(html, /<내 컵>/);
});

test("여행 본문: 수량이 있으면 합계 · 한 개 무게 × 수량, 카테고리 무게도 곱한다", () => {
  const html = renderTripBody("b1", makeTrip({gears: [
    makeGear({quantity: 2}),
    makeGear({id: "g2", weight: 60, category: "socks", quantity: 3}),
    makeGear({id: "g3", weight: 0, quantity: 3}),
  ]}));

  assert.match(html, /tp-row-meta">2,500g · 1,250g × 2 · 빅아그네스 · /);
  assert.match(html, /tp-row-meta">180g · 60g × 3 · 빅아그네스 · /);
  assert.match(html, /tp-row-meta">×3 · 빅아그네스 · /);
  assert.match(html, /텐트 <span class="tp-sub">2개<\/span><\/span><span>2\.5kg</);

  const decimals = renderTripBody("b1", makeTrip({gears: [
    makeGear({weight: 33.4, quantity: 3}), makeGear({weight: 1250.5, quantity: 2}),
    makeGear({weight: 33.4}),
  ]}));

  assert.match(decimals, /tp-row-meta">100\.2g · 33\.4g × 3 · /);
  assert.match(decimals, /tp-row-meta">2,501g · 1,250\.5g × 2 · /);
  assert.match(decimals, /tp-row-meta">33g · 빅아그네스 · /);

  const plain = renderTripBody("b1", makeTrip());

  [1, 0, 1.5, 100, "3", null].forEach((quantity) => assert.equal(
      renderTripBody("b1", makeTrip({gears: makeTrip().gears.map((gear) => ({...gear, quantity}))})),
      plain, String(quantity)));
});

test("날씨 라벨: WMO 코드 → 한글, 모르는 코드는 정보 없음", () => {
  assert.equal(getWeatherLabel(0), "맑음");
  assert.equal(getWeatherLabel(3), "흐림");
  assert.equal(getWeatherLabel(63), "비");
  assert.equal(getWeatherLabel(73), "눈");
  assert.equal(getWeatherLabel(1234), "정보 없음");
  assert.equal(getWeatherLabel(undefined), "정보 없음");
});

test("일차 날씨: 상태 · 최저/최고(반올림), 없는 값은 뺀다", () => {
  assert.equal(formatWeatherDay({code: 71, tempMin: -10.4, tempMax: -2.6}),
      "약한 눈 · -10°/-3°");
  assert.equal(formatWeatherDay({code: 0, tempMax: 4}), "맑음 · 최고 4°");
  assert.equal(formatWeatherDay({tempMin: -0.4}), "최저 0°");
  assert.equal(formatWeatherDay({}), "");
});

test("여행 본문: 여행지 이름이 있으면 박지 이름보다 우선, 일차별 날씨", () => {
  const html = renderTripBody("b1", makeTrip({
    locationName: "<설악산> 소공원",
    weather: [
      {code: 71, tempMin: -10, tempMax: -3, precipSum: 2.4, windSpeedMax: 8},
      {code: 3, tempMin: -8.2, tempMax: -1.5},
    ],
  }));

  assert.match(html, /여행지 &lt;설악산&gt; 소공원/);
  assert.doesNotMatch(html, /여행지 설악 대피소/);
  assert.doesNotMatch(html, /<설악산>/);
  assert.match(html, /다녀온 날 날씨/);
  assert.match(html, /1일차<\/span><span>약한 눈 · -10°\/-3°/);
  assert.match(html, /2일차<\/span><span>흐림 · -8°\/-1°/);
});

test("여행 본문: 날씨가 없거나 배열이 아니면 날씨 섹션을 그리지 않는다", () => {
  assert.doesNotMatch(renderTripBody("b1", makeTrip()), /다녀온 날 날씨/);
  assert.doesNotMatch(renderTripBody("b1", makeTrip({weather: "x"})),
      /다녀온 날 날씨/);
  assert.doesNotMatch(renderTripBody("b1", makeTrip({weather: [{}, null]})),
      /다녀온 날 날씨/);
});

test("여행 응답: 정상 페이지는 메타 주입 + 1분 CDN 캐시", () => {
  const response = buildTripResponse({
    template: TEMPLATE,
    id: "b1",
    tripResult: {trip: makeTrip(), error: null},
  });

  assert.equal(response.status, 200);
  assert.equal(response.cacheControl, "public, max-age=60, s-maxage=60");
  assert.match(response.html, /<title>겨울 설악 — 5\.8kg 백패킹 장비 목록 \| useless<\/title>/);
  assert.match(response.html, /<meta name="robots" content="index, follow" \/>/);
  assert.match(response.html, /<link rel="canonical" href="https:\/\/lessismore-7e070\.web\.app\/trips\/b1" \/>/);
  assert.match(response.html, /property="og:url" content="https:\/\/lessismore-7e070\.web\.app\/trips\/b1"/);
  assert.match(response.html, /<style id="trip-page-style">/);
  assert.match(response.html,
      /<main id="trip-page-static" data-trip-state="ok">[\s\S]*<\/main>\s*<div id="root"><\/div>/);
});

test("여행 응답: 없음·숨김·잘못된 id 는 404 + noindex", () => {
  [
    {id: "b1", tripResult: {trip: null, error: null}},
    {id: "b1", tripResult: {trip: makeTrip({hidden: true}), error: null}},
    {id: null, tripResult: {trip: makeTrip(), error: null}},
  ].forEach((input) => {
    const response = buildTripResponse({template: TEMPLATE, ...input});

    assert.equal(response.status, 404);
    assert.equal(response.cacheControl, TRIP_NOT_FOUND_CACHE_CONTROL);
    assert.match(response.html, /<meta name="robots" content="noindex, follow" \/>/);
    assert.match(response.html, /data-trip-state="not-found"/);
    assert.match(response.html, /더 이상 공유되지 않는 여행이에요/);
    assert.doesNotMatch(response.html, /겨울 설악/);
  });

  const fallback = buildTripNotFoundResponse(null);

  assert.equal(fallback.status, 404);
  assert.match(fallback.html, /더 이상 공유되지 않는 여행이에요/);
  assert.equal(fallback.cacheControl, TRIP_NOT_FOUND_CACHE_CONTROL);
});

test("여행 응답: 읽기 실패는 503 + noindex + 캐시 안 함 + 다시 시도 안내(공유 해제 문구 아님)", () => {
  [TEMPLATE, null].forEach((template) => {
    const response = buildTripResponse({
      template,
      id: "b1",
      tripResult: {trip: null, error: new Error("x")},
    });

    assert.equal(response.status, 503);
    assert.equal(response.cacheControl, "no-store");
    assert.match(response.html, /noindex, follow/);
    assert.match(response.html, /data-trip-state="error"/);
    assert.match(response.html, /다시 시도/);
    assert.doesNotMatch(response.html, /더 이상 공유되지 않는/);
  });
});

test("캐시 헤더: 페이지 60초 이하, 404 60초 이하, 오류 no-store", () => {
  const maxAges = (value) => [...value.matchAll(/max-?age=(\d+)/g)]
      .map((match) => Number(match[1]));

  assert.equal(TRIP_HTML_CACHE_CONTROL, "public, max-age=60, s-maxage=60");
  [TRIP_HTML_CACHE_CONTROL, TRIP_NOT_FOUND_CACHE_CONTROL].forEach((value) => {
    assert.ok(maxAges(value).length === 2);
    maxAges(value).forEach((age) => assert.ok(age <= 60));
  });
  assert.equal(TRIP_ERROR_CACHE_CONTROL, "no-store");
});

test("앱 링크 스크립트: visibilitychange 는 {once: true}, 이전 리스너·타이머를 지운다", () => {
  assert.match(APP_LINK_SCRIPT, /addEventListener\('visibilitychange', onVisibilityChange, \{once: true\}\)/);
  assert.match(APP_LINK_SCRIPT, /removeEventListener\('visibilitychange', onVisibilityChange\)/);
  assert.match(APP_LINK_SCRIPT, /clearTimeout\(timer\)/);
  // reset() 이 리스너를 달기 전에 호출된다.
  assert.ok(APP_LINK_SCRIPT.indexOf("reset();") <
    APP_LINK_SCRIPT.indexOf("addEventListener('visibilitychange'"));

  const body = renderTripBody("b1", makeTrip());

  assert.equal((body.match(/data-trip-app-link/g) || []).length, 2);
  assert.equal((body.match(/<script>/g) || []).length, 1);
});

test("템플릿이 없으면 최소 HTML + 1분 캐시", () => {
  const response = buildTripResponse({
    template: null,
    id: "b1",
    tripResult: {trip: makeTrip(), error: null},
  });

  assert.equal(response.status, 200);
  assert.equal(response.cacheControl, "public, max-age=60, s-maxage=60");
  assert.match(response.html, /<main id="trip-page-static" data-trip-state="ok">/);
});

// --- 장비 페이지 ---

test("장비 정보: 카탈로그 우선, 없으면 여행 스냅샷", () => {
  const trips = [{id: "b1", data: makeTrip()}];

  assert.deepEqual(
      resolveGearInfo("g1", {nameKorean: "카탈로그 이름", company: "BA", weight: "1,100"}, trips),
      {name: "카탈로그 이름", brand: "BA", weight: 1100},
  );
  assert.deepEqual(resolveGearInfo("g1", null, trips),
      {name: "카퍼스퍼", brand: "빅아그네스", weight: 1250});
  assert.deepEqual(resolveGearInfo("zz", null, trips),
      {name: "", brand: "", weight: 0});
});

test("장비 메타: 2개 미만이면 noindex", () => {
  const info = {name: "카퍼스퍼", brand: "빅아그네스", weight: 1250};

  assert.equal(buildGearMeta("g1", info, 1).robots, "noindex, follow");
  assert.equal(buildGearMeta("g1", info, 2).robots, "index, follow");
  assert.equal(buildGearMeta("g1", info, 2).title,
      "카퍼스퍼 — 이 장비를 쓰는 백패킹 배낭 2개 | useless");
  assert.equal(buildGearMeta("g1", info, 2).url, `${WEB}/trips/gear/g1`);
  assert.match(buildGearMeta("g1", info, 2).description,
      /^빅아그네스 카퍼스퍼 · 1,250g — 이 장비를 담은 공유 여행 2개/);
});

test("장비 응답: 숨김 제외·여행 링크, 여행이 없으면 404", () => {
  const response = buildGearResponse({
    template: TEMPLATE,
    id: "g1",
    gearResult: {
      gear: {nameKorean: "카퍼스퍼", companyKorean: "빅아그네스", weight: 1250},
      trips: [
        {id: "b1", data: makeTrip()},
        {id: "b2", data: makeTrip({hidden: true, name: "숨김"})},
        {id: "b3", data: makeTrip({name: "봄 지리산", nights: 0})},
      ],
      error: null,
    },
  });

  assert.equal(response.status, 200);
  assert.match(response.html, /이 장비를 쓰는 여행 2/);
  assert.match(response.html, /href="\/trips\/b1">겨울 설악<\/a>/);
  assert.match(response.html, /href="\/trips\/b3">봄 지리산<\/a>/);
  assert.doesNotMatch(response.html, /숨김/);
  assert.match(response.html, /5\.8kg · 당일 · 1월 · hiker1/);
  assert.match(response.html, /lessismoreapp:\/\/trip-exchange\/gear\/g1/);
  assert.match(response.html, /<meta name="robots" content="index, follow" \/>/);

  const single = buildGearResponse({
    template: TEMPLATE,
    id: "g1",
    gearResult: {gear: null, trips: [{id: "b1", data: makeTrip()}], error: null},
  });

  assert.match(single.html, /<meta name="robots" content="noindex, follow" \/>/);

  const empty = buildGearResponse({
    template: TEMPLATE,
    id: "g1",
    gearResult: {gear: {name: "x"}, trips: [{id: "b2", data: makeTrip({hidden: true})}],
      error: null},
  });

  assert.equal(empty.status, 404);

  const failed = buildGearResponse({
    template: TEMPLATE,
    id: "g1",
    gearResult: {gear: null, trips: [], error: new Error("x")},
  });

  assert.equal(failed.status, 503);
  assert.match(failed.html, /noindex/);
  assert.match(failed.html, /data-trip-state="error"/);
});

test("장비 여행 수: count() 집계에서 받은 목록의 숨김을 빼고, 목록보다 작지 않게", () => {
  assert.equal(resolveGearTripTotal({totalCount: 120, fetchedCount: 50, visibleCount: 49}), 119);
  assert.equal(resolveGearTripTotal({totalCount: null, fetchedCount: 50, visibleCount: 49}), 49);
  assert.equal(resolveGearTripTotal({totalCount: 3, fetchedCount: 5, visibleCount: 5}), 5);
});

test("장비 응답: 전체 수는 집계 값, 목록이 일부면 '최근 N개' 안내", () => {
  const trips = Array.from({length: 3}, (_value, index) =>
    ({id: `b${index}`, data: makeTrip({name: `여행${index}`})}));
  const response = buildGearResponse({
    template: TEMPLATE,
    id: "g1",
    gearResult: {gear: {nameKorean: "카퍼스퍼"}, trips, totalCount: 80, error: null},
  });

  assert.match(response.html, /이 장비를 쓰는 여행 80</);
  assert.match(response.html, /최근 공유된 3개만 보여요/);
  assert.match(response.html, /<title>카퍼스퍼 — 이 장비를 쓰는 백패킹 배낭 80개 \| useless<\/title>/);

  const full = renderGearBody("g1", {name: "x", brand: "", weight: 0}, trips, 3);

  assert.doesNotMatch(full, /최근 공유된/);
});

// --- 사이트맵 ---

test("toLastmod", () => {
  assert.equal(toLastmod({toDate: () => new Date("2026-12-01T23:00:00Z")}), "2026-12-01");
  assert.equal(toLastmod(new Date("2026-01-02T00:00:00Z")), "2026-01-02");
  assert.equal(toLastmod("2026-03-04T00:00:00Z"), "2026-03-04");
  assert.equal(toLastmod(undefined), "");
  assert.equal(toLastmod("x"), "");
});

test("공유 여행 사이트맵 항목: 숨김 제외, 장비는 2개 이상만", () => {
  const at = (iso) => ({toDate: () => new Date(iso)});
  const entries = buildTripSitemapEntries([
    {id: "b2", data: {sharedAt: at("2026-12-01T00:00:00Z"), gearIds: ["g1", "g2", "g1"]}},
    {id: "b1", data: {sharedAt: at("2026-12-05T00:00:00Z"), gearIds: ["g1"]}},
    {id: "b3", data: {hidden: true, sharedAt: at("2026-12-09T00:00:00Z"),
      gearIds: ["g1", "g2"]}},
    {id: "b4", data: {gearIds: "oops"}},
  ]);

  assert.deepEqual(entries, [
    {path: "/trips/b1", lastmod: "2026-12-05"},
    {path: "/trips/b2", lastmod: "2026-12-01"},
    {path: "/trips/b4", lastmod: ""},
    {path: "/trips/gear/g1", lastmod: "2026-12-05"},
  ]);
  assert.deepEqual(buildTripSitemapEntries(undefined), []);
  assert.equal(getTripPath("a:b"), "/trips/a%3Ab");
  assert.equal(getTripGearPath("g 1"), "/trips/gear/g%201");
});

test("사이트맵 XML: 박지 항목은 그대로, 공유 여행이 뒤에 붙는다", () => {
  const extra = [
    {path: "/trips/b1", lastmod: "2026-12-05"},
    {path: "/trips/gear/g1", lastmod: ""},
  ];
  const xml = buildSitemapXml([], extra);

  assert.equal((xml.match(/<url>/g) || []).length, 12);
  assert.match(xml, /<loc>https:\/\/lessismore-7e070.web.app\/<\/loc>/);
  assert.match(xml,
      /<loc>https:\/\/lessismore-7e070.web.app\/trips\/b1<\/loc>\s*<lastmod>2026-12-05<\/lastmod>/);
  assert.match(xml, /trips\/gear\/g1<\/loc>\s*<\/url>/);
  assert.equal(buildSitemapXml([]), buildSitemapXml([], []));
});

test("사이트맵 상한: 여행 항목·전체 XML 모두 50,000개를 넘지 않는다", () => {
  assert.equal(MAX_SITEMAP_URLS, 50000);

  const trips = Array.from({length: 5}, (_value, index) =>
    ({id: `b${index}`, data: {gearIds: ["g1"], sharedAt: "2026-12-01"}}));

  assert.equal(buildTripSitemapEntries(trips, 3).length, 3);
  assert.equal(buildTripSitemapEntries(trips).length, 6);

  const extra = Array.from({length: MAX_SITEMAP_URLS + 10}, (_value, index) =>
    ({path: `/trips/b${index}`, lastmod: ""}));
  const xml = buildSitemapXml([], extra);

  assert.equal((xml.match(/<url>/g) || []).length, MAX_SITEMAP_URLS);
  assert.match(xml, /<loc>https:\/\/lessismore-7e070.web.app\/<\/loc>/);
  assert.match(xml, /<\/urlset>\n$/);
});

test("사이트맵 TTL 캐시: TTL 안에는 한 번만 읽고, 동시 요청은 합치고, 실패는 캐시하지 않는다", async () => {
  let clock = 0;
  let calls = 0;
  let shouldFail = false;
  const get = createTtlCache({
    load: async () => {
      calls += 1;

      if (shouldFail) {
        throw new Error("x");
      }

      return calls;
    },
    ttlMs: 1000,
    now: () => clock,
  });

  const [a, b] = await Promise.all([get(), get()]);

  assert.equal(a, 1);
  assert.equal(b, 1);
  assert.equal(await get(), 1);
  clock = 1500;
  shouldFail = true;
  await assert.rejects(get());
  shouldFail = false;
  assert.equal(await get(), 3);
  assert.equal(calls, 3);
});

test("사이트맵 응답: 여행 읽기 실패면 박지만 + 짧은 캐시", () => {
  const ok = buildSitemapResponse([], [{path: "/trips/b1", lastmod: ""}]);

  assert.equal(ok.cacheControl, "public, max-age=600, s-maxage=3600");
  assert.match(ok.xml, /trips\/b1/);

  const failed = buildSitemapResponse([], null);

  assert.equal(failed.cacheControl, "public, max-age=60, s-maxage=60");
  assert.equal((failed.xml.match(/<url>/g) || []).length, 10);
});
