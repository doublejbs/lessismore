import admin from "firebase-admin";
import {onRequest} from "firebase-functions/v2/https";
import {logger} from "firebase-functions";
import {
  escapeHtml,
  insertBeforeHeadEnd,
  readString,
  safeDecode,
} from "./groupInviteHtml.js";
import {
  buildMinimalTemplate,
  getTemplate,
  injectPage,
  truncateDescription,
} from "./campSpotPages.js";
import {
  PUBLIC_TRIP_COLLECTION,
  TRIP_GEAR_PATH_SEGMENT,
  TRIP_PATH_PREFIX,
  getTripGearPath,
  getTripPath,
} from "./tripSitemap.js";
import {withTimeout} from "./asyncLoader.js";
import {
  formatQuantity,
  formatUnitQuantity,
  hasMultiple,
  multiplyWeight,
  readQuantity,
  roundWeight,
} from "./gearQuantity.js";
import {readWeight} from "./tripExchangeSnapshot.js";
import {WEB_BASE_URL} from "./webAddress.js";

// 여행 둘러보기 웹 공개 페이지(앱 레포 specs/TripExchange.md TX-10·TX-11).
// /trips/{bagId}, /trips/gear/{gearId} 를 박지 SEO(campSpotPages)와 같은 방식으로 서버에서 그린다.

const REGION = "asia-northeast3";
const MAX_INSTANCES = 10;

const FIRESTORE_READ_TIMEOUT_MS = 3000;

// 공유 해제 후 길어야 1분 남는다(TX-11). 브라우저·CDN 모두 60초 이하.
export const TRIP_HTML_CACHE_CONTROL = "public, max-age=60, s-maxage=60";
// 404(공유 해제·숨김·없음)는 30초만 — 다시 공유하면 곧 보이게.
export const TRIP_NOT_FOUND_CACHE_CONTROL = "public, max-age=30, s-maxage=30";
// 읽기 실패는 캐시하지 않는다(일시 오류가 CDN 에 남지 않게).
export const TRIP_ERROR_CACHE_CONTROL = "no-store";

const ROBOTS_INDEX = "index, follow";
const ROBOTS_NOINDEX = "noindex, follow";

const SITE_SUFFIX = " | useless";
const GEAR_COLLECTION = "gear";
const GEAR_TRIPS_LIMIT = 50;
// 장비 페이지는 공유 여행이 이 수 이상일 때만 색인한다(TX-11 사이트맵 기준과 같다).
const MIN_INDEXABLE_GEAR_TRIPS = 2;

const ID_PATTERN = /^[A-Za-z0-9_\-.:~]{1,200}$/;

const APP_SCHEME_BASE = "lessismoreapp://trip-exchange";
// 스토어 링크(groupInviteHtml.js 와 같은 형식, 캠페인 trip_exchange).
const APP_STORE_URL =
  "https://apps.apple.com/app/apple-store/id6751174681?pt=129546318&ct=trip_exchange&mt=8";
const PLAY_STORE_URL =
  "https://play.google.com/store/apps/details?id=com.doublejbs.useless" +
  "&referrer=utm_source%3Dlessismore_web%26utm_medium%3Ddeep_link_fallback" +
  "%26utm_campaign%3Dtrip_exchange";

const SITE_INTRO = "useless는 백패킹 장비를 관리하고 여행을 준비하는 앱이에요.";
const STATIC_ROOT_ID = "trip-page-static";

// 앱 레포 model/gear/GearCategoryGroups.ts(DataModel.md DM-4)와 같은 그룹 매핑.
// 웹 src/gear/GearCategoryGroups.ts 는 headlamp·cookware·furniture_etc 가 빠진 옛 사본이라 앱 쪽을 따른다.
export const CATEGORY_GROUPS = [
  {key: "tent", label: "텐트",
    members: ["tent", "tarp", "shelter", "tent_acc"]},
  {key: "sleeping_bag", label: "침낭", members: ["sleeping_bag"]},
  {key: "mat", label: "매트", members: ["mat", "pillow"]},
  {key: "backpack", label: "배낭",
    members: ["backpack", "vest_pack", "backpack_cover", "pouch"]},
  {key: "clothing", label: "의류",
    members: ["clothing", "gloves", "gaiter", "sunglasses"]},
  {key: "furniture", label: "가구",
    members: ["furniture", "chair", "table", "furniture_etc"]},
  {key: "lantern", label: "랜턴", members: ["lantern", "lighting", "headlamp"]},
  {key: "cooking", label: "조리", members: ["cooking", "cookware", "stove",
    "torch", "cup", "bowl", "cutlery", "bottle", "cookware_etc"]},
  {key: "electronic", label: "전자기기", members: ["electronic"]},
  {key: "food", label: "음식", members: ["food"]},
  {key: "etc", label: "기타", members: ["etc", "towel", "hand_warmer",
    "shovel", "hammer", "microspikes", "trekking_pole"]},
];

