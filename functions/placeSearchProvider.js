// 여행지 검색 제공자(앱 레포 specs/Localization.md L10N-15 "여행지 검색", DataModel.md DM-41).
// 지금은 OpenStreetMap 공식 검색(Nominatim 공개 서버)이다. 제공자를 바꿀 때는 이 파일만 고친다 —
// 요청·정렬·중복 제거·지역명·출처·호출 간격이 모두 여기 있다.
//
// 이용 정책: https://operations.osmfoundation.org/policies/nominatim/
// 앱 전체 합쳐 초당 최대 1회, 앱을 밝히는 User-Agent, 출처 표시, 결과 캐시, 자동완성 금지.
// 사용자 정보(uid·IP·이메일)는 보내지 않는다.

const ENDPOINT = "https://nominatim.openstreetmap.org/search";
const USER_AGENT = "useless/1.0 (+https://lessismore-7e070.web.app)";
const REQUEST_LIMIT = 40;

// 제공자나 정렬·지역명 규칙을 고치면 올린다 — 캐시 키에 들어가 이전 결과를 쓰지 않게 된다.
export const PROVIDER_VERSION = "nominatim-2";

// 연속한 두 호출의 시작 간격. 정책 상한(초당 1회)에 여유를 둔다.
export const MIN_REQUEST_INTERVAL_MS = 1500;

export const MAX_PLACES = 12;

export const ATTRIBUTION = Object.freeze({
  text: "© OpenStreetMap contributors",
  url: "https://www.openstreetmap.org/copyright",
});

// 호출을 잠시 멈추라는 뜻으로 보는 상태 코드.
const BLOCKED_STATUSES = new Set([403, 429]);

// 로그에 남겨도 되는 값만 가진 오류. 제공자 응답 본문은 싣지 않는다.
export class PlaceProviderError extends Error {
  constructor(code, {status = null, isBlocked = false, retryAfterMs = null} = {}) {
    super(code);
    this.name = "PlaceProviderError";
    this.code = code;
    this.status = status;
    this.isBlocked = isBlocked;
    this.retryAfterMs = retryAfterMs;
  }
}

// --- 정렬 ---

// 널리 알려진 자연 지형·보호구역과 도시·마을. 같은 이름의 작은 마을이 국립공원을 덮지 않게 한다.
const RANK_PROMINENT = 0;
// 지역·등산 경로, 그리고 같은 이름의 시·읍·면을 대신하는 역.
const RANK_HINT = 1;
// 나머지 산·자연 지형·보호구역·산장·마을.
const RANK_DESTINATION = 2;
// 산길. 긴 트레일이 경로가 아니라 길 구간으로만 나온다(John Muir Trail).
const RANK_TRAIL_WAY = 3;
const RANK_OTHER = 4;
// 도로·건물·정류장·상점.
const RANK_URBAN = 5;

// importance 는 위키 문서가 없으면 종류별 기본값(산 0.16, 보호구역 0.08, 마을 0.13~0.15)이다
// (2026-12-23 응답 확인). 그보다 뚜렷이 높아야 널리 알려진 곳으로 본다.
const PROMINENT_NATURE_IMPORTANCE = 0.3;
const PROMINENT_SETTLEMENT_IMPORTANCE = 0.4;

// 이름이 같고 이 거리 안이면 같은 곳으로 본다 — 계곡이 자연 지형·관광지로 두 번 오는 경우 등.
const SAME_PLACE_METERS = 3000;
const EARTH_RADIUS_METERS = 6371000;

const MAJOR_SETTLEMENTS = new Set([
  "city", "town", "village", "municipality", "island", "archipelago", "state", "province",
]);
const SETTLEMENTS = new Set([
  ...MAJOR_SETTLEMENTS, "hamlet", "quarter", "county", "islet", "city_district", "census",
]);
const TRAIL_ROUTES = new Set(["hiking", "foot", "walking"]);
// footway 는 시내 보행로가 많아 넣지 않는다.
const TRAIL_WAYS = new Set(["path", "track", "bridleway"]);
const OUTDOOR_TOURISM = new Set(["alpine_hut", "wilderness_hut", "camp_site"]);
const OUTDOOR_WATERWAYS = new Set(["river", "waterfall"]);
const PROTECTED_BOUNDARIES = new Set(["national_park", "protected_area"]);
const URBAN_CATEGORIES = new Set([
  "highway", "building", "railway", "public_transport", "aeroway", "aerialway", "amenity",
  "shop", "office", "craft", "tourism", "information", "route",
]);

const isFilledText = (value) => typeof value === "string" && value.trim() !== "";

const getLocalities = ({city, town, village, municipality} = {}) =>
  [city, town, village, municipality].filter((part) => isFilledText(part));

