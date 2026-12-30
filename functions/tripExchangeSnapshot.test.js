import {test} from "node:test";
import assert from "node:assert/strict";

import {
  CONDITIONS_TERMS_VERSION,
  MAX_LOCATION_NAME_LENGTH,
  MAX_WEATHER_DAYS,
  MIN_SHARED_GEAR_COUNT,
  buildPublicTrip,
  buildTripWeather,
  canShareConditions,
  collectGearBagIds,
  computeEligibility,
  computeMaxTripGearCount,
  computeMonth,
  computeOwnerStats,
  countBagGearIds,
  computeNights,
  computeSeason,
  hasRelevantBagChange,
  hasNicknameChanged,
  hasRelevantGearChange,
  hasStatsChanged,
  isFunctionOwnedOnlyChange,
  isShareable,
  isSnapshotUnchanged,
  listBagGears,
  nightsBucket,
  normalizeGear,
  planSnapshotWrite,
  readLocationName,
  readNickname,
  readWeight,
  toKstDate,
} from "./tripExchangeSnapshot.js";

const makeGear = (overrides = {}) => ({
  name: "Tent",
  nameKorean: "텐트",
  company: "Big Agnes",
  companyKorean: "빅아그네스",
  category: "tent",
  weight: "1000",
  isCustom: false,
  memo: "비밀 메모",
  imageUrl: "https://example.com/a.jpg",
  used: ["b1"],
  useless: [],
  bags: ["b1"],
  productImageUrl: "https://example.com/p.jpg",
  ...overrides,
});

// --- 날짜(KST) ---

test("toKstDate: UTC 15시 이후는 KST 다음 날", () => {
  assert.deepEqual(toKstDate("2026-01-31T15:00:00.000Z"),
      {year: 2026, month: 2, day: 1});
  assert.deepEqual(toKstDate("2026-01-31T14:59:59.000Z"),
      {year: 2026, month: 1, day: 31});
});

test("toKstDate: 없음·잘못된 값은 null, Timestamp 형태는 읽는다", () => {
  assert.equal(toKstDate(undefined), null);
  assert.equal(toKstDate(""), null);
  assert.equal(toKstDate("not a date"), null);
  assert.equal(toKstDate(123), null);
  assert.deepEqual(
      toKstDate({toDate: () => new Date("2026-07-01T00:00:00Z")}),
      {year: 2026, month: 7, day: 1},
  );
});

test("computeMonth: KST 기준 YYYY-MM", () => {
  assert.equal(computeMonth("2025-12-31T16:00:00.000Z"), "2026-01");
  assert.equal(computeMonth("2026-03-05T00:00:00.000Z"), "2026-03");
  assert.equal(computeMonth(undefined), undefined);
});

test("computeSeason: 3–5 봄, 6–8 여름, 9–11 가을, 12–2 겨울", () => {
  const seasonOf = (month) =>
    computeSeason(`2026-${String(month).padStart(2, "0")}-15T03:00:00Z`);

  assert.deepEqual(
      [1, 2, 3, 5, 6, 8, 9, 11, 12].map(seasonOf),
      ["winter", "winter", "spring", "spring", "summer", "summer", "autumn",
        "autumn", "winter"],
  );
  assert.equal(computeSeason("2026-02-28T15:30:00Z"), "spring");
  assert.equal(computeSeason(null), undefined);
});

test("computeNights: KST 날짜 차이, 당일 0", () => {
  assert.equal(
      computeNights("2026-01-10T00:00:00Z", "2026-01-10T10:00:00Z"), 0);
  assert.equal(
      computeNights("2026-01-10T14:00:00Z", "2026-01-10T16:00:00Z"), 1);
  assert.equal(
      computeNights("2026-01-10T00:00:00Z", "2026-01-13T00:00:00Z"), 3);
});

test("computeNights: 없음·역순·잘못된 값은 undefined", () => {
  assert.equal(computeNights("2026-01-10T00:00:00Z", undefined), undefined);
  assert.equal(computeNights(undefined, "2026-01-10T00:00:00Z"), undefined);
  assert.equal(
      computeNights("2026-01-12T00:00:00Z", "2026-01-10T00:00:00Z"), undefined);
  assert.equal(computeNights("x", "y"), undefined);
});