const ETC_GROUP = CATEGORY_GROUPS[CATEGORY_GROUPS.length - 1];

// 세분 카테고리 라벨(크롤 파이프라인 CATEGORY_LABELS 와 같은 값 + DM-4 신규 키).
const FINE_CATEGORY_LABEL = {
  backpack: "배낭",
  vest_pack: "베스트 배낭",
  backpack_cover: "배낭 커버",
  tent: "텐트",
  tarp: "타프",
  shelter: "쉘터",
  tent_acc: "텐트ACC",
  sleeping_bag: "침낭",
  mat: "매트",
  pillow: "필로우",
  cup: "컵",
  bowl: "그릇",
  cutlery: "수저",
  stove: "버너",
  torch: "토치",
  bottle: "물통",
  cookware: "코펠·쿡웨어",
  cookware_etc: "식기류 기타",
  chair: "체어",
  table: "테이블",
  furniture_etc: "그 외 기타",
  clothing: "일반",
  sunglasses: "선글라스",
  gaiter: "스패츠",
  gloves: "장갑",
  lighting: "조명",
  headlamp: "헤드랜턴",
  food: "식품",
  towel: "수건",
  pouch: "파우치/수납가방",
  hand_warmer: "핫팩",
  shovel: "삽",
  hammer: "망치",
  microspikes: "아이젠",
  trekking_pole: "트레킹폴",
  etc: "기타",
};

// 앱 model/weather/WeatherCode.ts + locales/ko.json `weather.code.*`(WMO 코드)와 같은 한글 상태.
// weekendBriefing.js 에도 같은 표가 있다 — 그 모듈은 예약 함수·Firestore 를 함께 불러와 여기서는 복제한다.
const WEATHER_LABELS = Object.freeze({
  0: "맑음",
  1: "대체로 맑음",
  2: "구름 조금",
  3: "흐림",
  45: "안개",
  48: "서리 안개",
  51: "약한 이슬비",
  53: "이슬비",
  55: "강한 이슬비",
  56: "어는 이슬비",
  57: "강한 어는 이슬비",
  61: "약한 비",
  63: "비",
  65: "강한 비",
  66: "어는 비",
  67: "강한 어는 비",
  71: "약한 눈",
  73: "눈",
  75: "강한 눈",
  77: "싸락눈",
  80: "약한 소나기",
  81: "소나기",
  82: "강한 소나기",
  85: "약한 소낙눈",
  86: "강한 소낙눈",
  95: "뇌우",
  96: "우박 동반 뇌우",
  99: "강한 우박 뇌우",
});
const UNKNOWN_WEATHER_LABEL = "정보 없음";

