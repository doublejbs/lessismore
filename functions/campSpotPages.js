import {Buffer} from "node:buffer";
import {readFileSync} from "node:fs";
import process from "node:process";
import admin from "firebase-admin";
import {onRequest} from "firebase-functions/v2/https";
import {logger} from "firebase-functions";
import {
  escapeHtml,
  escapeRegExp,
  injectMeta,
  insertBeforeHeadEnd,
  readString,
  safeDecode,
  stripHomeOnly,
} from "./groupInviteHtml.js";
import {createCachedLoader, withTimeout} from "./asyncLoader.js";
import {MAX_SITEMAP_URLS, readTripSitemapEntries} from "./tripSitemap.js";
import {
  GEAR_SITEMAP_CACHE_CONTROL,
  getGearSitemapCount,
  readGearCatalog,
} from "./gearCatalog.js";

// 박지 공개 페이지 검색 노출(docs/camp/CampSpotSeoSpec.md).
// /camp-share/{id}, /camp-spots, /camp-spots/{region}, /sitemap.xml(색인),
// /sitemap-pages.xml 을 서버에서 그린다.

const REGION = "asia-northeast3";
const MAX_INSTANCES = 10;

export const WEB_BASE_URL = "https://lessismore-7e070.web.app";
const PROD_TEMPLATE_URL = `${WEB_BASE_URL}/index.html`;
const EMULATOR_TEMPLATE_URL = "http://127.0.0.1:5000/index.html";

const TEMPLATE_CACHE_TTL_MS = 5 * 60 * 1000;
const SPOTS_CACHE_TTL_MS = 10 * 60 * 1000;
const TEMPLATE_FETCH_TIMEOUT_MS = 3000;
const FIRESTORE_READ_TIMEOUT_MS = 3000;
const SPOTS_READ_TIMEOUT_MS = 10000;
// 상세에서 관련 링크용 목록을 기다리는 최대 시간(§3).
const RELATED_SPOTS_TIMEOUT_MS = 3000;

const HTML_CACHE_CONTROL = "public, max-age=300, s-maxage=600";
const SITEMAP_CACHE_CONTROL = "public, max-age=600, s-maxage=3600";
// 색인은 장비 카탈로그 요약을 이만큼만 기다린다(docs/gear/GearPagesSpec.md GP-4).
const CATALOG_WAIT_TIMEOUT_MS = 2000;
// 에러·폴백 응답은 짧게 캐시한다(§1).
const ERROR_CACHE_CONTROL = "public, max-age=60, s-maxage=60";

const COLLECTION = "camp-spot";
const ACTIVE_STATUS = "active";

const ROBOTS_INDEX = "index, follow";
const ROBOTS_NOINDEX = "noindex, follow";

const SITE_SUFFIX = " | USELESS";
const DESCRIPTION_MAX_LENGTH = 150;
const RELATED_SPOTS_LIMIT = 8;

const GA_MEASUREMENT_ID = "G-NC0J0766BX";

// 템플릿 실패 시 CTA 자리의 스토어 링크(groupInviteHtml.js 와 같은 형식, 캠페인 camp_share).
const APP_STORE_URL =
  "https://apps.apple.com/app/apple-store/id6751174681?pt=129546318&ct=camp_share&mt=8";
const PLAY_STORE_URL =
  "https://play.google.com/store/apps/details?id=com.doublejbs.useless" +
  "&referrer=utm_source%3Dlessismore_web%26utm_medium%3Dserver_fallback" +
  "%26utm_campaign%3Dcamp_share";

const PHOTO_CREDIT = "사진: 한국관광공사 고캠핑";
const WILD_NOTICE = "노지 야영은 국립공원·상수원보호구역 등에서 금지될 수 있어요. " +
  "현장 안내와 관할 기관 공지를 꼭 확인하세요.";
const SITE_INTRO = "useless는 백패킹 장비를 관리하고 여행을 준비하는 앱이에요.";

const REGION_LIST_TITLE = "지역별 백패킹 박지";
const REGION_LIST_DESCRIPTION =
  "지역별 백패킹 박지 — 노지·대피소·야영장 위치와 주의사항";

// 웹 랜딩 CampShare.ts 와 같은 표.
const TYPE_LABEL = {
  campground: "야영장",
  shelter: "대피소",
  wild: "노지",
};

const TAG_LABEL = {
  mountain: "산",
  beach: "해변",
  valley: "계곡",
  island: "섬",
  lake: "호수",
  plain: "초원",
  forest: "숲",
};

const REGION_LABEL = {
  "전남광주": "전남·광주",
};

