// 여행 둘러보기 공개 스냅샷(앱 레포 specs/TripExchange.md TX-1·TX-3, DataModel.md DM-39).
// Firebase 를 import 하지 않는 순수 함수만 둔다 — tripExchange.js(트리거)가 조립한다.

import {
  hasMultiple,
  multiplyWeight,
  readGearQuantity,
  readQuantity,
  roundWeight,
  toQuantityField,
} from "./gearQuantity.js";

// 장비가 이 수보다 적은 여행은 공유하지 않는다(TX-1).
export const MIN_SHARED_GEAR_COUNT = 5;

// 이 동의 버전부터 여행지 이름·끝난 여행 날씨를 공유한다(TX-1·TX-2, 2026-12-16).
export const CONDITIONS_TERMS_VERSION = 2;
// 공개 사본 여행지 이름 최대 길이(코드 포인트).
export const MAX_LOCATION_NAME_LENGTH = 60;
// 공개 사본 날씨 최대 일수.
export const MAX_WEATHER_DAYS = 14;
// 공개 사본 날씨 일차에 남기는 값. 날짜·좌표·source·강수확률·돌풍은 넣지 않는다(DM-39).
const WEATHER_DAY_FIELDS = [
  "code",
  "tempMin",
  "tempMax",
  "precipSum",
  "windSpeedMax",
];

const KST_OFFSET_MS = 9 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

// 함수만 쓰는 동의 문서 필드. 이 필드만 바뀐 쓰기는 동의 트리거가 무시한다(무한 루프 방지).
export const FUNCTION_OWNED_CONSENT_FIELDS = [
  "eligible",
  "sharedTripCount",
  "maxTripGearCount",
  "updatedAt",
];

// 스냅샷에 영향을 주는 장비 필드. 메모·사진·사용 기록 등은 무시한다.
export const RELEVANT_GEAR_FIELDS = [
  "name",
  "nameKorean",
  "company",
  "companyKorean",
  "category",
  "weight",
  "isCustom",
  "bags",
];

// 스냅샷에 영향을 주는 배낭 필드. 패킹·메모 등은 무시한다.
// 여행지(location)·날씨(weather)는 hasRelevantBagChange 가 공개 사본에 들어가는 값만 따로 비교한다.
const RELEVANT_BAG_FIELDS = [
  "name",
  "gears",
  "gearQuantities",
  "startDate",
  "endDate",
  "userId",
  "tripExchangeExcluded",
];

export const Season = Object.freeze({
  SPRING: "spring",
  SUMMER: "summer",
  AUTUMN: "autumn",
  WINTER: "winter",
});

export const NightsBucket = Object.freeze({
  DAY: "day",
  ONE: "1",
  TWO: "2",
  THREE_PLUS: "3plus",
});

const readText = (value) => (typeof value === "string" ? value.trim() : "");

const readArray = (value) => (Array.isArray(value) ? value : []);

const isFiniteNumber = (value) =>
  typeof value === "number" && Number.isFinite(value);

const pad2 = (value) => String(value).padStart(2, "0");

// ISO 문자열·Date·Firestore Timestamp(toDate)를 Date 로. 못 읽으면 null.
const toDateValue = (value) => {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value;
  }

  if (value && typeof value.toDate === "function") {
    return toDateValue(value.toDate());
  }

  if (typeof value !== "string" || value.trim().length === 0) {
    return null;
  }

  const date = new Date(value.trim());

  return Number.isNaN(date.getTime()) ? null : date;
};

// KST 달력 날짜 {year, month(1-12), day}. 못 읽으면 null.
export const toKstDate = (value) => {
  const date = toDateValue(value);

  if (!date) {
    return null;
  }

  const shifted = new Date(date.getTime() + KST_OFFSET_MS);

  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth() + 1,
    day: shifted.getUTCDate(),
  };
};

// 시작일 기준 `YYYY-MM`(KST). 시작일이 없으면 undefined.
export const computeMonth = (startDate) => {
  const kst = toKstDate(startDate);

  if (!kst) {
    return undefined;
  }

  return `${kst.year}-${pad2(kst.month)}`;
};