const isNature = ({category, type}) =>
  (category === "natural" && type !== "tree") ||
  category === "water" ||
  category === "mountain_pass" ||
  (category === "leisure" && type === "nature_reserve") ||
  (category === "boundary" && PROTECTED_BOUNDARIES.has(type)) ||
  (category === "waterway" && OUTDOOR_WATERWAYS.has(type));

// 행정구역은 type 이 모두 administrative 라 addresstype(town·county 등)으로 크기를 가린다.
const getSettlementType = ({category, type, addresstype}) => {
  if (category === "place") {
    return type;
  }

  return category === "boundary" && (type === "administrative" || type === "census") ?
    addresstype :
    null;
};

/**
 * 일본어로 `松本` 을 찾으면 `松本市` 는 오지 않고 역만 온다(`白馬`·`日光` 도 같다). 역이 속한
 * 시·읍·면 이름이 역 이름으로 시작하면 그곳을 찾는 것으로 본다. `高尾山` 역처럼 아니면 도시 시설이다.
 */
const isTownStation = ({category, type, name, address}) =>
  category === "railway" &&
  type === "station" &&
  getLocalities(address).some((locality) => locality.startsWith(name));

const getRank = (item) => {
  const {category, type} = item;
  const importance = Number(item.importance) || 0;
  const settlementType = getSettlementType(item);

  if (isNature(item)) {
    return importance >= PROMINENT_NATURE_IMPORTANCE ? RANK_PROMINENT : RANK_DESTINATION;
  }

  if (MAJOR_SETTLEMENTS.has(settlementType) &&
    importance >= PROMINENT_SETTLEMENT_IMPORTANCE) {
    return RANK_PROMINENT;
  }

  if ((category === "place" && type === "region") ||
    (category === "route" && TRAIL_ROUTES.has(type)) ||
    isTownStation(item)) {
    return RANK_HINT;
  }

  if (SETTLEMENTS.has(settlementType) ||
    (category === "leisure" && type === "park") ||
    (category === "tourism" && OUTDOOR_TOURISM.has(type))) {
    return RANK_DESTINATION;
  }

  if (category === "highway" && TRAIL_WAYS.has(type)) {
    return RANK_TRAIL_WAY;
  }

  // 관광 명소는 자연 지형일 때가 있어 가게·숙소보다 위에 둔다.
  if (category === "tourism" && type === "attraction") {
    return RANK_OTHER;
  }

  return URBAN_CATEGORIES.has(category) ? RANK_URBAN : RANK_OTHER;
};

// --- 지역명 ---

const joinRegion = (name, parts) =>
  [...new Set(parts)].filter((part) => isFilledText(part) && part !== name).join(", ");

// 일본은 province, 아이슬란드는 state_district 로 온다. 도쿄처럼 둘 다 없으면 군·시로 채운다.
const getState = ({state, province, state_district: district}) =>
  state || province || district;

const getRegion = (name, address) =>
  joinRegion(name, [
    getState(address) || address.county || getLocalities(address)[0],
    address.country,
  ]);

// 시·군까지 같으면 구·동네를 앞에 붙인다(고베시의 `高尾山` 여러 곳).
const getFinestRegion = (name, address) =>
  joinRegion(name, [
    [address.city_district, address.suburb, address.quarter, address.neighbourhood]
        .find((part) => part && part !== name),
    getDetailedRegion(name, address),
  ]);

// 마을 자신의 이름은 구분에 도움이 되지 않아 건너뛰고 군으로 채운다.
const getDetailedRegion = (name, address) =>
  joinRegion(name, [
    [...getLocalities(address), address.county].find((part) => part && part !== name),
    getState(address),
    address.country,
  ]);

// --- 후보 ---

const toCoordinate = (value, limit) => {
  const number = typeof value === "string" ? parseFloat(value) : value;

  return Number.isFinite(number) && Math.abs(number) <= limit ? number : null;
};

const toCandidate = (raw) => {
  const name = raw && typeof raw.name === "string" ? raw.name.trim() : "";
  const latitude = raw ? toCoordinate(raw.lat, 90) : null;
  const longitude = raw ? toCoordinate(raw.lon, 180) : null;

  if (name === "" || latitude === null || longitude === null) {
    return null;
  }

  const address = raw.address && typeof raw.address === "object" ? raw.address : {};

  return {
    name,
    latitude,
    longitude,
    address,
    isRoad: raw.category === "highway",
    rank: getRank({...raw, name, address}),
  };
};

const toRadians = (degrees) => degrees * Math.PI / 180;