test("nightsBucket", () => {
  assert.equal(nightsBucket(0), "day");
  assert.equal(nightsBucket(1), "1");
  assert.equal(nightsBucket(2), "2");
  assert.equal(nightsBucket(3), "3plus");
  assert.equal(nightsBucket(10), "3plus");
  assert.equal(nightsBucket(undefined), undefined);
  assert.equal(nightsBucket(-1), undefined);
  assert.equal(nightsBucket(NaN), undefined);
});

// --- 장비 ---

test("readWeight: 문자열·숫자·쉼표·NaN·음수", () => {
  assert.equal(readWeight(650), 650);
  assert.equal(readWeight("650"), 650);
  assert.equal(readWeight(" 1,250 "), 1250);
  assert.equal(readWeight("652g"), 652);
  assert.equal(readWeight("abc"), 0);
  assert.equal(readWeight(""), 0);
  assert.equal(readWeight(undefined), 0);
  assert.equal(readWeight(-5), 0);
  assert.equal(readWeight(Infinity), 0);
});

test("normalizeGear: 표시 필드만, 무게는 숫자", () => {
  const gear = normalizeGear(makeGear(), "g1");

  assert.deepEqual(gear, {
    id: "g1",
    name: "Tent",
    nameKorean: "텐트",
    company: "Big Agnes",
    companyKorean: "빅아그네스",
    category: "tent",
    weight: 1000,
    isCustom: false,
  });
  assert.deepEqual(Object.keys(gear).sort(), [
    "category", "company", "companyKorean", "id", "isCustom", "name",
    "nameKorean", "weight",
  ]);
});

test("normalizeGear: 빈 문서·isCustom 비불리언", () => {
  assert.deepEqual(normalizeGear(undefined, "x"), {
    id: "x",
    name: "",
    nameKorean: "",
    company: "",
    companyKorean: "",
    category: "",
    weight: 0,
    isCustom: false,
  });
  assert.equal(normalizeGear({isCustom: "true"}, "x").isCustom, false);
  assert.equal(normalizeGear({isCustom: true}, "x").isCustom, true);
});

test("listBagGears: 배낭 순서, 창고에 없는 장비·중복 id 는 건너뛴다", () => {
  const bag = {gears: ["a", "missing", "b", "a", "", null]};
  const gearsById = {a: makeGear({weight: 100}), b: makeGear({weight: "200"})};

  assert.deepEqual(listBagGears(bag, gearsById).map((gear) => gear.id),
      ["a", "b"]);
  assert.deepEqual(
      listBagGears(bag, new Map(Object.entries(gearsById)))
          .map((gear) => gear.weight),
      [100, 200],
  );
  assert.deepEqual(listBagGears({}, gearsById), []);
  assert.deepEqual(listBagGears({gears: ["toString"]}, {}), []);
});

// --- 공유 판정 ---

test("isShareable: 동의·빼지 않음·장비 5개 이상", () => {
  const bag = {name: "여행"};

  assert.equal(MIN_SHARED_GEAR_COUNT, 5);
  assert.equal(isShareable({consentEnabled: true, bag, gearCount: 5}), true);
  assert.equal(isShareable({consentEnabled: true, bag, gearCount: 4}), false);
  assert.equal(isShareable({consentEnabled: false, bag, gearCount: 9}), false);
  assert.equal(isShareable({consentEnabled: undefined, bag, gearCount: 9}),
      false);
  assert.equal(isShareable({
    consentEnabled: true,
    bag: {tripExchangeExcluded: true},
    gearCount: 9,
  }), false);
  assert.equal(isShareable({
    consentEnabled: true,
    bag: {tripExchangeExcluded: false},
    gearCount: 9,
  }), true);
  assert.equal(isShareable({consentEnabled: true, bag: null, gearCount: 9}),
      false);
});

// --- 스냅샷 ---

const BAG = {
  name: " 겨울 설악 ",
  userId: "u1",
  startDate: "2026-01-09T15:00:00.000Z",
  endDate: "2026-01-11T03:00:00.000Z",
  gears: ["a", "b", "c"],
  memo: "여행 메모",
  location: {campSpotId: "s1", name: "자유 위치", latitude: 37, longitude: 128},
  weather: {daily: []},
  packedGears: ["a"],
  shared: true,
};