// 3–5 봄, 6–8 여름, 9–11 가을, 12–2 겨울. 시작일이 없으면 undefined.
export const computeSeason = (startDate) => {
  const kst = toKstDate(startDate);

  if (!kst) {
    return undefined;
  }

  if (kst.month >= 3 && kst.month <= 5) {
    return Season.SPRING;
  }

  if (kst.month >= 6 && kst.month <= 8) {
    return Season.SUMMER;
  }

  if (kst.month >= 9 && kst.month <= 11) {
    return Season.AUTUMN;
  }

  return Season.WINTER;
};

const toKstDayNumber = (kst) =>
  Date.UTC(kst.year, kst.month - 1, kst.day) / DAY_MS;

// 박 수 = KST 날짜 차이(당일 0). 날짜가 없거나 끝이 시작보다 앞이면 undefined.
export const computeNights = (startDate, endDate) => {
  const start = toKstDate(startDate);
  const end = toKstDate(endDate);

  if (!start || !end) {
    return undefined;
  }

  const nights = toKstDayNumber(end) - toKstDayNumber(start);

  if (nights < 0) {
    return undefined;
  }

  return nights;
};

// 검색용 박수 구간(TX-4).
export const nightsBucket = (nights) => {
  if (typeof nights !== "number" || !Number.isFinite(nights) || nights < 0) {
    return undefined;
  }

  if (nights === 0) {
    return NightsBucket.DAY;
  }

  if (nights === 1) {
    return NightsBucket.ONE;
  }

  if (nights === 2) {
    return NightsBucket.TWO;
  }

  return NightsBucket.THREE_PLUS;
};

// 무게(g) 파싱 규칙 — 앱 스냅샷 표시·복사(TX-9)도 같은 규칙을 쓴다(DM-3 string·number 혼재).
//   1) number 면 그대로.
//   2) string 이면 쉼표(,)를 모두 지우고 앞뒤 공백을 뗀 뒤 Number().
//   3) 2)가 NaN 이면 같은 문자열(쉼표 제거)에 parseFloat — 앞쪽 숫자만 읽는다("652g" → 652).
//   4) 그 밖의 타입·NaN·Infinity·음수는 0.
// 예: 650 → 650, "1,250" → 1250, " 652g " → 652, "abc" → 0, "-5" → 0.
export const readWeight = (value) => {
  let weight = NaN;

  if (typeof value === "number") {
    weight = value;
  } else if (typeof value === "string") {
    weight = Number(value.replace(/,/g, "").trim());

    if (Number.isNaN(weight)) {
      weight = parseFloat(value.replace(/,/g, ""));
    }
  }

  if (!Number.isFinite(weight) || weight < 0) {
    return 0;
  }

  return weight;
};

// 원본 장비 문서의 표시 필드만 뽑는다. 메모·사진·사용 기록·bags 는 넣지 않는다(DM-39).
export const normalizeGear = (gearDoc, id) => {
  const data = gearDoc || {};

  return {
    id: String(id),
    name: readText(data.name),
    nameKorean: readText(data.nameKorean),
    company: readText(data.company),
    companyKorean: readText(data.companyKorean),
    category: readText(data.category),
    weight: readWeight(data.weight),
    isCustom: data.isCustom === true,
  };
};

// 배낭 장비 id 순서대로, 창고에 있는 장비만(중복 id 는 한 번만) 정규화한다.
// 2개 이상 담은 장비에는 quantity 를 붙인다(weight 는 한 개 무게 그대로 — GQ-7).
// gearsById: {[id]: gearData} 또는 Map.
export const listBagGears = (bag, gearsById) => {
  const lookup = (id) => {
    if (gearsById instanceof Map) {
      return gearsById.get(id);
    }

    return gearsById && Object.prototype.hasOwnProperty.call(gearsById, id) ?
      gearsById[id] :
      undefined;
  };
  const seen = new Set();
  const gears = [];

  readArray(bag && bag.gears).forEach((rawId) => {
    if (typeof rawId !== "string" || rawId.length === 0 || seen.has(rawId)) {
      return;
    }

    seen.add(rawId);

    const data = lookup(rawId);

    if (!data) {
      return;
    }

    gears.push({
      ...normalizeGear(data, rawId),
      ...toQuantityField(readGearQuantity(bag.gearQuantities, rawId)),
    });
  });

  return gears;
};

