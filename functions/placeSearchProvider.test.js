import {test} from "node:test";
import assert from "node:assert/strict";

import {
  MAX_PLACES,
  PlaceProviderError,
  buildSearchUrl,
  parseRetryAfter,
  requestPlaces,
  toRankedPlaces,
} from "./placeSearchProvider.js";

const NOW = Date.parse("2026-12-23T00:00:00Z");

// Nominatim jsonv2 항목. 값은 2026-12-23 실제 응답을 줄인 것이다.
const item = (kind, name, [lat, lon], address = {}, rest = {}) => {
  const [category, type] = kind.split("/");

  return {
    category, type, name, address,
    addresstype: type,
    importance: 0.13,
    lat: String(lat),
    lon: String(lon),
    ...rest,
  };
};

const us = (state, county) => ({state, county, country: "United States"});
const names = (places) => places.map(({name}) => name);
const labels = (places) => places.map(({name, subtitle}) => `${name}|${subtitle}`);

test("국립공원은 같은 이름의 작은 마을보다 위에 온다", () => {
  const places = toRankedPlaces([
    item("place/neighbourhood", "Yosemite", [-33.7, 150.32], {country: "Australia"},
        {importance: 0.31}),
    item("place/hamlet", "Yosemite", [37.35, -84.82], us("Kentucky"), {importance: 0.28}),
    item("leisure/nature_reserve", "Yosemite National Park", [37.84, -119.52],
        us("California"), {importance: 0.586}),
    item("highway/residential", "Yosemite", [40.16, -105.03], us("Colorado")),
    item("natural/valley", "Yosemite Valley", [37.73, -119.61], us("California"),
        {importance: 0.513}),
  ]);

  assert.deepEqual(labels(places), [
    "Yosemite National Park|California, United States",
    "Yosemite Valley|California, United States",
    "Yosemite|Kentucky, United States",
    "Yosemite|Australia",
    "Yosemite|Colorado, United States",
  ]);
});

test("큰 마을은 이름이 같은 무명 봉우리보다 위에 온다", () => {
  const places = toRankedPlaces([
    item("natural/peak", "Interlaken", [10, 10], {country: "A"}, {importance: 0.16}),
    item("boundary/administrative", "Interlaken", [46.69, 7.86],
        {town: "Interlaken", state: "Bern", country: "Switzerland"},
        {addresstype: "town", importance: 0.533}),
  ]);

  assert.equal(places[0].subtitle, "Bern, Switzerland");
});

test("행정구역은 addresstype 으로 크기를 가린다", () => {
  const admin = (name, addresstype, at) => item("boundary/administrative", name, at, {},
      {addresstype, importance: 0.45});

  assert.deepEqual(names(toRankedPlaces([
    admin("suburb", "suburb", [1, 1]),
    admin("county", "county", [2, 2]),
    admin("town", "town", [3, 3]),
  ])), ["town", "county", "suburb"]);
});

test("일본 역은 시 이름과 이어질 때만 그 시를 대신한다", () => {
  const station = (name, at, city) => item("railway/station", name, at,
      {city, province: "長野県", country: "日本"}, {importance: 0.45});
  const quarter = item("place/quarter", "松本", [36.07, 136.23],
      {city: "福井市", province: "福井県", country: "日本"});

  assert.deepEqual(labels(toRankedPlaces([quarter, station("松本", [36.23, 137.96], "松本市")])),
      ["松本|長野県, 日本", "松本|福井県, 日本"]);

  const peak = item("natural/peak", "高尾山", [35.7, 139.24], {country: "日本"},
      {importance: 0.16});

  assert.equal(toRankedPlaces([station("高尾山", [35.63, 139.26], "八王子市"), peak])[0].latitude,
      35.7);
});

test("산길은 도로·가게보다, 하천은 봉우리보다 아래에 온다", () => {
  assert.deepEqual(names(toRankedPlaces([
    item("shop/gift", "shop", [1, 1]),
    item("highway/residential", "road", [2, 2]),
    item("waterway/stream", "stream", [3, 3]),
    item("highway/path", "path", [4, 4]),
    item("natural/peak", "peak", [5, 5]),
    item("route/hiking", "hike", [6, 6]),
    item("route/bus", "bus", [7, 7]),
  ])), ["hike", "peak", "path", "stream", "shop", "road", "bus"]);
});

test("3km 안의 동명 장소와 같은 군의 동명 도로는 하나로 합친다", () => {
  const nagano = {city: "松本市", province: "長野県", country: "日本"};

  assert.equal(toRankedPlaces([
    item("tourism/attraction", "上高地", [36.25, 137.64], nagano),
    item("natural/valley", "上高地", [36.25, 137.66], nagano),
  ]).length, 1);

  assert.deepEqual(labels(toRankedPlaces([
    item("highway/path", "JMT", [37.87, -119.35], us("California", "Tuolumne County")),
    item("highway/path", "JMT", [37.67, -119.11], us("California", "Madera County")),
    item("highway/path", "JMT", [37.3, -119.3], us("California", "Madera County")),
  ])), [
    "JMT|Tuolumne County, California, United States",
    "JMT|Madera County, California, United States",
  ]);
});