test("buildPublicTrip: DM-39 필드만, 날짜·위치·메모 없음", () => {
  const gears = listBagGears(BAG, {
    a: makeGear({weight: "1,000"}),
    b: makeGear({weight: 500, isCustom: true, name: "내 컵"}),
    c: makeGear({weight: "abc"}),
  });
  const trip = buildPublicTrip({
    bag: BAG,
    gears,
    ownerName: "hiker1",
    campSpotName: "설악 대피소",
  });

  assert.deepEqual(Object.keys(trip).sort(), [
    "campSpotName", "gearCount", "gearIds", "gears", "month", "name",
    "nights", "nightsBucket", "ownerId", "ownerName", "season", "totalWeight",
  ]);
  assert.equal(trip.ownerId, "u1");
  assert.equal(trip.ownerName, "hiker1");
  assert.equal(trip.name, "겨울 설악");
  assert.equal(trip.month, "2026-01");
  assert.equal(trip.season, "winter");
  assert.equal(trip.nights, 1);
  assert.equal(trip.nightsBucket, "1");
  assert.equal(trip.totalWeight, 1500);
  assert.equal(trip.gearCount, 3);
  assert.deepEqual(trip.gearIds, ["a", "c"]);
  assert.equal(trip.campSpotName, "설악 대피소");

  const json = JSON.stringify(trip);

  ["startDate", "endDate", "location", "weather", "memo", "packedGears",
    "imageUrl", "used", "useless", "bags", "latitude", "자유 위치", "비밀 메모",
    "productImageUrl"]
      .forEach((word) => assert.equal(json.includes(word), false, word));
});

test("buildPublicTrip: 날짜·박지가 없으면 옵셔널 키를 뺀다(undefined·null 아님)", () => {
  const trip = buildPublicTrip({
    bag: {name: "무제", userId: "u1", gears: []},
    gears: [],
    ownerName: undefined,
    campSpotName: "",
  });

  ["month", "season", "nights", "nightsBucket", "campSpotName"]
      .forEach((key) => assert.equal(key in trip, false, key));
  assert.equal(trip.ownerName, "");
  assert.equal(trip.totalWeight, 0);
  assert.equal(trip.gearCount, 0);
  assert.deepEqual(trip.gearIds, []);
  assert.equal(Object.values(trip).some((value) => value === null), false);
});

test("buildPublicTrip: 시작일만 있으면 월·계절만, 당일은 day", () => {
  const onlyStart = buildPublicTrip({
    bag: {name: "x", userId: "u", startDate: "2026-08-01T00:00:00Z"},
    gears: [],
  });

  assert.equal(onlyStart.month, "2026-08");
  assert.equal(onlyStart.season, "summer");
  assert.equal("nights" in onlyStart, false);

  const dayTrip = buildPublicTrip({
    bag: {
      name: "x",
      userId: "u",
      startDate: "2026-08-01T00:00:00Z",
      endDate: "2026-08-01T09:00:00Z",
    },
    gears: [],
  });

  assert.equal(dayTrip.nights, 0);
  assert.equal(dayTrip.nightsBucket, "day");
});

test("buildPublicTrip: gearIds 는 커스텀 제외·중복 제거", () => {
  const trip = buildPublicTrip({
    bag: {name: "x", userId: "u"},
    gears: [
      normalizeGear(makeGear(), "a"),
      normalizeGear(makeGear(), "a"),
      normalizeGear(makeGear({isCustom: true}), "c"),
      normalizeGear(makeGear({isCustom: undefined}), "d"),
    ],
  });

  assert.deepEqual(trip.gearIds, ["a", "d"]);
});

// --- 장비 수량(GQ-7) ---

test("사본: 2개 이상만 quantity, weight 는 한 개 무게, totalWeight 는 곱한 합", () => {
  const gearsById = {
    a: makeGear({weight: "60"}),
    b: makeGear({weight: 500}),
    c: makeGear({weight: "abc"}),
  };
  const buildTrip = (gearQuantities) => {
    const bag = {...BAG, gearQuantities};

    return buildPublicTrip({bag, gears: listBagGears(bag, gearsById), ownerName: "n"});
  };
  const trip = buildTrip({a: 3, b: 1, c: 2, gone: 9});

  assert.deepEqual(trip.gears.map(({id, weight, quantity}) => [id, weight, quantity]),
      [["a", 60, 3], ["b", 500, undefined], ["c", 0, 2]]);
  assert.equal("quantity" in trip.gears[1], false);
  assert.equal(trip.totalWeight, 680);
  assert.equal(trip.gearCount, 3);
  assert.equal("gearQuantities" in trip, false);

  const plain = buildTrip(undefined);

  assert.equal(plain.totalWeight, 560);
  [null, {}, "a", {a: 1}, {a: 0, b: 100, c: "2"}, {a: 1.5, gone: 3}].forEach((value) =>
    assert.deepEqual(buildTrip(value), plain, JSON.stringify(value)));

  // 이미 있는 사본은 다시 쓰지 않고, 수량이 바뀌면 다시 쓴다.
  assert.equal(isSnapshotUnchanged({...plain, sharedAt: 1}, buildTrip({})), true);
  assert.equal(isSnapshotUnchanged({...plain, sharedAt: 1}, trip), false);
  assert.equal(isSnapshotUnchanged({...trip, sharedAt: 1}, trip), true);
  // 무게를 모르는 장비는 총 무게가 같아도 수량 변경으로 다시 쓴다.
  assert.equal(isSnapshotUnchanged(plain, buildTrip({c: 2})), false);
});