export const isShareable = ({consentEnabled, bag, gearCount}) =>
  consentEnabled === true &&
  Boolean(bag) &&
  bag.tripExchangeExcluded !== true &&
  typeof gearCount === "number" &&
  gearCount >= MIN_SHARED_GEAR_COUNT;

// 카탈로그 장비 id 만(중복 제거) — 장비별 여행 array-contains 용(TX-10).
const collectCatalogGearIds = (gears) => {
  const ids = [];

  gears.forEach((gear) => {
    if (!gear.isCustom && !ids.includes(gear.id)) {
      ids.push(gear.id);
    }
  });

  return ids;
};

// 수량이 있으면 더하며 생긴 소수 오차도 0.01g 에서 정리한다.
// 수량이 없는 여행은 이미 저장된 사본과 같은 값이 나오게 합을 그대로 둔다.
const sumWeight = (gears) => {
  const total = gears.reduce((sum, gear) =>
    sum + multiplyWeight(gear.weight, gear.quantity), 0);
  const hasQuantity = gears.some((gear) => hasMultiple(readQuantity(gear.quantity)));

  return hasQuantity ? roundWeight(total) : total;
};

// DM-39 public-trips 문서(sharedAt·hidden·commentCount 제외 — 호출부가 붙인다).
// 정확한 날짜·좌표·예정 여행 날씨·메모는 절대 넣지 않는다(TX-1). 없는 옵셔널 필드는 키 자체를 뺀다.
// includeConditions: 소유자 동의 버전이 2 이상일 때만 true — 여행지 이름·박지 id·끝난 여행 날씨(TX-1).
export const buildPublicTrip = ({
  bag,
  gears,
  ownerName,
  campSpotName,
  includeConditions = false,
}) => {
  const safeBag = bag || {};
  const safeGears = readArray(gears);
  const month = computeMonth(safeBag.startDate);
  const season = computeSeason(safeBag.startDate);
  const nights = computeNights(safeBag.startDate, safeBag.endDate);
  const bucket = nightsBucket(nights);
  const trip = {
    ownerId: readText(safeBag.userId),
    ownerName: readText(ownerName),
    name: readText(safeBag.name),
    totalWeight: sumWeight(safeGears),
    gearCount: safeGears.length,
    gears: safeGears.map((gear) => ({...gear})),
    gearIds: collectCatalogGearIds(safeGears),
  };

  if (month !== undefined) {
    trip.month = month;
  }

  if (season !== undefined) {
    trip.season = season;
  }

  if (nights !== undefined) {
    trip.nights = nights;
    trip.nightsBucket = bucket;
  }

  const spotName = readText(campSpotName);

  if (spotName.length > 0) {
    trip.campSpotName = spotName;
  }

  if (includeConditions !== true) {
    return trip;
  }

  const locationName = readLocationName(safeBag);
  const campSpotId = readCampSpotId(safeBag);
  const weather = buildTripWeather(safeBag.weather);

  if (locationName.length > 0) {
    trip.locationName = locationName;
  }

  if (campSpotId.length > 0) {
    trip.campSpotId = campSpotId;
  }

  if (weather !== undefined) {
    trip.weather = weather;
  }

  return trip;
};

// 소유자 동의 버전이 2 이상인지(여행지 이름·날씨 공유 범위).
export const canShareConditions = (consent) =>
  Boolean(consent) &&
  isFiniteNumber(consent.termsVersion) &&
  consent.termsVersion >= CONDITIONS_TERMS_VERSION;