const DETAIL_PATH_PREFIX = "camp-share";
const LIST_PATH_PREFIX = "camp-spots";
const SITEMAP_INDEX_PATH = "sitemap.xml";
const SITEMAP_PAGES_PATH = "sitemap-pages.xml";
// public/ 의 정적 소개·질문 페이지(GearPagesSpec GP-6·GP-7).
const STATIC_PAGE_PATHS = [
  "/en/", "/ja/", "/faq/", "/en/faq/", "/ja/faq/",
  "/lighterpack-alternative/", "/en/lighterpack-alternative/", "/ja/lighterpack-alternative/",
  "/en/gear-weight/", "/ja/gear-weight/",
];

const ROOT_DIV_PATTERN = /<div id="root"><\/div>/i;

// 범위 한정(cs- 접두) 스타일. SPA 카드(CampShareView)와 비슷한 모양.
const STATIC_STYLE = `<style id="camp-spot-style">
      #camp-spot-static { background: #F5F5F5; padding: 20px 16px 40px; box-sizing: border-box; }
      #camp-spot-static * { box-sizing: border-box; }
      .cs-card { max-width: 480px; margin: 0 auto; background: #FFFFFF; border-radius: 16px; overflow: hidden; box-shadow: 0 4px 24px rgba(0,0,0,0.08); }
      .cs-image { width: 100%; aspect-ratio: 16 / 9; object-fit: cover; display: block; background: #F1F1F1; }
      .cs-credit { margin: 6px 20px 0; font-size: 11px; color: #999999; }
      .cs-body { padding: 20px; }
      .cs-title-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
      .cs-title { font-size: 22px; font-weight: 700; color: #000000; margin: 0; }
      .cs-badge { font-size: 12px; font-weight: 500; color: #555555; background: #EBEBEB; border-radius: 999px; padding: 3px 8px; }
      .cs-region { font-size: 14px; color: #767676; margin: 6px 0 0; }
      .cs-tags { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 10px; padding: 0; list-style: none; }
      .cs-tag { font-size: 12px; color: #555555; background: #EBEBEB; border-radius: 999px; padding: 4px 10px; }
      .cs-warning { margin-top: 14px; padding: 12px; border-radius: 8px; background: #FFF4E5; color: #B65A00; font-size: 14px; line-height: 1.5; }
      .cs-warning p { margin: 0; }
      .cs-warning p + p { margin-top: 6px; }
      .cs-description { font-size: 15px; line-height: 1.6; color: #000000; margin-top: 14px; white-space: pre-line; }
      .cs-store-links { margin-top: 24px; font-size: 15px; text-align: center; }
      .cs-section { margin-top: 28px; }
      .cs-section-title { font-size: 16px; font-weight: 700; margin: 0 0 8px; }
      .cs-list { margin: 0; padding: 0; list-style: none; }
      .cs-list li { padding: 8px 0; border-bottom: 1px solid #F1F1F1; font-size: 15px; }
      .cs-list-meta { color: #767676; font-size: 13px; margin-left: 6px; }
      .cs-links { display: flex; flex-wrap: wrap; gap: 12px; margin-top: 12px; font-size: 14px; }
      .cs-card a { color: #000000; }
      .cs-footer { margin-top: 32px; padding-top: 16px; border-top: 1px solid #EBEBEB; font-size: 13px; color: #767676; }
      .cs-footer a { color: #555555; }
    </style>`;

const GA_SNIPPET = `<script async src="https://www.googletagmanager.com/gtag/js?id=${GA_MEASUREMENT_ID}"></script>
    <script>
      window.dataLayer = window.dataLayer || [];
      function gtag() {
        dataLayer.push(arguments);
      }
      gtag('js', new Date());

      gtag('config', '${GA_MEASUREMENT_ID}');
    </script>`;

// 색인 대상 설정(§2). 바꾸려면 파일을 고쳐 다시 배포한다.
const indexingConfig = JSON.parse(
    readFileSync(new URL("./campSpotIndexing.json", import.meta.url), "utf8"),
);

if (admin.apps.length === 0) {
  admin.initializeApp();
}

const readArray = (value) => (Array.isArray(value) ? value : []);

// Firestore 문서 id 제한(최대 1500바이트, `/`·`.`·`..`·`__x__` 불가).
const isValidDocumentId = (id) => {
  if (id.length === 0 || Buffer.byteLength(id, "utf8") > 1500) {
    return false;
  }

  if (id === "." || id === ".." || id.includes("/")) {
    return false;
  }

  return !/^__.*__$/.test(id);
};

const compareKorean = (a, b) => a.localeCompare(b, "ko");

const compareByName = (a, b) =>
  compareKorean(readString(a.data.name), readString(b.data.name));