test("사본: 수량을 곱한 총 무게에 소수 오차를 남기지 않고, 수량이 없으면 합 그대로다", () => {
  const gearsById = {a: makeGear({weight: 33.4}), b: makeGear({weight: 0.1}), c: makeGear({weight: 0.2})};
  const getTotal = (gears, gearQuantities) => {
    const bag = {...BAG, gears, gearQuantities};

    return buildPublicTrip({bag, gears: listBagGears(bag, gearsById)}).totalWeight;
  };

  assert.equal(getTotal(["a"], {a: 3}), 100.2);
  assert.equal(getTotal(["b", "c"], {b: 2, c: 2}), 0.6);
  assert.equal(getTotal(["b", "c"], {c: 5, b: 2}), 1.2);
  assert.equal(getTotal(["a", "b", "c"], {a: 3}), 100.5);
  // 이미 저장된 사본과 달라지지 않게 반올림하지 않는다.
  assert.equal(getTotal(["b", "c"]), 0.1 + 0.2);
});

test("hasRelevantBagChange: 수량 값이 바뀌면 true, 키 순서만 다르면 false", () => {
  const withQuantities = (gearQuantities) => ({...BAG, gearQuantities});

  assert.equal(hasRelevantBagChange(BAG, withQuantities({a: 2})), true);
  assert.equal(hasRelevantBagChange(withQuantities({a: 2}), withQuantities({a: 3})), true);
  assert.equal(hasRelevantBagChange(withQuantities({a: 2, b: 2}), withQuantities({a: 2})), true);
  assert.equal(hasRelevantBagChange(withQuantities({a: 2, b: 3}), withQuantities({b: 3, a: 2})),
      false);
});

// --- 자격 ---

test("computeEligibility: 공유 중 수·최대 장비 수", () => {
  const trips = [
    {gearCount: 3},
    {gearCount: 7},
    {gearCount: 12, excluded: true},
    {gearCount: 6, hidden: true},
    {gearCount: 5},
  ];

  assert.deepEqual(computeEligibility({enabled: true, trips}), {
    eligible: true,
    sharedTripCount: 2,
    maxTripGearCount: 7,
  });
  assert.deepEqual(computeEligibility({enabled: false, trips}), {
    eligible: false,
    sharedTripCount: 0,
    maxTripGearCount: 7,
  });
  assert.deepEqual(computeEligibility({enabled: true, trips: [{gearCount: 4}]}), {
    eligible: false,
    sharedTripCount: 0,
    maxTripGearCount: 4,
  });
  assert.deepEqual(computeEligibility({enabled: true, trips: undefined}), {
    eligible: false,
    sharedTripCount: 0,
    maxTripGearCount: 0,
  });
});

test("hasStatsChanged", () => {
  const stats = {eligible: true, sharedTripCount: 1, maxTripGearCount: 6};

  assert.equal(hasStatsChanged({...stats, enabled: true}, stats), false);
  assert.equal(hasStatsChanged({enabled: true}, stats), true);
  assert.equal(hasStatsChanged({...stats, sharedTripCount: 2}, stats), true);
  assert.equal(hasStatsChanged(undefined, stats), true);
});

// --- 변경 판정 ---

test("isSnapshotUnchanged: sharedAt·hidden·키 순서 무시", () => {
  const next = buildPublicTrip({
    bag: {name: "x", userId: "u"},
    gears: [normalizeGear(makeGear(), "a")],
    ownerName: "n",
  });
  const existing = {
    ...JSON.parse(JSON.stringify(next)),
    sharedAt: {_seconds: 1},
    hidden: true,
  };

  assert.equal(isSnapshotUnchanged(existing, next), true);
  assert.equal(isSnapshotUnchanged(null, next), false);
  assert.equal(isSnapshotUnchanged({...existing, ownerName: "m"}, next), false);
  assert.equal(isSnapshotUnchanged({...existing, month: "2026-01"}, next),
      false);
});