// 주소 끝 번지 토큰: `산`, `58`, `12-1`, `58번지`, `12-1번지`, `58호`, `산12-1`. 토큰 전체가 맞을 때만.
const ADDRESS_NUMBER_TOKEN = /^(산|산?\d+(-\d+)?(번지|호)?)$/;

// 끝에 붙은 번지 토큰을 뒤에서부터 뗀다(직접 고른 위치는 역지오코딩 주소라 번지까지 들어온다).
// `지리산 세석대피소`·`강씨봉`·`제2야영장`처럼 이름 일부인 토큰은 그대로 둔다.
const stripAddressNumbers = (name) => {
  const tokens = name.split(/\s+/).filter((token) => token.length > 0);

  while (tokens.length > 0 && ADDRESS_NUMBER_TOKEN.test(tokens[tokens.length - 1])) {
    tokens.pop();
  }

  return tokens.join(" ");
};

// bag.location.name — 앞뒤 공백 제거, 끝 번지 제거, 최대 60자(코드 포인트). 좌표는 읽지 않는다.
export const readLocationName = (bag) => {
  const location = bag && bag.location;
  const name = location && typeof location === "object" ?
    stripAddressNumbers(readText(location.name)) :
    "";

  return Array.from(name).slice(0, MAX_LOCATION_NAME_LENGTH).join("").trim();
};

const readDateKey = (day) => (typeof day.date === "string" ? day.date : "");

// 날짜가 없는 일차는 뒤로 보낸다(정렬은 안정적이라 원래 순서를 지킨다).
const compareWeatherDays = (a, b) => {
  const dateA = readDateKey(a);
  const dateB = readDateKey(b);

  if (dateA === dateB) {
    return 0;
  }

  if (dateA.length === 0) {
    return 1;
  }

  if (dateB.length === 0) {
    return -1;
  }

  return dateA < dateB ? -1 : 1;
};

const pickWeatherDay = (day) =>
  WEATHER_DAY_FIELDS.reduce((result, field) => {
    if (isFiniteNumber(day[field])) {
      result[field] = day[field];
    }

    return result;
  }, {});

// 끝난 여행(bag.weather.frozen === true)의 일별 날씨 → [{code, tempMin, tempMax, precipSum, windSpeedMax}].
// 날짜순으로 정렬하고 날짜는 버린다(일차 순서만 남긴다). 유한한 숫자가 아닌 값은 빼고,
// 남는 값이 없는 일차는 버린다. 최대 14일. 결과가 비면 undefined(필드 생략).
export const buildTripWeather = (weather) => {
  if (!weather || typeof weather !== "object" || weather.frozen !== true ||
    !Array.isArray(weather.daily)) {
    return undefined;
  }

  const days = weather.daily
      .filter((day) => day && typeof day === "object")
      .sort(compareWeatherDays)
      .map(pickWeatherDay)
      .filter((day) => Object.keys(day).length > 0)
      .slice(0, MAX_WEATHER_DAYS);

  return days.length > 0 ? days : undefined;
};

const readCommentCount = (value) =>
  isFiniteNumber(value) && value > 0 ? Math.floor(value) : 0;

// buildPublicTrip 이 조건에 따라 넣거나 빼는 키. 기존 문서를 갱신할 때 새 스냅샷에 없으면 지운다.
export const SNAPSHOT_OPTIONAL_FIELDS = [
  "month",
  "season",
  "nights",
  "nightsBucket",
  "campSpotName",
  "locationName",
  "campSpotId",
  "weather",
];

/**
 * 스냅샷 쓰기 계획(DM-39). Firestore 값(serverTimestamp·delete)은 호출부가 붙인다.
 * - 기존 문서 없음 → set. sharedAt 을 쓰고, 남아 있던 댓글 수(restoredCommentCount)를 복원한다.
 * - 기존 문서 있음 → update. 함수만 쓰는 hidden·commentCount 와 sharedAt 은 싣지 않는다 —
 *   읽기~커밋 사이의 댓글 수 증감·운영자 숨김을 덮어쓰지 않고, 최근 공유순이 흔들리지 않게.
 *   새 스냅샷에 없는 옵셔널 키는 deleteFields 로 지운다. sharedAt 이 없는 옛 문서만 채운다.
 * 반환: {mode: "set"|"update", data, deleteFields, setSharedAt}.
 */