const getDistanceInMeters = (a, b) => {
  const latitudeDelta = toRadians(b.latitude - a.latitude);
  const longitudeDelta = toRadians(b.longitude - a.longitude);
  const haversine = Math.sin(latitudeDelta / 2) ** 2 +
    Math.cos(toRadians(a.latitude)) * Math.cos(toRadians(b.latitude)) *
    Math.sin(longitudeDelta / 2) ** 2;

  return 2 * EARTH_RADIUS_METERS * Math.asin(Math.min(1, Math.sqrt(haversine)));
};

// 같은 시·군의 동명 도로는 구간이 멀어도 하나로 본다 — 목록에서 구분할 정보가 없다.
const isSamePlace = (a, b) => {
  if (a.name.toLowerCase() !== b.name.toLowerCase()) {
    return false;
  }

  return getDistanceInMeters(a, b) <= SAME_PLACE_METERS ||
    (a.isRoad && b.isRoad &&
      getDetailedRegion(a.name, a.address) === getDetailedRegion(b.name, b.address));
};

/**
 * 이름과 지역명이 겹치는 곳만 지역을 한 단계씩 자세히 적는다. 끝까지 같으면 목록에서 고를 근거가
 * 없으므로 앞선 하나만 남긴다.
 */
const addSubtitles = (candidates) => {
  const getKey = ({name}, subtitle) => `${name.toLowerCase()}|${subtitle}`;
  const refine = (labeled, getLabel) => {
    const counts = new Map();

    labeled.forEach(({candidate, subtitle}) => {
      const key = getKey(candidate, subtitle);

      counts.set(key, (counts.get(key) || 0) + 1);
    });

    return labeled.map(({candidate, subtitle}) => ({
      candidate,
      subtitle: counts.get(getKey(candidate, subtitle)) > 1 ?
        getLabel(candidate.name, candidate.address) :
        subtitle,
    }));
  };
  const labeled = [getDetailedRegion, getFinestRegion].reduce(refine, candidates
      .map((candidate) => ({
        candidate,
        subtitle: getRegion(candidate.name, candidate.address),
      })));
  const unique = new Map();

  labeled.forEach(({candidate, subtitle}) => {
    const key = getKey(candidate, subtitle);

    if (!unique.has(key)) {
      const {name, latitude, longitude} = candidate;

      unique.set(key, {name, latitude, longitude, ...(subtitle ? {subtitle} : {})});
    }
  });

  return [...unique.values()];
};

// Nominatim 응답 → 앱에 주는 여행지 목록.
export const toRankedPlaces = (items, limit = MAX_PLACES) => {
  const candidates = items
      .map(toCandidate)
      .filter((candidate) => candidate !== null)
      // 정렬이 안정적이라 같은 등급 안에서는 제공자의 관련도 순서가 남는다.
      .sort((a, b) => a.rank - b.rank)
      // 앞선(등급이 높은) 쪽을 남긴다.
      .filter((candidate, index, sorted) =>
        !sorted.slice(0, index).some((previous) => isSamePlace(previous, candidate)));
  // 잘라낸 뒤에 지역명을 붙이면 합쳐진 만큼 목록이 비므로 전체에 붙이고 자른다.
  return addSubtitles(candidates).slice(0, limit);
};

// --- 요청 ---

export const buildSearchUrl = ({query, lang}) => {
  const url = new URL(ENDPOINT);

  url.search = new URLSearchParams({
    "q": query,
    "format": "jsonv2",
    "limit": String(REQUEST_LIMIT),
    "addressdetails": "1",
    "accept-language": lang,
  }).toString();

  return url.toString();
};

// Retry-After 는 정수 초이거나 GMT 로 끝나는 HTTP 날짜다. 다른 모양이거나 지난 날짜면 null.
export const parseRetryAfter = (value, nowMs) => {
  if (!isFilledText(value)) {
    return null;
  }

  const text = value.trim();

  if (/^\d+$/.test(text)) {
    return Number(text) * 1000;
  }

  const at = /^[A-Za-z]{3,9}, .+ GMT$/.test(text) ? Date.parse(text) : NaN;

  return at > nowMs ? at - nowMs : null;
};

// 제공자를 한 번 부른다. 다시 부르지 않는다. 실패하면 PlaceProviderError(연결 오류는 fetch 의 것).
export const requestPlaces = async ({query, lang, fetchFn, signal, now = () => Date.now()}) => {
  const response = await fetchFn(buildSearchUrl({query, lang}), {
    headers: {"User-Agent": USER_AGENT, "Accept": "application/json"},
    signal,
  });

  if (!response.ok) {
    const {status} = response;

    throw new PlaceProviderError("http-error", {
      status,
      isBlocked: BLOCKED_STATUSES.has(status),
      retryAfterMs: parseRetryAfter(response.headers.get("retry-after"), now()),
    });
  }

  const payload = await response.json();

  if (!Array.isArray(payload)) {
    throw new PlaceProviderError("malformed-output");
  }

  return toRankedPlaces(payload);
};