test("지역명이 겹치면 시·군, 구 순서로 자세히 적고 끝까지 같으면 하나만 남긴다", () => {
  const peak = (at, address) => item("natural/peak", "高尾山", at,
      {...address, province: "兵庫県", country: "日本"});

  assert.deepEqual(labels(toRankedPlaces([
    peak([34.66, 135.12], {city: "神戸市", suburb: "須磨区"}),
    peak([34.71, 135.13], {city: "神戸市", suburb: "兵庫区"}),
    peak([34.76, 135.13], {city: "神戸市", suburb: "兵庫区"}),
    peak([35, 134], {city: "姫路市"}),
  ])), [
    "高尾山|須磨区, 神戸市, 兵庫県, 日本",
    "高尾山|兵庫区, 神戸市, 兵庫県, 日本",
    "高尾山|姫路市, 兵庫県, 日本",
  ]);
});

test("마을 자신의 이름은 지역명에 되풀이하지 않는다", () => {
  const zion = (at, county) => item("place/hamlet", "Zion", at,
      {village: "Zion", ...us("Kentucky", county)});

  assert.deepEqual(labels(toRankedPlaces([
    zion([37.8, -87.5], "Henderson County"), zion([36.7, -87.2], "Todd County"),
  ])), [
    "Zion|Henderson County, Kentucky, United States",
    "Zion|Todd County, Kentucky, United States",
  ]);
  assert.deepEqual(toRankedPlaces([item("place/island", "X", [1, 2])]),
      [{name: "X", latitude: 1, longitude: 2}]);
});

test("12건은 구분되지 않는 항목을 합친 뒤에 자른다", () => {
  const same = Array.from({length: 5}, (_, index) =>
    item("natural/peak", "same", [index, 0], {country: "X"}));
  const others = Array.from({length: 20}, (_, index) =>
    item("natural/peak", `p${index}`, [index, 10]));
  const places = toRankedPlaces([...same, ...others]);

  assert.equal(places.length, MAX_PLACES);
  assert.equal(places.filter(({name}) => name === "same").length, 1);

  // 잘려 나갈 항목과 겹쳐도 자세한 지역명을 쓴다.
  const far = item("natural/peak", "p0", [80, 10], {city: "B", country: "X"});
  const near = item("natural/peak", "p0", [0, 10], {city: "A", state: "S", country: "X"});

  assert.equal(toRankedPlaces([near, ...others.slice(1),
    {...far, address: {city: "B", state: "S", country: "X"}}])[0].subtitle, "A, S, X");
});

test("이름이나 좌표가 없는 항목은 버리고 최대 12건을 준다", () => {
  const broken = [
    null,
    item("natural/peak", " ", [1, 1]),
    item("natural/peak", "a", ["", 1]),
    item("natural/peak", "b", ["x", 1]),
    item("natural/peak", "c", [91, 1]),
    {...item("natural/peak", "d", [1, 1]), lat: null},
    {...item("natural/peak", "e", [1, 1]), name: undefined},
  ];
  const many = Array.from({length: 40}, (_, index) =>
    item("natural/peak", `p${index}`, [index, index]));

  assert.deepEqual(toRankedPlaces(broken), []);
  assert.equal(toRankedPlaces(many).length, MAX_PLACES);
});

test("요청에는 검색어와 언어만 싣고 앱을 밝힌다", async () => {
  const calls = [];
  const places = await requestPlaces({
    query: "tour & blanc",
    lang: "en",
    fetchFn: async (url, options) => {
      calls.push({url: new URL(url), options});

      return {ok: true, json: async () => [item("natural/peak", "Blanc", [1, 2])]};
    },
  });

  assert.deepEqual(names(places), ["Blanc"]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url.origin + calls[0].url.pathname,
      "https://nominatim.openstreetmap.org/search");
  assert.deepEqual(Object.fromEntries(calls[0].url.searchParams), {
    "q": "tour & blanc",
    "format": "jsonv2",
    "limit": "40",
    "addressdetails": "1",
    "accept-language": "en",
  });
  assert.deepEqual(calls[0].options.headers, {
    "User-Agent": "useless/1.0 (+https://lessismore-7e070.web.app)",
    "Accept": "application/json",
  });
  assert.equal(buildSearchUrl({query: "槍ヶ岳", lang: "ja"}).includes("槍"), false);
});

test("제공자 오류는 상태와 멈춤 여부만 담아 던진다", async () => {
  const request = (response) => requestPlaces({
    query: "q", lang: "en", now: () => NOW, fetchFn: async () => response,
  });
  const failed = (status, headers) => ({ok: false, status, headers: new Headers(headers)});

  await assert.rejects(request(failed(429, {"retry-after": "120"})), (error) =>
    error instanceof PlaceProviderError && error.isBlocked && error.retryAfterMs === 120000);
  await assert.rejects(request(failed(403)), {isBlocked: true, retryAfterMs: null});
  await assert.rejects(request(failed(500)), {isBlocked: false, status: 500});
  await assert.rejects(request({ok: true, json: async () => ({error: "x"})}),
      {code: "malformed-output"});
});

test("Retry-After 는 초와 날짜를 읽는다", () => {
  assert.equal(parseRetryAfter("30", NOW), 30000);
  assert.equal(parseRetryAfter("Wed, 23 Dec 2026 00:01:00 GMT", NOW), 60000);

  for (const value of [
    "Tue, 22 Dec 2026 00:01:00 GMT", "Wed, 23 Dec 2026 00:01:00 +0900", "2026-12-24",
    "2026-12-24T00:00:00Z", "-5", "1.5", "soon", "", null,
  ]) {
    assert.equal(parseRetryAfter(value, NOW), null, String(value));
  }
});