export const planSnapshotWrite = ({trip, existing, restoredCommentCount}) => {
  if (!existing) {
    const data = {...trip};
    const commentCount = readCommentCount(restoredCommentCount);

    if (commentCount > 0) {
      data.commentCount = commentCount;
    }

    return {mode: "set", data, deleteFields: [], setSharedAt: true};
  }

  const data = {...trip};

  delete data.hidden;
  delete data.commentCount;
  delete data.sharedAt;

  return {
    mode: "update",
    data,
    deleteFields: SNAPSHOT_OPTIONAL_FIELDS.filter((field) =>
      !(field in data) && Object.prototype.hasOwnProperty.call(existing, field)),
    setSharedAt: existing.sharedAt === undefined || existing.sharedAt === null,
  };
};

// trips: [{gearCount, excluded, hidden}] — 소유자의 배낭별 요약(TX-3, DM-39).
// 공유 중 = 동의 && 빼지 않음 && 장비 5개 이상 && 운영자 숨김 아님.
export const computeEligibility = ({enabled, trips}) => {
  let sharedTripCount = 0;
  let maxTripGearCount = 0;

  readArray(trips).forEach((trip) => {
    if (trip.excluded === true) {
      return;
    }

    const gearCount = typeof trip.gearCount === "number" ? trip.gearCount : 0;

    maxTripGearCount = Math.max(maxTripGearCount, gearCount);

    if (enabled === true && trip.hidden !== true &&
      gearCount >= MIN_SHARED_GEAR_COUNT) {
      sharedTripCount += 1;
    }
  });

  return {
    eligible: enabled === true && sharedTripCount >= 1,
    sharedTripCount,
    maxTripGearCount,
  };
};

// 키 순서와 무관한 비교용 직렬화. Timestamp 등은 JSON 직렬화 결과로 비교한다.
const canonicalize = (value) => {
  if (Array.isArray(value)) {
    return value.map(canonicalize);
  }

  if (value && typeof value === "object" && !(value instanceof Date) &&
    typeof value.toJSON !== "function") {
    return Object.keys(value)
        .sort()
        .reduce((result, key) => {
          if (value[key] !== undefined) {
            result[key] = canonicalize(value[key]);
          }

          return result;
        }, {});
  }

  return value;
};

export const isSameValue = (a, b) =>
  JSON.stringify(canonicalize(a)) === JSON.stringify(canonicalize(b));

const pickFields = (data, fields) =>
  fields.reduce((result, field) => {
    result[field] = data ? data[field] : undefined;

    return result;
  }, {});

// 기존 문서와 새 스냅샷의 내용이 같은지. 함수 소유 필드(sharedAt·hidden·commentCount)는 비교하지 않는다 —
// 새 스냅샷에는 없고, 갱신 쓰기도 이 필드를 건드리지 않는다(planSnapshotWrite). 같으면 다시 쓰지 않는다.
export const isSnapshotUnchanged = (existing, next) => {
  if (!existing) {
    return false;
  }

  const strip = (data) => {
    const rest = {...data};

    delete rest.sharedAt;
    delete rest.hidden;
    delete rest.commentCount;

    return rest;
  };

  return isSameValue(strip(existing), strip(next));
};

const readCampSpotId = (bag) => {
  const location = bag && bag.location;

  return location && typeof location === "object" ?
    readText(location.campSpotId) :
    "";
};