const TRIP_STYLE = `<style id="trip-page-style">
      #${STATIC_ROOT_ID} { background: #FFFFFF; color: #000000; padding: 24px 24px 48px; box-sizing: border-box; }
      #${STATIC_ROOT_ID} * { box-sizing: border-box; }
      .tp-wrap { max-width: 560px; margin: 0 auto; }
      .tp-title { font-size: 22px; line-height: 28px; letter-spacing: -0.4px; font-weight: 600; margin: 0; }
      .tp-meta { font-size: 14px; line-height: 20px; margin: 8px 0 0; }
      .tp-sub { font-size: 13px; line-height: 18px; color: #767676; margin: 4px 0 0; }
      .tp-total { font-size: 30px; line-height: 34px; font-weight: 700; margin: 20px 0 0; font-variant-numeric: tabular-nums; }
      .tp-section { margin-top: 32px; }
      .tp-section-title { font-size: 18px; line-height: 24px; letter-spacing: -0.2px; font-weight: 600; margin: 0 0 8px; }
      .tp-list { margin: 0; padding: 0; list-style: none; }
      .tp-list li { padding: 14px 0; border-top: 1px solid #EDEDED; }
      .tp-list li:first-child { border-top: none; }
      .tp-name { font-size: 16px; line-height: 22px; font-weight: 500; }
      .tp-row-meta { display: block; font-size: 14px; line-height: 20px; margin-top: 2px; }
      .tp-bars li { display: flex; justify-content: space-between; gap: 12px; font-size: 14px; line-height: 20px; padding: 10px 0; }
      .tp-cta { display: block; margin-top: 24px; padding: 16px 0; border-radius: 999px; background: #000000; color: #FFFFFF !important; text-align: center; font-size: 16px; font-weight: 600; text-decoration: none; }
      .tp-hint { font-size: 13px; color: #767676; text-align: center; margin: 8px 0 0; }
      .tp-store { font-size: 14px; text-align: center; margin: 12px 0 0; }
      #${STATIC_ROOT_ID} a { color: #000000; }
      .tp-footer { margin-top: 40px; padding-top: 16px; border-top: 1px solid #EDEDED; font-size: 13px; color: #767676; }
      .tp-footer a { color: #555555 !important; }
    </style>`;

// 앱 스킴 → 1.5초 뒤 스토어(웹 src/utils/AppSchemeLink.ts 와 같은 흐름). 데스크톱은 바로 스토어.
// 여러 번 눌러도 타이머·visibilitychange 리스너가 쌓이지 않게 이전 것을 지우고 {once: true}로 단다.
export const APP_LINK_SCRIPT = `<script>
      (function () {
        var link = document.querySelector('[data-trip-app-link]');
        if (!link) { return; }
        var timer = null;
        var onVisibilityChange = null;
        var reset = function () {
          if (timer !== null) { clearTimeout(timer); timer = null; }
          if (onVisibilityChange !== null) {
            document.removeEventListener('visibilitychange', onVisibilityChange);
            onVisibilityChange = null;
          }
        };
        link.addEventListener('click', function (event) {
          var ua = navigator.userAgent || '';
          var isAndroid = /Android/i.test(ua);
          var isMobile = isAndroid || /iPhone|iPad|iPod/i.test(ua);
          var store = isAndroid ? link.getAttribute('data-play') : link.getAttribute('data-ios');
          reset();
          if (!isMobile) { event.preventDefault(); window.location.href = store; return; }
          timer = setTimeout(function () { timer = null; reset(); window.location.href = store; }, 1500);
          onVisibilityChange = function () {
            onVisibilityChange = null;
            if (document.hidden && timer !== null) { clearTimeout(timer); timer = null; }
          };
          document.addEventListener('visibilitychange', onVisibilityChange, {once: true});
        });
      })();
    </script>`;

if (admin.apps.length === 0) {
  admin.initializeApp();
}

const readArray = (value) => (Array.isArray(value) ? value : []);

const isFiniteNumber = (value) =>
  typeof value === "number" && Number.isFinite(value);

const readNumber = (value) => (isFiniteNumber(value) ? value : 0);

// Firestore 문서 id 로 쓸 만한 값인지(자동 id 문자 + 몇몇 기호). `/`·`.`·`..`·`__x__` 불가.
export const isValidTripId = (id) => {
  if (typeof id !== "string" || !ID_PATTERN.test(id)) {
    return false;
  }

  if (id === "." || id === "..") {
    return false;
  }

  return !/^__.*__$/.test(id);
};

const decodeId = (segment) => {
  const id = safeDecode(segment);

  return id !== null && isValidTripId(id) ? id : null;
};