test("hasRelevantBagChange: 패킹·예보·메모·좌표만 바뀌면 false", () => {
  const before = {...BAG};

  assert.equal(hasRelevantBagChange(before, {...BAG, packedGears: []}), false);
  assert.equal(hasRelevantBagChange(before, {...BAG, memo: "x", weather: {}}),
      false);
  assert.equal(hasRelevantBagChange(before, {
    ...BAG,
    location: {...BAG.location, latitude: 38, longitude: 129},
  }), false);
  // 예정 여행(frozen 아님)의 예보 갱신은 스냅샷에 들어가지 않는다.
  assert.equal(hasRelevantBagChange(
      {...BAG, weather: {frozen: false, daily: [{date: "2026-01-10", code: 0}]}},
      {...BAG, weather: {frozen: false, daily: [{date: "2026-01-10", code: 3}]}},
  ), false);
  // 여행지 이름(TX-1 버전 2)과 끝난 여행의 날씨는 영향이 있다.
  assert.equal(hasRelevantBagChange(before, {
    ...BAG,
    location: {...BAG.location, name: "다른 이름"},
  }), true);
  assert.equal(hasRelevantBagChange(before, {
    ...BAG,
    weather: {frozen: true, daily: [{date: "2026-01-10", code: 0}]},
  }), true);
  assert.equal(hasRelevantBagChange(before, {...BAG, name: "새 이름"}), true);
  assert.equal(hasRelevantBagChange(before, {...BAG, gears: ["a"]}), true);
  assert.equal(hasRelevantBagChange(before, {
    ...BAG,
    location: {campSpotId: "s2"},
  }), true);
  assert.equal(hasRelevantBagChange(before, {...BAG, location: undefined}),
      true);
  assert.equal(hasRelevantBagChange(before, {
    ...BAG,
    tripExchangeExcluded: true,
  }), true);
  assert.equal(hasRelevantBagChange(undefined, BAG), true);
  assert.equal(hasRelevantBagChange(BAG, undefined), true);
  assert.equal(hasRelevantBagChange(undefined, undefined), false);
});

test("hasRelevantGearChange: 메모·사진·사용 기록만 바뀌면 false", () => {
  const before = makeGear();

  assert.equal(hasRelevantGearChange(before, makeGear({
    memo: "새 메모",
    imageUrl: "x",
    used: [],
    useless: ["b1"],
    productImageUrl: "y",
    createDate: 1,
  })), false);
  assert.equal(hasRelevantGearChange(before, makeGear({weight: 900})), true);
  assert.equal(hasRelevantGearChange(before, makeGear({bags: []})), true);
  assert.equal(hasRelevantGearChange(before, makeGear({nameKorean: "새"})),
      true);
  assert.equal(hasRelevantGearChange(undefined, before), true);
});

test("collectGearBagIds: 전후 bags 합집합", () => {
  assert.deepEqual(
      collectGearBagIds({bags: ["a", "b"]}, {bags: ["b", "c", ""]}),
      ["a", "b", "c"],
  );
  assert.deepEqual(collectGearBagIds(undefined, {bags: ["a"]}), ["a"]);
  assert.deepEqual(collectGearBagIds({}, undefined), []);
});

test("isFunctionOwnedOnlyChange: 함수 필드만 바뀐 쓰기는 무시", () => {
  const before = {enabled: true, termsVersion: 1, agreedAt: {_seconds: 1}};

  assert.equal(isFunctionOwnedOnlyChange(before, {
    ...before,
    eligible: true,
    sharedTripCount: 2,
    maxTripGearCount: 9,
    updatedAt: {_seconds: 5},
  }), true);
  assert.equal(isFunctionOwnedOnlyChange(before, {...before}), true);
  assert.equal(isFunctionOwnedOnlyChange(before, {...before, enabled: false}),
      false);
  assert.equal(isFunctionOwnedOnlyChange(before, {...before, termsVersion: 2}),
      false);
  assert.equal(isFunctionOwnedOnlyChange(undefined, before), false);
  assert.equal(isFunctionOwnedOnlyChange(before, undefined), false);
});

test("countBagGearIds: 중복·빈 값·문자열 아닌 값 제외", () => {
  assert.equal(countBagGearIds({gears: ["a", "b", "a", "", 3, null]}), 2);
  assert.equal(countBagGearIds({}), 0);
  assert.equal(countBagGearIds(null), 0);
});

