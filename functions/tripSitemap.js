import admin from "firebase-admin";
import {logger} from "firebase-functions";

// 여행 둘러보기 공개 페이지 경로와 사이트맵 항목(앱 레포 specs/TripExchange.md TX-11).
// campSpotPages(사이트맵)와 tripPages(페이지)가 함께 쓴다 — 서로 import 하지 않게 따로 둔다.

export const TRIP_PATH_PREFIX = "trips";
export const TRIP_GEAR_PATH_SEGMENT = "gear";
export const PUBLIC_TRIP_COLLECTION = "public-trips";

// 장비 페이지를 사이트맵에 넣는 최소 공유 여행 수(TX-11).
export const MIN_GEAR_PAGE_TRIP_COUNT = 2;

// 사이트맵 한 파일의 URL 상한(sitemaps.org 프로토콜). 박지·여행·장비 항목을 합쳐 이 수를 넘기지 않는다.
export const MAX_SITEMAP_URLS = 50000;

const SITEMAP_READ_TIMEOUT_MS = 10000;
// 인스턴스 메모리 캐시 10분(campSpotPages spotsLoader 와 같은 방식). 사이트맵은 길게 캐시해도 된다(TX-11).
const TRIP_SITEMAP_CACHE_TTL_MS = 10 * 60 * 1000;

if (admin.apps.length === 0) {
  admin.initializeApp();
}

export const getTripPath = (bagId) =>
  `/${TRIP_PATH_PREFIX}/${encodeURIComponent(bagId)}`;

export const getTripGearPath = (gearId) =>
  `/${TRIP_PATH_PREFIX}/${TRIP_GEAR_PATH_SEGMENT}/${encodeURIComponent(gearId)}`;

// Timestamp(toDate)·Date·ISO 문자열 → `YYYY-MM-DD`(UTC). 못 읽으면 "".
export const toLastmod = (value) => {
  let date = null;

  if (value instanceof Date) {
    date = value;
  } else if (value && typeof value.toDate === "function") {
    date = value.toDate();
  } else if (typeof value === "string" && value.length > 0) {
    date = new Date(value);
  }

  if (!date || Number.isNaN(date.getTime())) {
    return "";
  }

  return date.toISOString().slice(0, 10);
};

const maxLastmod = (a, b) => (a > b ? a : b);

// trips: [{id, data}] → [{path, lastmod}]. 숨김 여행은 빼고,
// 장비 페이지는 숨기지 않은 공유 여행이 2개 이상인 장비만 넣는다. maxEntries 를 넘지 않는다(여행 먼저).
export const buildTripSitemapEntries = (trips, maxEntries = MAX_SITEMAP_URLS) => {
  const visible = (Array.isArray(trips) ? trips : [])
      .filter((trip) => trip && trip.data && trip.data.hidden !== true);
  const tripEntries = visible
      .map((trip) => ({
        path: getTripPath(trip.id),
        lastmod: toLastmod(trip.data.sharedAt),
      }))
      .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const gearStats = new Map();

  visible.forEach((trip) => {
    const lastmod = toLastmod(trip.data.sharedAt);
    const gearIds = Array.isArray(trip.data.gearIds) ? trip.data.gearIds : [];

    new Set(gearIds).forEach((gearId) => {
      if (typeof gearId !== "string" || gearId.length === 0) {
        return;
      }

      const current = gearStats.get(gearId) || {count: 0, lastmod: ""};

      gearStats.set(gearId, {
        count: current.count + 1,
        lastmod: maxLastmod(current.lastmod, lastmod),
      });
    });
  });

  const gearEntries = [...gearStats.entries()]
      .filter(([, stat]) => stat.count >= MIN_GEAR_PAGE_TRIP_COUNT)
      .map(([gearId, stat]) => ({
        path: getTripGearPath(gearId),
        lastmod: stat.lastmod,
      }))
      .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

  return [...tripEntries, ...gearEntries].slice(0, Math.max(0, maxEntries));
};

// 인스턴스 메모리 TTL 캐시 — 동시 요청은 한 번만 읽는다. 실패는 캐시하지 않는다.
// (campSpotPages.createCachedLoader 와 같은 동작. campSpotPages 가 이 파일을 import 하므로
// 순환 import 를 피하려고 따로 둔다.)
export const createTtlCache = ({load, ttlMs, now = () => Date.now()}) => {
  let cache = {hasValue: false, value: null, fetchedAt: 0};
  let pending = null;

  return () => {
    if (cache.hasValue && now() - cache.fetchedAt < ttlMs) {
      return Promise.resolve(cache.value);
    }

    if (pending) {
      return pending;
    }

    pending = load().then(
        (value) => {
          cache = {hasValue: true, value, fetchedAt: now()};
          pending = null;

          return value;
        },
        (error) => {
          pending = null;

          throw error;
        },
    );

    return pending;
  };
};

const withTimeout = (promise, timeoutMs, label) => {
  let timer;
  const timeout = new Promise((_resolve, reject) => {
    timer = setTimeout(
        () => reject(new Error(`${label} timed out`)),
        timeoutMs,
    );
  });

  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
};

// 최근 공유순 최대 MAX_SITEMAP_URLS 개만 읽는다(상한을 넘는 여행은 어차피 넣을 수 없다).
const fetchTripSitemapEntries = async () => {
  const snapshot = await withTimeout(
      admin.firestore().collection(PUBLIC_TRIP_COLLECTION)
          .orderBy("sharedAt", "desc")
          .limit(MAX_SITEMAP_URLS)
          .select("sharedAt", "gearIds", "hidden")
          .get(),
      SITEMAP_READ_TIMEOUT_MS,
      "public-trips sitemap read",
  );

  return buildTripSitemapEntries(
      snapshot.docs.map((document) => ({id: document.id, data: document.data()})),
  );
};

const getCachedTripSitemapEntries = createTtlCache({
  load: fetchTripSitemapEntries,
  ttlMs: TRIP_SITEMAP_CACHE_TTL_MS,
});

// 사이트맵용 공유 여행 항목. 실패하면 null(사이트맵은 짧게 캐시한다).
export const readTripSitemapEntries = async () => {
  try {
    return await getCachedTripSitemapEntries();
  } catch (error) {
    logger.warn("public-trips sitemap read failed", {error: error.message});

    return null;
  }
};