// /trips/{bagId} → trip, /trips/gear/{gearId} → gear. 그 밖은 unknown.
export const parseTripPath = (path) => {
  const pathOnly = String(path || "").split(/[?#]/)[0];
  const segments = pathOnly.split("/").filter((segment) => segment.length > 0);

  if (segments[0] !== TRIP_PATH_PREFIX) {
    return {kind: "unknown"};
  }

  if (segments.length === 2) {
    return {kind: "trip", id: decodeId(segments[1])};
  }

  if (segments.length === 3 && segments[1] === TRIP_GEAR_PATH_SEGMENT) {
    return {kind: "gear", id: decodeId(segments[2])};
  }

  return {kind: "unknown"};
};

// --- 표시 값 ---

const groupThousands = (text) => text.replace(/\B(?=(\d{3})+(?!\d))/g, ",");

const formatThousands = (value) => groupThousands(String(Math.round(value)));

export const formatKg = (grams) => `${(readNumber(grams) / 1000).toFixed(1)}kg`;

export const formatGrams = (grams) => `${formatThousands(readNumber(grams))}g`;

// 1kg 미만은 g, 이상은 kg 소수 1자리.
const formatWeightShort = (grams) =>
  readNumber(grams) < 1000 ? formatGrams(grams) : formatKg(grams);

// 당일 / N박 N+1일. 박 수가 없으면 "".
export const formatPeriod = (nights) => {
  if (typeof nights !== "number" || !Number.isFinite(nights) || nights < 0) {
    return "";
  }

  if (nights === 0) {
    return "당일";
  }

  return `${nights}박 ${nights + 1}일`;
};

// `2026-01` → `2026년 1월`.
export const formatMonth = (month) => {
  const match = /^(\d{4})-(\d{2})$/.exec(readString(month));

  if (!match) {
    return "";
  }

  return `${match[1]}년 ${Number(match[2])}월`;
};

const joinParts = (parts, separator = " · ") =>
  parts.map(readString).filter((part) => part.length > 0).join(separator);

export const getWeatherLabel = (code) =>
  (isFiniteNumber(code) && WEATHER_LABELS[code]) || UNKNOWN_WEATHER_LABEL;

// 반올림 정수 기온. -0 은 0 으로.
const formatTemperature = (value) => `${Math.round(value) || 0}°`;

const formatTemperatureRange = (day) => {
  const hasMin = isFiniteNumber(day.tempMin);
  const hasMax = isFiniteNumber(day.tempMax);

  if (hasMin && hasMax) {
    return `${formatTemperature(day.tempMin)}/${formatTemperature(day.tempMax)}`;
  }

  if (hasMin) {
    return `최저 ${formatTemperature(day.tempMin)}`;
  }

  if (hasMax) {
    return `최고 ${formatTemperature(day.tempMax)}`;
  }

  return "";
};

// 일차 날씨 한 줄: `약한 눈 · -10°/-3°`. 값이 없으면 "".
export const formatWeatherDay = (day) => {
  const safeDay = day && typeof day === "object" ? day : {};

  return joinParts([
    isFiniteNumber(safeDay.code) ? getWeatherLabel(safeDay.code) : "",
    formatTemperatureRange(safeDay),
  ]);
};

export const getGearDisplayName = (gear) =>
  readString(gear && gear.nameKorean) || readString(gear && gear.name);

export const getGearBrand = (gear) =>
  readString(gear && gear.companyKorean) || readString(gear && gear.company);

export const getCategoryGroup = (category) =>
  CATEGORY_GROUPS.find((group) => group.members.includes(category)) || ETC_GROUP;

export const getCategoryLabel = (category) => {
  const key = readString(category);

  return FINE_CATEGORY_LABEL[key] || (key ? getCategoryGroup(key).label : "");
};

// 카테고리 그룹별 무게 분해(무거운 순). [{key, label, weight, count}].
export const buildCategoryBreakdown = (gears) => {
  const totals = new Map();

  readArray(gears).forEach((gear) => {
    const group = getCategoryGroup(readString(gear.category));
    const current = totals.get(group.key) ||
      {key: group.key, label: group.label, weight: 0, count: 0};

    totals.set(group.key, {
      ...current,
      weight: current.weight + multiplyWeight(readNumber(gear.weight), gear.quantity),
      count: current.count + 1,
    });
  });

  return [...totals.values()].sort((a, b) =>
    b.weight - a.weight || CATEGORY_GROUPS.findIndex((g) => g.key === a.key) -
      CATEGORY_GROUPS.findIndex((g) => g.key === b.key));
};

// 목록 행 메타: `5.8kg · 1박 2일 · 1월 · 닉네임`(숫자를 맨 앞에).
export const buildTripRowMeta = (trip) => {
  const monthMatch = /^\d{4}-(\d{2})$/.exec(readString(trip.month));

  return joinParts([
    formatKg(trip.totalWeight),
    formatPeriod(trip.nights),
    monthMatch ? `${Number(monthMatch[1])}월` : "",
    trip.ownerName,
  ]);
};

const isVisibleTrip = (trip) => Boolean(trip) && trip.hidden !== true;

// --- 메타 ---

export const buildTripMeta = (bagId, trip) => {
  const name = readString(trip.name) || "이름 없는 여행";
  const gearCount = readNumber(trip.gearCount);
  const summary = joinParts([
    `총 ${formatKg(trip.totalWeight)}`,
    formatPeriod(trip.nights),
    formatMonth(trip.month),
    `장비 ${gearCount}개`,
  ]);
  const owner = readString(trip.ownerName);

  return {
    title: `${name} — ${formatKg(trip.totalWeight)} 백패킹 장비 목록${SITE_SUFFIX}`,
    description: truncateDescription(
        `${summary}. ${owner ? `${owner}님의 ` : ""}백패킹 장비 목록과 카테고리별 무게`,
    ),
    url: `${WEB_BASE_URL}${getTripPath(bagId)}`,
    robots: ROBOTS_INDEX,
  };
};

// 장비 페이지 여행 수 — count() 집계가 있으면 그 값, 없으면(집계 실패) 받은 목록 길이.
// 집계는 hidden 을 거르지 못하므로 받은 목록에서 본 숨김 수를 뺀다(숨김은 드물다 — DM-39).
// 목록 길이보다 작아지지 않게 한다.
export const resolveGearTripTotal = ({totalCount, fetchedCount, visibleCount}) => {
  if (typeof totalCount !== "number" || !Number.isFinite(totalCount)) {
    return visibleCount;
  }

  return Math.max(visibleCount, totalCount - (fetchedCount - visibleCount));
};

export const buildGearMeta = (gearId, gearInfo, tripCount) => {
  const name = gearInfo.name || "장비";

  return {
    title: `${name} — 이 장비를 쓰는 백패킹 배낭 ${tripCount}개${SITE_SUFFIX}`,
    description: truncateDescription(
        `${joinParts([
          joinParts([gearInfo.brand, name], " "),
          gearInfo.weight > 0 ? formatGrams(gearInfo.weight) : "",
        ])} — 이 장비를 담은 공유 여행 ${tripCount}개의 총 무게·기간·장비 목록`,
    ),
    url: `${WEB_BASE_URL}${getTripGearPath(gearId)}`,
    robots: tripCount >= MIN_INDEXABLE_GEAR_TRIPS ? ROBOTS_INDEX : ROBOTS_NOINDEX,
  };
};

// 카탈로그 장비 문서 → 표시 정보. 없으면 여행 스냅샷의 같은 장비로 폴백.
export const resolveGearInfo = (gearId, catalogGear, trips) => {
  if (catalogGear) {
    return {
      name: getGearDisplayName(catalogGear),
      brand: getGearBrand(catalogGear),
      weight: readWeight(catalogGear.weight),
    };
  }

  for (const trip of readArray(trips)) {
    const gear = readArray(trip.data && trip.data.gears)
        .find((entry) => entry && entry.id === gearId);

    if (gear) {
      return {
        name: getGearDisplayName(gear),
        brand: getGearBrand(gear),
        weight: readNumber(gear.weight),
      };
    }
  }

  return {name: "", brand: "", weight: 0};
};

// --- 본문 ---

const renderFooter = () =>
  `<footer class="tp-footer"><p>${escapeHtml(SITE_INTRO)}</p>` +
  `<a href="/">useless 홈</a> · <a href="/camp-spots">지역별 박지</a></footer>`;

// data-trip-state: ok·not-found·error — SPA 라우트(TripPageRouteView)가 서버 본문 종류를 안다.
export const TripPageState = Object.freeze({
  OK: "ok",
  NOT_FOUND: "not-found",
  ERROR: "error",
});

const wrapMain = (inner, state = TripPageState.OK) =>
  `<main id="${STATIC_ROOT_ID}" data-trip-state="${state}">` +
  `<div class="tp-wrap">${inner}${renderFooter()}</div></main>`;

const renderAppLink = (scheme, label) =>
  `<a class="tp-cta" href="${escapeHtml(scheme)}" data-trip-app-link ` +
  `data-ios="${escapeHtml(APP_STORE_URL)}" ` +
  `data-play="${escapeHtml(PLAY_STORE_URL)}">${escapeHtml(label)}</a>` +
  `<p class="tp-hint">useless 앱이 없으면 앱스토어로 이동해요</p>` +
  `<p class="tp-store"><a href="${escapeHtml(APP_STORE_URL)}">App Store</a> · ` +
  `<a href="${escapeHtml(PLAY_STORE_URL)}">Google Play</a></p>`;

// 수량 행의 무게. 곱셈이 맞아 보이게 소수 둘째 자리까지 적는다(끝의 0 은 없다).
const formatExactGrams = (grams) => `${groupThousands(String(roundWeight(grams)))}g`;

// `180g · 60g × 3`. 사본은 모르는 무게를 0 으로 저장하므로 0 이면 `×3` 만 적는다. 1개면 무게만.
const formatGearWeights = (gear) => {
  const quantity = readQuantity(gear.quantity);
  const unitWeight = readNumber(gear.weight);

  if (!hasMultiple(quantity)) {
    return formatGrams(unitWeight);
  }

  if (unitWeight <= 0) {
    return formatQuantity(quantity);
  }

  return joinParts([
    formatExactGrams(multiplyWeight(unitWeight, quantity)),
    formatUnitQuantity(formatExactGrams(unitWeight), quantity),
  ]);
};

const renderGearRow = (gear) => {
  const name = getGearDisplayName(gear) || "이름 없는 장비";
  const meta = joinParts([
    formatGearWeights(gear),
    getGearBrand(gear),
    getCategoryLabel(gear.category),
  ]);
  const gearId = readString(gear.id);
  const nameHtml = gear.isCustom !== true && isValidTripId(gearId) ?
    `<a class="tp-name" href="${getTripGearPath(gearId)}">${escapeHtml(name)}</a>` :
    `<span class="tp-name">${escapeHtml(name)}</span>`;

  return `<li>${nameHtml}<span class="tp-row-meta">${escapeHtml(meta)}</span></li>`;
};

export const renderTripBody = (bagId, trip) => {
  const gears = readArray(trip.gears);
  const name = readString(trip.name) || "이름 없는 여행";
  const metaLine = joinParts([
    formatPeriod(trip.nights),
    formatMonth(trip.month),
    `장비 ${readNumber(trip.gearCount)}개`,
    trip.ownerName,
  ]);
  // 여행지 이름(버전 2)이 있으면 그것을, 없으면 등록 박지 이름(버전 1 범위)을 쓴다(TX-1).
  const spotName = readString(trip.locationName) || readString(trip.campSpotName);
  const spotLine = spotName ?
    `<p class="tp-sub">여행지 ${escapeHtml(spotName)}</p>` :
    "";
  // 끝난 여행의 날씨 — 날짜 없이 일차 순서로(TX-1·TX-5).
  const weatherRows = readArray(trip.weather)
      .map(formatWeatherDay)
      .map((line, index) => (line ?
        `<li><span>${index + 1}일차</span><span>${escapeHtml(line)}</span></li>` :
        ""))
      .join("");
  const breakdown = buildCategoryBreakdown(gears)
      .map((entry) => `<li><span>${escapeHtml(entry.label)} ` +
        `<span class="tp-sub">${entry.count}개</span></span>` +
        `<span>${escapeHtml(formatWeightShort(entry.weight))}</span></li>`)
      .join("");
  const rows = gears.map(renderGearRow).join("");

  return wrapMain(
      `<article>` +
      `<h1 class="tp-title">${escapeHtml(name)}</h1>` +
      `<p class="tp-meta">${escapeHtml(metaLine)}</p>${spotLine}` +
      `<p class="tp-total">${escapeHtml(formatKg(trip.totalWeight))}</p>` +
      renderAppLink(`${APP_SCHEME_BASE}/${encodeURIComponent(bagId)}`,
          "앱에서 이 배낭 복사하기") +
      (weatherRows ?
        `<section class="tp-section"><h2 class="tp-section-title">다녀온 날 날씨</h2>` +
        `<ul class="tp-list tp-bars">${weatherRows}</ul></section>` :
        "") +
      (breakdown ?
        `<section class="tp-section"><h2 class="tp-section-title">카테고리별 무게</h2>` +
        `<ul class="tp-list tp-bars">${breakdown}</ul></section>` :
        "") +
      `<section class="tp-section"><h2 class="tp-section-title">장비 목록</h2>` +
      `<ul class="tp-list">${rows}</ul></section>` +
      `</article>${APP_LINK_SCRIPT}`,
  );
};

// totalCount: 이 장비를 쓰는 공유 여행 전체 수. 목록(trips)은 최근 공유순 최대 GEAR_TRIPS_LIMIT 개.
export const renderGearBody = (gearId, gearInfo, trips, totalCount = trips.length) => {
  const name = gearInfo.name || "장비";
  const sub = joinParts([
    gearInfo.brand,
    gearInfo.weight > 0 ? formatGrams(gearInfo.weight) : "",
  ]);
  const rows = trips
      .map((trip) => `<li><a class="tp-name" href="${getTripPath(trip.id)}">` +
        `${escapeHtml(readString(trip.data.name) || "이름 없는 여행")}</a>` +
        `<span class="tp-row-meta">${escapeHtml(buildTripRowMeta(trip.data))}` +
        `</span></li>`)
      .join("");

  return wrapMain(
      `<h1 class="tp-title">${escapeHtml(name)}</h1>` +
      (sub ? `<p class="tp-meta">${escapeHtml(sub)}</p>` : "") +
      renderAppLink(
          `${APP_SCHEME_BASE}/${TRIP_GEAR_PATH_SEGMENT}/${encodeURIComponent(gearId)}`,
          "앱에서 보기",
      ) +
      `<section class="tp-section"><h2 class="tp-section-title">` +
      `이 장비를 쓰는 여행 ${totalCount}</h2>` +
      (totalCount > trips.length ?
        `<p class="tp-sub">최근 공유된 ${trips.length}개만 보여요. ` +
        `전체는 앱에서 볼 수 있어요</p>` :
        "") +
      `<ul class="tp-list">${rows}</ul></section>${APP_LINK_SCRIPT}`,
  );
};

const NOT_FOUND_BODY = wrapMain(
    `<p class="tp-meta">더 이상 공유되지 않는 여행이에요</p>`,
    TripPageState.NOT_FOUND,
);

// 읽기 실패는 "공유 해제"로 보이면 안 된다(TX-11) — 다시 시도 안내.
const READ_ERROR_BODY = wrapMain(
    `<p class="tp-meta">여행을 불러오지 못했어요. 잠시 후 다시 시도해 주세요</p>` +
    `<p class="tp-sub"><a href="">다시 시도</a></p>`,
    TripPageState.ERROR,
);

const FALLBACK_NOTICE_META = {
  title: "useless",
  description: "",
  url: WEB_BASE_URL,
  robots: ROBOTS_NOINDEX,
};

// --- 응답(순수 함수). {status, html, cacheControl} ---

const injectTripPage = (template, meta, bodyHtml) =>
  insertBeforeHeadEnd(injectPage(template, meta, bodyHtml), TRIP_STYLE);

// 정상 페이지. 템플릿이 없으면(최소 HTML) 1분보다 짧게 둘 이유가 없어 같은 1분 캐시를 쓴다.
export const buildTripPageResponse = (template, meta, bodyHtml) => ({
  status: 200,
  html: injectTripPage(template || buildMinimalTemplate(), meta, bodyHtml),
  cacheControl: TRIP_HTML_CACHE_CONTROL,
});

// 안내 본문(없음·오류)은 템플릿이 있든 없든 서버가 그리고 noindex 로 둔다.
// SPA 라우트는 서버 본문이 있으면 아무것도 그리지 않는다 — 오류가 "공유 해제" 안내로 바뀌지 않는다.
const buildNoticeHtml = (template, bodyHtml) =>
  injectTripPage(template || buildMinimalTemplate(), FALLBACK_NOTICE_META, bodyHtml);

// 404 + noindex + 짧은 캐시.
export const buildTripNotFoundResponse = (template) => ({
  status: 404,
  html: buildNoticeHtml(template, NOT_FOUND_BODY),
  cacheControl: TRIP_NOT_FOUND_CACHE_CONTROL,
});

// 읽기 실패: 503 + noindex + 캐시 안 함(크롤러가 "없는 페이지"로 오해하지 않게 재시도 신호).
export const buildTripReadErrorResponse = (template) => ({
  status: 503,
  html: buildNoticeHtml(template, READ_ERROR_BODY),
  cacheControl: TRIP_ERROR_CACHE_CONTROL,
});

// tripResult = {trip, error}. 없거나 숨김이면 404.
export const buildTripResponse = ({template, id, tripResult}) => {
  if (tripResult.error) {
    return buildTripReadErrorResponse(template);
  }

  if (!id || !isVisibleTrip(tripResult.trip)) {
    return buildTripNotFoundResponse(template);
  }

  return buildTripPageResponse(
      template,
      buildTripMeta(id, tripResult.trip),
      renderTripBody(id, tripResult.trip),
  );
};

// gearResult = {gear, trips: [{id, data}], totalCount, error}. 숨기지 않은 여행이 없으면 404.
// totalCount: gearIds array-contains 의 count() 집계(실패하면 null).
export const buildGearResponse = ({template, id, gearResult}) => {
  if (gearResult.error) {
    return buildTripReadErrorResponse(template);
  }

  const trips = readArray(gearResult.trips)
      .filter((trip) => isVisibleTrip(trip.data));

  if (!id || trips.length === 0) {
    return buildTripNotFoundResponse(template);
  }

  const gearInfo = resolveGearInfo(id, gearResult.gear, trips);
  const total = resolveGearTripTotal({
    totalCount: gearResult.totalCount,
    fetchedCount: readArray(gearResult.trips).length,
    visibleCount: trips.length,
  });

  return buildTripPageResponse(
      template,
      buildGearMeta(id, gearInfo, total),
      renderGearBody(id, gearInfo, trips, total),
  );
};

// --- Firestore ---

const readTrip = async (id) => {
  try {
    const snapshot = await withTimeout(
        admin.firestore().collection(PUBLIC_TRIP_COLLECTION).doc(id).get(),
        FIRESTORE_READ_TIMEOUT_MS,
        "public-trips read",
    );

    return {trip: snapshot.exists ? snapshot.data() : null, error: null};
  } catch (error) {
    logger.warn("tripPages trip read failed", {id, error: error.message});

    return {trip: null, error};
  }
};

const readGearTrips = async (id) => {
  try {
    const db = admin.firestore();
    const tripsQuery = db.collection(PUBLIC_TRIP_COLLECTION)
        .where("gearIds", "array-contains", id);
    // 전체 수는 count() 집계 — 실패해도 페이지는 목록 길이로 그린다.
    const countPromise = tripsQuery.count().get()
        .then((snapshot) => snapshot.data().count)
        .catch((error) => {
          logger.warn("tripPages gear trips count failed", {id, error: error.message});

          return null;
        });
    const [gearSnapshot, tripsSnapshot, totalCount] = await withTimeout(
        Promise.all([
          db.collection(GEAR_COLLECTION).doc(id).get(),
          tripsQuery.orderBy("sharedAt", "desc").limit(GEAR_TRIPS_LIMIT).get(),
          countPromise,
        ]),
        FIRESTORE_READ_TIMEOUT_MS,
        "gear trips read",
    );

    return {
      gear: gearSnapshot.exists ? gearSnapshot.data() : null,
      trips: tripsSnapshot.docs.map((document) =>
        ({id: document.id, data: document.data()})),
      totalCount,
      error: null,
    };
  } catch (error) {
    logger.warn("tripPages gear trips read failed", {id, error: error.message});

    return {gear: null, trips: [], totalCount: null, error};
  }
};

const sendHtml = (res, {status, html, cacheControl}) => {
  res.set("Content-Type", "text/html; charset=utf-8");
  res.set("Cache-Control", cacheControl);
  res.status(status).send(html);
};

// 여행 둘러보기 공개 페이지(여행·장비별). GET·HEAD 외 405.
export const tripPages = onRequest({
  region: REGION,
  maxInstances: MAX_INSTANCES,
}, async (req, res) => {
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.set("Allow", "GET, HEAD");
    res.status(405).send("Method Not Allowed");

    return;
  }

  const route = parseTripPath(req.path);

  if (route.kind === "trip" && route.id) {
    const [template, tripResult] = await Promise.all([
      getTemplate(),
      readTrip(route.id),
    ]);

    sendHtml(res, buildTripResponse({template, id: route.id, tripResult}));

    return;
  }

  if (route.kind === "gear" && route.id) {
    const [template, gearResult] = await Promise.all([
      getTemplate(),
      readGearTrips(route.id),
    ]);

    sendHtml(res, buildGearResponse({template, id: route.id, gearResult}));

    return;
  }

  sendHtml(res, buildTripNotFoundResponse(await getTemplate()));
});