// 배낭 쓰기 중 스냅샷에 영향을 주는 변경인지. 생성·삭제는 항상 영향이 있다.
export const hasRelevantBagChange = (before, after) => {
  if (!before || !after) {
    return Boolean(before || after);
  }

  if (readCampSpotId(before) !== readCampSpotId(after)) {
    return true;
  }

  // 여행지 이름·끝난 여행 날씨(버전 2 범위). 예정 여행의 예보 갱신은 무시된다.
  if (readLocationName(before) !== readLocationName(after) ||
    !isSameValue(buildTripWeather(before.weather),
        buildTripWeather(after.weather))) {
    return true;
  }

  return !isSameValue(
      pickFields(before, RELEVANT_BAG_FIELDS),
      pickFields(after, RELEVANT_BAG_FIELDS),
  );
};

// 장비 쓰기 중 스냅샷에 영향을 주는 변경인지(메모·사진·사용 기록만 바뀌면 false).
export const hasRelevantGearChange = (before, after) => {
  if (!before || !after) {
    return Boolean(before || after);
  }

  return !isSameValue(
      pickFields(before, RELEVANT_GEAR_FIELDS),
      pickFields(after, RELEVANT_GEAR_FIELDS),
  );
};

// 장비 쓰기 전후 `bags` 의 합집합.
export const collectGearBagIds = (before, after) => {
  const ids = [];

  [before, after].forEach((data) => {
    readArray(data && data.bags).forEach((id) => {
      if (typeof id === "string" && id.length > 0 && !ids.includes(id)) {
        ids.push(id);
      }
    });
  });

  return ids;
};

// 동의 문서 쓰기가 함수 소유 필드만 바꿨는지(true 면 무시한다).
export const isFunctionOwnedOnlyChange = (before, after) => {
  if (!before || !after) {
    return false;
  }

  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);

  return [...keys].every((key) =>
    FUNCTION_OWNED_CONSENT_FIELDS.includes(key) ||
    isSameValue(before[key], after[key]));
};

// 통계가 바뀌었는지(바뀔 때만 동의 문서에 쓴다).
export const hasStatsChanged = (consentData, stats) => {
  const data = consentData || {};

  return data.eligible !== stats.eligible ||
    data.sharedTripCount !== stats.sharedTripCount ||
    data.maxTripGearCount !== stats.maxTripGearCount;
};

// 배낭 `gears` 의 서로 다른 장비 id 수(문자열·빈 값 제외). 장비 문서는 읽지 않는다.
export const countBagGearIds = (bag) => {
  const ids = new Set();

  readArray(bag && bag.gears).forEach((id) => {
    if (typeof id === "string" && id.length > 0) {
      ids.add(id);
    }
  });

  return ids.size;
};

// 빼지 않은 배낭 중 장비 id 수 최댓값(배낭 문서만으로 — 자격 미달 안내의 "지금 N개").
export const computeMaxTripGearCount = (bags) =>
  readArray(bags).reduce((max, bag) => {
    if (!bag || bag.tripExchangeExcluded === true) {
      return max;
    }

    return Math.max(max, countBagGearIds(bag));
  }, 0);

const readCount = (value) =>
  typeof value === "number" && Number.isFinite(value) && value > 0 ?
    Math.floor(value) :
    0;

// 전체 스캔 없이 통계를 만든다(TX-3, DM-39).
// ownerTripCount: public-trips where ownerId == uid 의 count(),
// hiddenTripCount: 그중 hidden == true 의 count(), bags: 소유자 배낭 문서(gears·tripExchangeExcluded).
export const computeOwnerStats = ({
  enabled,
  ownerTripCount,
  hiddenTripCount,
  bags,
}) => {
  const sharedTripCount = enabled === true ?
    Math.max(0, readCount(ownerTripCount) - readCount(hiddenTripCount)) :
    0;

  return {
    eligible: enabled === true && sharedTripCount >= 1,
    sharedTripCount,
    maxTripGearCount: computeMaxTripGearCount(bags),
  };
};

// 닉네임(공백 제거). 사용자 문서가 없거나 문자열이 아니면 "".
export const readNickname = (userData) => readText(userData && userData.nickname);

// users/{uid} 수정 중 닉네임이 바뀌었는지(ownerName 갱신 트리거).
export const hasNicknameChanged = (before, after) =>
  readNickname(before) !== readNickname(after);