test("computeMaxTripGearCount: 빼지 않은 배낭의 장비 id 수 최댓값(배낭 문서만)", () => {
  assert.equal(computeMaxTripGearCount([
    {gears: ["a", "b", "c"]},
    {gears: ["a", "b", "c", "d", "e", "f"], tripExchangeExcluded: true},
    {gears: ["a", "b", "c", "d"]},
    null,
  ]), 4);
  assert.equal(computeMaxTripGearCount([]), 0);
});

test("computeOwnerStats: count 집계 − 숨김, 꺼짐이면 0", () => {
  const bags = [{gears: ["a", "b", "c", "d", "e"]}, {gears: ["a"]}];

  assert.deepEqual(
      computeOwnerStats({enabled: true, ownerTripCount: 3, hiddenTripCount: 1, bags}),
      {eligible: true, sharedTripCount: 2, maxTripGearCount: 5},
  );
  assert.deepEqual(
      computeOwnerStats({enabled: true, ownerTripCount: 1, hiddenTripCount: 1, bags}),
      {eligible: false, sharedTripCount: 0, maxTripGearCount: 5},
  );
  assert.deepEqual(
      computeOwnerStats({enabled: false, ownerTripCount: 3, hiddenTripCount: 0, bags: []}),
      {eligible: false, sharedTripCount: 0, maxTripGearCount: 0},
  );
  assert.deepEqual(
      computeOwnerStats({enabled: true, ownerTripCount: undefined, hiddenTripCount: 5, bags}),
      {eligible: false, sharedTripCount: 0, maxTripGearCount: 5},
  );
});

test("hasNicknameChanged: 공백만 다르면 변경 아님, 생김·지움은 변경", () => {
  assert.equal(readNickname({nickname: " hiker "}), "hiker");
  assert.equal(readNickname(null), "");
  assert.equal(hasNicknameChanged({nickname: "a"}, {nickname: "b"}), true);
  assert.equal(hasNicknameChanged({nickname: "a"}, {nickname: " a "}), false);
  assert.equal(hasNicknameChanged({nickname: "a", bags: ["x"]}, {nickname: "a", bags: []}), false);
  assert.equal(hasNicknameChanged({}, {nickname: "a"}), true);
  assert.equal(hasNicknameChanged({nickname: "a"}, {}), true);
});

test("readWeight 규칙: 쉼표 제거 → Number → parseFloat 폴백, 음수·비숫자 0", () => {
  assert.equal(readWeight("1,234,5"), 12345);
  assert.equal(readWeight("1,250g"), 1250);
  assert.equal(readWeight("-5"), 0);
  assert.equal(readWeight(Infinity), 0);
  assert.equal(readWeight(true), 0);
  assert.equal(readWeight("12.5"), 12.5);
});

// --- 여행지 이름·날씨(TX-1 버전 2, DM-39) ---

const FROZEN_WEATHER = {
  fetchedAt: "2026-01-12T00:00:00.000Z",
  locationName: "설악산",
  latitude: 38.1,
  longitude: 128.4,
  frozen: true,
  kind: "actual",
  daily: [
    {date: "2026-01-11", code: 3, tempMin: -8.2, tempMax: -1.5, precipSum: 0,
      precipProb: 10, windSpeedMax: 6.1, windGustMax: 12, source: "archive"},
    {date: "2026-01-10", code: 71, tempMin: -10, tempMax: -3, precipSum: 2.4,
      precipProb: 80, windSpeedMax: 8, windGustMax: 15, source: "archive"},
  ],
};

const V2_BAG = {
  ...BAG,
  location: {name: "  설악산 소공원  ", latitude: 38.1, longitude: 128.4,
    campSpotId: "s1"},
  weather: FROZEN_WEATHER,
};

test("canShareConditions: termsVersion 2 이상만", () => {
  assert.equal(CONDITIONS_TERMS_VERSION, 2);
  assert.equal(canShareConditions({enabled: true, termsVersion: 2}), true);
  assert.equal(canShareConditions({enabled: true, termsVersion: 3}), true);
  assert.equal(canShareConditions({enabled: true, termsVersion: 1}), false);
  assert.equal(canShareConditions({enabled: true, termsVersion: "2"}), false);
  assert.equal(canShareConditions({enabled: true}), false);
  assert.equal(canShareConditions(null), false);
});

