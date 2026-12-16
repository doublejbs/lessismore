import {test} from "node:test";
import assert from "node:assert/strict";

import {
  MIN_SHARED_GEAR_COUNT,
  buildPublicTrip,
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

test("hasRelevantBagChange: 패킹·날씨·메모만 바뀌면 false", () => {
  const before = {...BAG};

  assert.equal(hasRelevantBagChange(before, {...BAG, packedGears: []}), false);
  assert.equal(hasRelevantBagChange(before, {...BAG, memo: "x", weather: {}}),
      false);
  assert.equal(hasRelevantBagChange(before, {
    ...BAG,
    location: {...BAG.location, name: "다른 이름"},
  }), false);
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