// 경로를 페이지 종류로 나눈다. 쿼리·끝 슬래시는 무시한다.
export const parseCampSpotPath = (path) => {
  const pathOnly = String(path || "").split(/[?#]/)[0];
  const segments = pathOnly.split("/").filter((segment) => segment.length > 0);

  if (segments.length === 1 && segments[0] === SITEMAP_INDEX_PATH) {
    return {kind: "sitemapIndex"};
  }

  if (segments.length === 1 && segments[0] === SITEMAP_PAGES_PATH) {
    return {kind: "sitemapPages"};
  }

  if (segments.length === 1 && segments[0] === LIST_PATH_PREFIX) {
    return {kind: "regionList"};
  }

  if (segments.length === 2 && segments[0] === LIST_PATH_PREFIX) {
    return {kind: "region", region: safeDecode(segments[1])};
  }

  if (segments.length === 2 && segments[0] === DETAIL_PATH_PREFIX) {
    const id = safeDecode(segments[1]);

    return {
      kind: "detail",
      id: id !== null && isValidDocumentId(id) ? id : null,
    };
  }

  return {kind: "unknown"};
};

const containsKeyword = (spot, keywords) => {
  const texts = [spot.name, spot.description, spot.warnings].map(readString);

  return keywords.some((keyword) => {
    const word = readString(keyword);

    if (word.length === 0) {
      return false;
    }

    return texts.some((text) => text.includes(word));
  });
};

// 색인 대상 판정(§2) — 처음 걸리는 규칙이 결정한다.
export const isIndexable = (id, spot, config) => {
  if (!spot || spot.status !== ACTIVE_STATUS) {
    return false;
  }

  if (readArray(config.excludeIds).includes(id)) {
    return false;
  }

  if (readArray(config.includeIds).includes(id)) {
    return true;
  }

  if (config.enabled !== true) {
    return false;
  }

  if (!readArray(config.sources).includes(spot.source)) {
    return false;
  }

  if (containsKeyword(spot, readArray(config.excludeKeywords))) {
    return false;
  }

  return true;
};

// spots: [{id, data}]
export const getIndexableSpots = (spots, config) =>
  spots.filter((spot) => isIndexable(spot.id, spot.data, config));

export const getRegionLabel = (region) => {
  const value = readString(region);

  return REGION_LABEL[value] || value;
};

const getTypeLabel = (type) => TYPE_LABEL[type] || "";

const getTagLabels = (tags) =>
  readArray(tags)
      .map((tag) => TAG_LABEL[tag])
      .filter((label) => Boolean(label));

export const truncateDescription = (text) => {
  const normalized = String(text || "").replace(/\s+/g, " ").trim();
  // 서로게이트 쌍(이모지 등)이 반으로 잘리지 않게 코드포인트 기준으로 센다.
  const codePoints = Array.from(normalized);

  if (codePoints.length <= DESCRIPTION_MAX_LENGTH) {
    return normalized;
  }

  return `${codePoints.slice(0, DESCRIPTION_MAX_LENGTH).join("")}…`;
};

const getDetailPath = (id) => `/${DETAIL_PATH_PREFIX}/${encodeURIComponent(id)}`;

const getRegionPath = (region) =>
  `/${LIST_PATH_PREFIX}/${encodeURIComponent(region)}`;

const getRegionListPath = () => `/${LIST_PATH_PREFIX}`;

// 지역 비교는 항상 앞뒤 공백을 뺀 값으로 한다.
const getSpotRegion = (spot) => readString(spot.data.region);

const joinWords = (words) =>
  words.map(readString).filter((word) => word.length > 0).join(" ");

const getLocationLabel = (spot) =>
  joinWords([getRegionLabel(spot.region), spot.city]);

// 상세 메타(§3). 값은 이스케이프 전 원문이다.
export const buildDetailMeta = (id, spot, indexable) => {
  const regionLabel = getRegionLabel(spot.region);
  const typeLabel = getTypeLabel(spot.type);
  const head = joinWords([regionLabel, spot.city, typeLabel]);

  return {
    title: `${readString(spot.name)} - ${joinWords([regionLabel, typeLabel])}` +
      SITE_SUFFIX,
    description: truncateDescription(`${head}. ${readString(spot.description)}`),
    url: `${WEB_BASE_URL}${getDetailPath(id)}`,
    robots: indexable ? ROBOTS_INDEX : ROBOTS_NOINDEX,
  };
};

export const buildRegionListMeta = (hasIndexableSpots) => ({
  title: `${REGION_LIST_TITLE}${SITE_SUFFIX}`,
  description: REGION_LIST_DESCRIPTION,
  url: `${WEB_BASE_URL}${getRegionListPath()}`,
  robots: hasIndexableSpots ? ROBOTS_INDEX : ROBOTS_NOINDEX,
});

export const buildRegionMeta = (region, count) => {
  const regionLabel = getRegionLabel(region);

  return {
    title: `${regionLabel} 백패킹 박지 ${count}곳${SITE_SUFFIX}`,
    description: `${regionLabel}의 백패킹 박지 ${count}곳 — ` +
      "노지·대피소·야영장 위치와 주의사항",
    url: `${WEB_BASE_URL}${getRegionPath(region)}`,
    robots: ROBOTS_INDEX,
  };
};

// 같은 지역 색인 대상 최대 8개(자기 제외, 이름순). 자기 지역이 비면 없음.
export const getRelatedSpots = (id, spot, indexableSpots) => {
  const region = readString(spot.region);

  if (region.length === 0) {
    return [];
  }

  return indexableSpots
      .filter((candidate) => candidate.id !== id &&
        getSpotRegion(candidate) === region)
      .sort(compareByName)
      .slice(0, RELATED_SPOTS_LIMIT);
};

// 지역별 색인 대상 수. 지역명 가나다순.
const countByRegion = (indexableSpots) => {
  const counts = new Map();

  indexableSpots.forEach((spot) => {
    const region = getSpotRegion(spot);

    if (region.length === 0) {
      return;
    }

    counts.set(region, (counts.get(region) || 0) + 1);
  });

  return [...counts.entries()]
      .map(([region, count]) => ({region, count}))
      .sort((a, b) => compareKorean(a.region, b.region));
};

const wrapMain = (inner) =>
  `<main id="camp-spot-static"><div class="cs-card"><div class="cs-body">` +
  `${inner}${renderFooter()}</div></div></main>`;

const renderFooter = () =>
  `<footer class="cs-footer"><p>${escapeHtml(SITE_INTRO)}</p>` +
  `<a href="/">useless 홈</a></footer>`;

const renderStoreLinks = () =>
  `<p class="cs-store-links">` +
  `<a href="${escapeHtml(APP_STORE_URL)}">App Store</a> · ` +
  `<a href="${escapeHtml(PLAY_STORE_URL)}">Google Play</a></p>`;

const renderWarnings = (spot) => {
  const warnings = readString(spot.warnings);
  const lines = [warnings, spot.type === "wild" ? WILD_NOTICE : ""]
      .filter((line) => line.length > 0);

  if (lines.length === 0) {
    return "";
  }

  return `<div class="cs-warning">` +
    lines.map((line) => `<p>${escapeHtml(line)}</p>`).join("") +
    `</div>`;
};

const renderRelated = (spot, relatedSpots, hasIndexableSpots) => {
  const regionLabel = getRegionLabel(spot.region);
  const allRegionsLink =
    `<a href="${getRegionListPath()}">지역별 박지</a>`;

  if (relatedSpots.length === 0) {
    if (!hasIndexableSpots) {
      return "";
    }

    return `<nav class="cs-section"><div class="cs-links">` +
      `${allRegionsLink}</div></nav>`;
  }

  const items = relatedSpots
      .map((related) => `<li><a href="${getDetailPath(related.id)}">` +
        `${escapeHtml(readString(related.data.name))}</a></li>`)
      .join("");

  return `<nav class="cs-section">` +
    `<h2 class="cs-section-title">${escapeHtml(regionLabel)}의 다른 박지</h2>` +
    `<ul class="cs-list">${items}</ul>` +
    `<div class="cs-links">` +
    `<a href="${getRegionPath(readString(spot.region))}">` +
    `${escapeHtml(regionLabel)} 박지 전체 보기</a>` +
    `${allRegionsLink}</div></nav>`;
};

// 상세 본문(§3). isFallback 이면 CTA 자리에 스토어 링크를 낸다(SPA 없음).
export const renderDetailBody = (id, spot, options) => {
  const {relatedSpots, hasIndexableSpots, isFallback} = options;
  const name = escapeHtml(readString(spot.name));
  const imageUrl = readString(spot.imageUrl);
  const description = readString(spot.description);
  const tags = getTagLabels(spot.tags);

  const image = imageUrl ?
    `<img class="cs-image" src="${escapeHtml(imageUrl)}" alt="${name}" />` +
    `<p class="cs-credit">${escapeHtml(PHOTO_CREDIT)}</p>` :
    "";
  const tagList = tags.length > 0 ?
    `<ul class="cs-tags">` +
    tags.map((tag) => `<li class="cs-tag">#${escapeHtml(tag)}</li>`).join("") +
    `</ul>` :
    "";
  const descriptionBlock = description ?
    `<p class="cs-description">${escapeHtml(description)}</p>` :
    "";
  const typeLabel = getTypeLabel(spot.type);
  const badge = typeLabel ?
    `<span class="cs-badge">${escapeHtml(typeLabel)}</span>` :
    "";
  const cta = isFallback ? renderStoreLinks() : `<div id="camp-spot-cta"></div>`;

  return `<main id="camp-spot-static"><article class="cs-card">${image}` +
    `<div class="cs-body">` +
    `<div class="cs-title-row"><h1 class="cs-title">${name}</h1>` +
    `${badge}</div>` +
    `<p class="cs-region">${escapeHtml(getLocationLabel(spot))}</p>` +
    `${tagList}${renderWarnings(spot)}${descriptionBlock}${cta}` +
    `${renderRelated(spot, relatedSpots, hasIndexableSpots)}` +
    `${renderFooter()}</div></article></main>`;
};

// 지역 목록 본문(§4).
export const renderRegionListBody = (indexableSpots) => {
  const regions = countByRegion(indexableSpots);

  if (regions.length === 0) {
    return wrapMain(`<h1 class="cs-title">${REGION_LIST_TITLE}</h1>` +
      `<p class="cs-description">아직 공개된 박지가 없어요</p>`);
  }

  const items = regions
      .map(({region, count}) => `<li><a href="${getRegionPath(region)}">` +
        `${escapeHtml(getRegionLabel(region))} (${count})</a></li>`)
      .join("");

  return wrapMain(`<h1 class="cs-title">${REGION_LIST_TITLE}</h1>` +
    `<ul class="cs-list cs-section">${items}</ul>`);
};

// 지역별 본문(§4). 박지 이름순 + 다른 지역 링크 + 지역별 박지 링크.
export const renderRegionBody = (rawRegion, indexableSpots) => {
  const region = readString(rawRegion);
  const regionLabel = escapeHtml(getRegionLabel(region));
  const spots = indexableSpots
      .filter((spot) => getSpotRegion(spot) === region)
      .sort(compareByName);
  const items = spots
      .map((spot) => {
        const meta = joinWords([getTypeLabel(spot.data.type), spot.data.city]);

        return `<li><a href="${getDetailPath(spot.id)}">` +
          `${escapeHtml(readString(spot.data.name))}</a>` +
          `<span class="cs-list-meta">${escapeHtml(meta)}</span></li>`;
      })
      .join("");
  const otherRegions = countByRegion(indexableSpots)
      .filter((entry) => entry.region !== region)
      .map((entry) => `<a href="${getRegionPath(entry.region)}">` +
        `${escapeHtml(getRegionLabel(entry.region))}</a>`)
      .join("");
  const otherSection = otherRegions ?
    `<nav class="cs-section"><h2 class="cs-section-title">다른 지역</h2>` +
    `<div class="cs-links">${otherRegions}</div></nav>` :
    "";

  return wrapMain(
      `<h1 class="cs-title">${regionLabel} 백패킹 박지 ${spots.length}곳</h1>` +
      `<ul class="cs-list cs-section">${items}</ul>${otherSection}` +
      `<div class="cs-links"><a href="${getRegionListPath()}">지역별 박지</a></div>`,
  );
};

const NOT_FOUND_BODY = wrapMain(
    `<p class="cs-description">박지 정보를 찾을 수 없어요.</p>`,
);

const READ_ERROR_BODY = wrapMain(
    `<p class="cs-description">잠시 후 다시 시도해 주세요</p>`,
);

// 템플릿 없이 안내만 내는 페이지의 메타.
const FALLBACK_NOTICE_META = {
  title: "USELESS",
  description: "",
  url: WEB_BASE_URL,
  robots: ROBOTS_NOINDEX,
};

// `<meta name="{key}">` 를 바꾸고, 없으면 </head> 앞에 넣는다.
// groupInviteHtml 의 replaceMetaTag 는 없을 때 property= 로 넣으므로 쓰지 않는다.
const replaceNamedMeta = (html, key, value) => {
  const tagPattern = new RegExp(
      `<meta\\b[^>]*?\\bname\\s*=\\s*(["'])${escapeRegExp(key)}\\1[^>]*>`,
      "gi",
  );
  const tag = `<meta name="${key}" content="${escapeHtml(value)}" />`;

  if (tagPattern.test(html)) {
    return html.replace(tagPattern, () => tag);
  }

  return insertBeforeHeadEnd(html, tag);
};

const replaceCanonical = (html, url) => {
  const linkPattern = /<link\b[^>]*?\brel\s*=\s*(["'])canonical\1[^>]*>/gi;
  const tag = `<link rel="canonical" href="${escapeHtml(url)}" />`;

  if (linkPattern.test(html)) {
    return html.replace(linkPattern, () => tag);
  }

  return insertBeforeHeadEnd(html, tag);
};

const insertBody = (html, bodyHtml) => {
  if (ROOT_DIV_PATTERN.test(html)) {
    return html.replace(ROOT_DIV_PATTERN, (root) => `${bodyHtml}\n    ${root}`);
  }

  const bodyEndPattern = /<\/body\s*>/i;

  if (bodyEndPattern.test(html)) {
    return html.replace(
        bodyEndPattern,
        (bodyEnd) => `${bodyHtml}\n  ${bodyEnd}`,
    );
  }

  return `${html}${bodyHtml}`;
};

// robots 만 바꾼다(404·읽기 실패 — 템플릿 그대로 + noindex).
export const injectNoindex = (html) =>
  replaceNamedMeta(html, "robots", ROBOTS_NOINDEX);

// 템플릿 <head> 태그를 바꾸고 <div id="root"> 앞에 서버 본문을 넣는다.
// og:image·twitter:image 는 템플릿 값(사이트 로고)을 그대로 둔다(§6).
export const injectPage = (html, meta, bodyHtml) => {
  let result = injectMeta(html, meta);

  result = replaceNamedMeta(result, "description", meta.description);
  result = replaceNamedMeta(result, "robots", meta.robots);
  result = replaceCanonical(result, meta.url);
  result = insertBeforeHeadEnd(result, STATIC_STYLE);

  return insertBody(result, bodyHtml);
};

// 템플릿을 못 가져왔을 때의 최소 HTML 뼈대(GA 포함, SPA 없음).
export const buildMinimalTemplate = () => `<!doctype html>
<html lang="ko">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>USELESS</title>
    <meta property="og:type" content="website" />
    <meta property="og:image" content="${WEB_BASE_URL}/logo.JPG" />
    <meta property="og:site_name" content="USELESS" />
    <meta property="twitter:card" content="summary_large_image" />
    <meta property="twitter:image" content="${WEB_BASE_URL}/logo.JPG" />
    ${GA_SNIPPET}
  </head>
  <body>
  </body>
</html>
`;

// --- 응답 만들기(순수 함수). {status, html, cacheControl} ---

// 정상 페이지. 템플릿이 없으면 최소 HTML(폴백이라 짧게 캐시, §1).
export const buildPageResponse = (template, meta, bodyHtml) => ({
  status: 200,
  html: injectPage(template || buildMinimalTemplate(), meta, bodyHtml),
  cacheControl: template ? HTML_CACHE_CONTROL : ERROR_CACHE_CONTROL,
});

// 404: 템플릿 그대로 + noindex. 템플릿이 없으면 최소 HTML + 안내.
export const buildNotFoundResponse = (template) => ({
  status: 404,
  html: template ?
    injectNoindex(template) :
    injectPage(buildMinimalTemplate(), FALLBACK_NOTICE_META, NOT_FOUND_BODY),
  cacheControl: template ? HTML_CACHE_CONTROL : ERROR_CACHE_CONTROL,
});

// Firestore 읽기 실패: 200 + noindex, 짧게 캐시.
export const buildReadErrorResponse = (template) => ({
  status: 200,
  html: template ?
    injectNoindex(template) :
    injectPage(buildMinimalTemplate(), FALLBACK_NOTICE_META, READ_ERROR_BODY),
  cacheControl: ERROR_CACHE_CONTROL,
});

// 상세(§3). spotResult = {spot, error}, indexableSpots 가 null 이면 관련 섹션 생략.
export const buildDetailResponse = (
    {template, id, spotResult, indexableSpots, config},
) => {
  if (spotResult.error) {
    return buildReadErrorResponse(template);
  }

  const spot = spotResult.spot;

  if (!id || !spot || spot.status !== ACTIVE_STATUS) {
    return buildNotFoundResponse(template);
  }

  const isListRead = indexableSpots !== null;
  const body = renderDetailBody(id, spot, {
    relatedSpots: isListRead ? getRelatedSpots(id, spot, indexableSpots) : [],
    hasIndexableSpots: isListRead && indexableSpots.length > 0,
    isFallback: !template,
  });
  const meta = buildDetailMeta(id, spot, isIndexable(id, spot, config));

  return buildPageResponse(template, meta, body);
};

// 지역 목록(§4). indexableSpots 가 null 이면 읽기 실패.
export const buildRegionListResponse = (template, indexableSpots) => {
  if (indexableSpots === null) {
    return buildReadErrorResponse(template);
  }

  return buildPageResponse(
      template,
      buildRegionListMeta(indexableSpots.length > 0),
      renderRegionListBody(indexableSpots),
  );
};

// 지역별(§4). 모르는 지역·빈 지역·색인 0건이면 404.
export const buildRegionResponse = (template, rawRegion, indexableSpots) => {
  if (indexableSpots === null) {
    return buildReadErrorResponse(template);
  }

  const region = readString(rawRegion);
  const count = region.length === 0 ?
    0 :
    indexableSpots.filter((spot) => getSpotRegion(spot) === region).length;

  if (count === 0) {
    return buildNotFoundResponse(template);
  }

  return buildPageResponse(
      template,
      buildRegionMeta(region, count),
      renderRegionBody(region, indexableSpots),
  );
};

export const toSitemapUrl = (path, lastmod) => {
  const lastmodTag = lastmod ? `\n    <lastmod>${lastmod}</lastmod>` : "";

  return `  <url>\n    <loc>${escapeHtml(`${WEB_BASE_URL}${path}`)}</loc>` +
    `${lastmodTag}\n  </url>`;
};

const readLastmod = (updatedAt) => {
  const match = /^(\d{4}-\d{2}-\d{2})/.exec(readString(updatedAt));

  return match ? match[1] : "";
};

export const buildUrlsetXml = (urlTags) =>
  `<?xml version="1.0" encoding="UTF-8"?>\n` +
  `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n` +
  `${urlTags.join("\n")}\n</urlset>\n`;

// 사이트맵(§7, /sitemap-pages.xml). 색인 대상 박지가 없으면 `/` 와 정적 페이지만.
// extraEntries: [{path, lastmod}] — 여행 둘러보기 공개 페이지(앱 TripExchange.md TX-11).
export const buildSitemapXml = (indexableSpots, extraEntries = []) => {
  const urls = ["/", ...STATIC_PAGE_PATHS].map((path) => toSitemapUrl(path, ""));

  if (indexableSpots.length > 0) {
    urls.push(toSitemapUrl(getRegionListPath(), ""));

    countByRegion(indexableSpots).forEach(({region}) => {
      urls.push(toSitemapUrl(getRegionPath(region), ""));
    });

    [...indexableSpots].sort(compareByName).forEach((spot) => {
      urls.push(toSitemapUrl(
          getDetailPath(spot.id),
          readLastmod(spot.data.updatedAt),
      ));
    });
  }

  extraEntries.forEach(({path, lastmod}) => {
    urls.push(toSitemapUrl(path, lastmod));
  });

  // 한 파일 상한 50,000(sitemaps.org). 박지 항목이 앞이라 넘치면 뒤쪽 여행·장비 항목부터 빠진다.
  const capped = urls.slice(0, MAX_SITEMAP_URLS);

  return buildUrlsetXml(capped);
};

// 사이트맵 색인(/sitemap.xml, GearPagesSpec GP-4).
// gearLastmod: 장비 파일들이 나온 카탈로그 요약의 생성 시각.
export const buildSitemapIndexXml = (gearSitemapCount, gearLastmod = "") => {
  const toTag = (path, lastmod) =>
    `  <sitemap>\n    <loc>${escapeHtml(`${WEB_BASE_URL}${path}`)}</loc>` +
    `${lastmod ? `\n    <lastmod>${escapeHtml(lastmod)}</lastmod>` : ""}\n  </sitemap>`;
  const tags = [
    toTag(`/${SITEMAP_PAGES_PATH}`, ""),
    ...Array.from({length: gearSitemapCount}, (_value, index) =>
      toTag(`/sitemap-gear-${index + 1}.xml`, gearLastmod)),
  ];

  return `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n` +
    `${tags.join("\n")}\n</sitemapindex>\n`;
};

// 카탈로그 요약이 없으면(null) 장비 파일을 빼고 짧게 캐시한다.
export const buildSitemapIndexResponse = (catalog) => ({
  status: 200,
  xml: catalog === null ?
    buildSitemapIndexXml(0) :
    buildSitemapIndexXml(getGearSitemapCount(catalog), catalog.generatedAt),
  cacheControl: catalog === null ? ERROR_CACHE_CONTROL : GEAR_SITEMAP_CACHE_CONTROL,
});

// 읽기 실패(null)면 그 몫을 빼고 짧게 캐시한다(§7). tripEntries 는 공유 여행 항목.
export const buildSitemapResponse = (indexableSpots, tripEntries = []) => ({
  status: 200,
  xml: buildSitemapXml(indexableSpots || [], tripEntries || []),
  cacheControl: indexableSpots === null || tripEntries === null ?
    ERROR_CACHE_CONTROL :
    SITEMAP_CACHE_CONTROL,
});

// 설정상 색인 대상이 나올 수 있는지. 아니면 목록을 읽지 않는다(§1).
export const hasPossibleIndexableSpots = (config) =>
  config.enabled === true || readArray(config.includeIds).length > 0;

const getTemplateUrl = () => {
  if (process.env.FUNCTIONS_EMULATOR === "true") {
    return process.env.CAMP_SPOT_TEMPLATE_URL || EMULATOR_TEMPLATE_URL;
  }

  return PROD_TEMPLATE_URL;
};

const fetchTemplate = async () => {
  const response = await fetch(getTemplateUrl(), {
    signal: AbortSignal.timeout(TEMPLATE_FETCH_TIMEOUT_MS),
  });

  if (!response.ok) {
    throw new Error(`template fetch failed: ${response.status}`);
  }

  const text = stripHomeOnly(await response.text());

  if (!/<\/head\s*>/i.test(text)) {
    throw new Error("template has no </head>");
  }

  return text;
};

const fetchActiveSpots = async () => {
  const snapshot = await withTimeout(
      admin.firestore().collection(COLLECTION)
          .where("status", "==", ACTIVE_STATUS)
          .get(),
      SPOTS_READ_TIMEOUT_MS,
      "camp-spot list read",
  );

  return snapshot.docs.map((doc) => ({id: doc.id, data: doc.data()}));
};

// 인스턴스 메모리 캐시: 템플릿 5분, active 목록 10분.
const templateLoader = createCachedLoader({
  load: fetchTemplate,
  ttlMs: TEMPLATE_CACHE_TTL_MS,
});
const spotsLoader = createCachedLoader({
  load: fetchActiveSpots,
  ttlMs: SPOTS_CACHE_TTL_MS,
});

// 실패하면 묵은 템플릿을, 그마저 없으면 null. tripPages 도 같은 캐시를 쓴다.
export const getTemplate = async () => {
  try {
    return await templateLoader.get();
  } catch (error) {
    const stale = templateLoader.getStale();

    logger.warn("campSpotPages template fetch failed", {
      error: error.message,
      hasStaleCache: stale !== null,
    });

    return stale;
  }
};

// 색인 대상 목록. 설정상 0건이면 읽지 않고 [], 실패하면 null.
const readIndexableSpots = async (timeoutMs) => {
  if (!hasPossibleIndexableSpots(indexingConfig)) {
    return [];
  }

  try {
    const spots = await withTimeout(
        spotsLoader.get(),
        timeoutMs,
        "camp-spot list wait",
    );

    return getIndexableSpots(spots, indexingConfig);
  } catch (error) {
    logger.warn("campSpotPages spot list read failed", {error: error.message});

    return null;
  }
};

// 상세 문서 1건(캐시 아님). 없으면 {spot: null}, 실패하면 {error}.
const readSpot = async (id) => {
  try {
    const snapshot = await withTimeout(
        admin.firestore().collection(COLLECTION).doc(id).get(),
        FIRESTORE_READ_TIMEOUT_MS,
        "camp-spot read",
    );

    return {spot: snapshot.exists ? snapshot.data() : null, error: null};
  } catch (error) {
    logger.warn("campSpotPages spot read failed", {id, error: error.message});

    return {spot: null, error};
  }
};

const sendHtml = (res, {status, html, cacheControl}) => {
  res.set("Content-Type", "text/html; charset=utf-8");
  res.set("Cache-Control", cacheControl);
  res.status(status).send(html);
};

const sendXml = (res, {status, xml, cacheControl}) => {
  res.set("Content-Type", "application/xml; charset=utf-8");
  res.set("Cache-Control", cacheControl);
  res.status(status).send(xml);
};

const handleSitemapPages = async (res) => {
  const [indexableSpots, tripEntries] = await Promise.all([
    readIndexableSpots(SPOTS_READ_TIMEOUT_MS),
    readTripSitemapEntries(),
  ]);

  sendXml(res, buildSitemapResponse(indexableSpots, tripEntries));
};

const handleDetail = async (res, id) => {
  const [template, spotResult, indexableSpots] = await Promise.all([
    getTemplate(),
    id ? readSpot(id) : Promise.resolve({spot: null, error: null}),
    id ? readIndexableSpots(RELATED_SPOTS_TIMEOUT_MS) : Promise.resolve(null),
  ]);

  sendHtml(res, buildDetailResponse({
    template,
    id,
    spotResult,
    indexableSpots,
    config: indexingConfig,
  }));
};

const handleRegionList = async (res) => {
  const [template, indexableSpots] = await Promise.all([
    getTemplate(),
    readIndexableSpots(SPOTS_READ_TIMEOUT_MS),
  ]);

  sendHtml(res, buildRegionListResponse(template, indexableSpots));
};

const handleRegion = async (res, region) => {
  const [template, indexableSpots] = await Promise.all([
    getTemplate(),
    readIndexableSpots(SPOTS_READ_TIMEOUT_MS),
  ]);

  sendHtml(res, buildRegionResponse(template, region, indexableSpots));
};

// 박지 공개 페이지(상세·목록·사이트맵). GET·HEAD 외 405.
export const campSpotPages = onRequest({
  region: REGION,
  maxInstances: MAX_INSTANCES,
  // /sitemap.xml 이 장비 카탈로그 요약도 메모리에 올린다(GearPagesSpec GP-8). 기본 256MiB 는 여유가 작다.
  memory: "512MiB",
}, async (req, res) => {
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.set("Allow", "GET, HEAD");
    res.status(405).send("Method Not Allowed");

    return;
  }

  const route = parseCampSpotPath(req.path);

  if (route.kind === "sitemapIndex") {
    sendXml(res, buildSitemapIndexResponse(
        await readGearCatalog(CATALOG_WAIT_TIMEOUT_MS)));

    return;
  }

  if (route.kind === "sitemapPages") {
    await handleSitemapPages(res);

    return;
  }

  if (route.kind === "detail") {
    await handleDetail(res, route.id);

    return;
  }

  if (route.kind === "regionList") {
    await handleRegionList(res);

    return;
  }

  if (route.kind === "region") {
    await handleRegion(res, route.region);

    return;
  }

  sendHtml(res, buildNotFoundResponse(await getTemplate()));
});