test("readLocationName: 앞뒤 공백 제거, 최대 60자, 없으면 빈 문자열", () => {
  assert.equal(MAX_LOCATION_NAME_LENGTH, 60);
  assert.equal(readLocationName(V2_BAG), "설악산 소공원");
  assert.equal(readLocationName({location: {name: "가".repeat(80)}}),
      "가".repeat(60));
  assert.equal(readLocationName({location: {name: "   "}}), "");
  assert.equal(readLocationName({location: {name: 3}}), "");
  assert.equal(readLocationName({}), "");
  assert.equal(readLocationName(null), "");
});

test("buildTripWeather: frozen 이 아니면 없음", () => {
  assert.equal(buildTripWeather({...FROZEN_WEATHER, frozen: false}), undefined);
  assert.equal(buildTripWeather({...FROZEN_WEATHER, frozen: "true"}), undefined);
  assert.equal(buildTripWeather({frozen: true, daily: "x"}), undefined);
  assert.equal(buildTripWeather({frozen: true, daily: []}), undefined);
  assert.equal(buildTripWeather(undefined), undefined);
});

test("buildTripWeather: 날짜순, 5개 필드만(날짜·좌표·source·강수확률·돌풍 제외)", () => {
  assert.deepEqual(buildTripWeather(FROZEN_WEATHER), [
    {code: 71, tempMin: -10, tempMax: -3, precipSum: 2.4, windSpeedMax: 8},
    {code: 3, tempMin: -8.2, tempMax: -1.5, precipSum: 0, windSpeedMax: 6.1},
  ]);
});

test("buildTripWeather: 유한한 숫자가 아닌 값은 뺀다, 빈 일차·객체 아닌 항목은 버린다", () => {
  const weather = buildTripWeather({
    frozen: true,
    daily: [
      {date: "2026-01-10", code: "3", tempMin: NaN, tempMax: 4,
        precipSum: Infinity, windSpeedMax: null},
      null,
      "x",
      {date: "2026-01-11", code: "x", tempMin: "1"},
      {date: "2026-01-12", code: 0},
    ],
  });

  assert.deepEqual(weather, [{tempMax: 4}, {code: 0}]);
});

test("buildTripWeather: 최대 14일", () => {
  assert.equal(MAX_WEATHER_DAYS, 14);

  const daily = Array.from({length: 20}, (_value, index) => ({
    date: `2026-02-${String(index + 1).padStart(2, "0")}`,
    code: index,
  }));
  const weather = buildTripWeather({frozen: true, daily: daily.reverse()});

  assert.equal(weather.length, 14);
  assert.deepEqual(weather.map((day) => day.code),
      Array.from({length: 14}, (_value, index) => index));
});

test("buildPublicTrip: 버전 1이면 박지 이름만(이전 범위)", () => {
  const trip = buildPublicTrip({
    bag: V2_BAG,
    gears: [],
    ownerName: "n",
    campSpotName: "설악 대피소",
    includeConditions: false,
  });

  assert.equal(trip.campSpotName, "설악 대피소");
  ["locationName", "campSpotId", "weather"]
      .forEach((key) => assert.equal(key in trip, false, key));
});

test("buildPublicTrip: 버전 2면 여행지 이름·박지 id·끝난 여행 날씨, 좌표는 없다", () => {
  const trip = buildPublicTrip({
    bag: V2_BAG,
    gears: [],
    ownerName: "n",
    campSpotName: "설악 대피소",
    includeConditions: true,
  });

  assert.equal(trip.campSpotName, "설악 대피소");
  assert.equal(trip.locationName, "설악산 소공원");
  assert.equal(trip.campSpotId, "s1");
  assert.equal(trip.weather.length, 2);

  const json = JSON.stringify(trip);

  ["latitude", "longitude", "38.1", "128.4", "date", "2026-01-1", "source",
    "archive", "precipProb", "windGustMax", "fetchedAt", "startDate"]
      .forEach((word) => assert.equal(json.includes(word), false, word));
});

test("buildPublicTrip: 버전 2라도 예정 여행(frozen false)은 날씨 없음, 빈 이름·박지 id 는 뺀다", () => {
  const trip = buildPublicTrip({
    bag: {
      ...V2_BAG,
      location: {name: " ", latitude: 1, longitude: 2, campSpotId: 7},
      weather: {...FROZEN_WEATHER, frozen: false},
    },
    gears: [],
    ownerName: "n",
    includeConditions: true,
  });

  ["locationName", "campSpotId", "weather", "campSpotName"]
      .forEach((key) => assert.equal(key in trip, false, key));
});

test("planSnapshotWrite: 기존 문서가 없으면 set + sharedAt + 복원한 댓글 수", () => {
  const trip = {name: "a", month: "2026-01"};

  assert.deepEqual(planSnapshotWrite({trip, existing: null, restoredCommentCount: 2}), {
    mode: "set",
    data: {name: "a", month: "2026-01", commentCount: 2},
    deleteFields: [],
    setSharedAt: true,
  });
  assert.deepEqual(
      planSnapshotWrite({trip, existing: undefined, restoredCommentCount: 0}).data,
      {name: "a", month: "2026-01"},
  );
  assert.deepEqual(
      planSnapshotWrite({trip, existing: null, restoredCommentCount: -3.5}).data,
      {name: "a", month: "2026-01"},
  );
});

test("planSnapshotWrite: 기존 문서는 update — hidden·commentCount·sharedAt 은 싣지 않고 없어진 옵셔널 키는 지운다", () => {
  const plan = planSnapshotWrite({
    trip: {name: "b", locationName: "설악산"},
    existing: {
      name: "a",
      month: "2026-01",
      campSpotName: "대피소",
      weather: [{code: 0}],
      hidden: true,
      commentCount: 4,
      sharedAt: {_seconds: 1},
      unknownField: 1,
    },
    restoredCommentCount: 9,
  });

  assert.equal(plan.mode, "update");
  assert.deepEqual(plan.data, {name: "b", locationName: "설악산"});
  assert.deepEqual(plan.deleteFields.sort(), ["campSpotName", "month", "weather"]);
  assert.equal(plan.setSharedAt, false);
  ["hidden", "commentCount", "sharedAt"]
      .forEach((key) => assert.equal(key in plan.data, false, key));
});

test("planSnapshotWrite: sharedAt 이 없는 옛 문서는 갱신 때 채운다", () => {
  const plan = planSnapshotWrite({trip: {name: "b"}, existing: {name: "a"}});

  assert.equal(plan.mode, "update");
  assert.equal(plan.setSharedAt, true);
});

test("readLocationName: 끝에 붙은 번지 토큰을 뗀다", () => {
  const read = (name) => readLocationName({location: {name}});

  assert.equal(read("강원 인제군 북면 용대리 산 12-1"), "강원 인제군 북면 용대리");
  assert.equal(read("경기도 성남시 분당구 미금일로 58"), "경기도 성남시 분당구 미금일로");
  assert.equal(read("서울 중구 세종대로 58번지"), "서울 중구 세종대로");
  assert.equal(read("서울 중구 세종대로 12-1번지"), "서울 중구 세종대로");
  assert.equal(read("부산 해운대구 우동 58호"), "부산 해운대구 우동");
  assert.equal(read("강원 인제군 북면 용대리 산12-1"), "강원 인제군 북면 용대리");
  assert.equal(read("강원  인제군   용대리 12 3"), "강원 인제군 용대리");
});

test("readLocationName: 번지 패턴이 아닌 토큰은 그대로, 다 지워지면 빈 값", () => {
  const read = (name) => readLocationName({location: {name}});

  assert.equal(read("지리산 세석대피소"), "지리산 세석대피소");
  assert.equal(read("강씨봉"), "강씨봉");
  assert.equal(read("자라섬 제2야영장"), "자라섬 제2야영장");
  assert.equal(read("남산 2호선"), "남산 2호선");
  assert.equal(read("한라산"), "한라산");
  assert.equal(read("산 12-1"), "");
  assert.equal(read("58"), "");
});

test("buildPublicTrip: 번지만 있는 여행지 이름은 필드를 뺀다", () => {
  const trip = buildPublicTrip({
    bag: {...V2_BAG, location: {name: "산 12-1", latitude: 1, longitude: 2}},
    gears: [],
    ownerName: "n",
    includeConditions: true,
  });

  assert.equal("locationName" in trip, false);
});

test("isSnapshotUnchanged: commentCount 는 비교하지 않는다", () => {
  const next = buildPublicTrip({
    bag: V2_BAG,
    gears: [],
    ownerName: "n",
    includeConditions: true,
  });
  const existing = {...JSON.parse(JSON.stringify(next)), commentCount: 4};

  assert.equal(isSnapshotUnchanged(existing, next), true);
  assert.equal(isSnapshotUnchanged({...existing, weather: []}, next), false);
});
