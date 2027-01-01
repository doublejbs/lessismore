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
  buildUrlsetXml,
  getTemplate,
  injectPage,
  toSitemapUrl,
  truncateDescription,
} from "./campSpotPages.js";
import {formatPoundOunces} from "./bagSharePageText.js";
import {CATEGORY_GROUPS, getCategoryGroup} from "./tripPages.js";
import {getTripPath} from "./tripSitemap.js";
import {createLruCache, withTimeout} from "./asyncLoader.js";
import {loadProductPreview, readPreviewImageUrl} from "./gearProductPreview.js";
import {
  GEAR_SITEMAP_CACHE_CONTROL,
  getGearSitemapPaths,
  readGearCatalog,
} from "./gearCatalog.js";
import {
  GEAR_BRAND_PATH_SEGMENT,
  GEAR_COLLECTION,
  GEAR_LANGUAGES,
  GEAR_PATH_PREFIX,
  GearLanguage,
  MAX_PRODUCT_VARIANTS,
  getBrandKey,
  getGearBrandPath,
  getGearIndexPath,
  getGearPath,
  getIndexableLanguages,
  getProductKey,
  isUsableVariant,
  isValidGearKey,
} from "./gearKeys.js";
import {
  countDistinct,
  formatNumber,
  formatWeightRange,
  getBrandLabel,
  getColorCandidates,
  getLabeledProductName,
  getPageBrand,
  getPageProductName,
  getProductName,
  getSizeCandidates,
  getWeightRange,
  joinBrandName,
  pickFirst,
} from "./gearProductName.js";
import {
  GEAR_TEXT,
  buildSpecRows,
  getFineCategoryLabel,
  getGroupLabel,
} from "./gearPageText.js";
import {selectOfficialLink} from "./officialGearLinks.js";
import {WEB_BASE_URL} from "./webAddress.js";

// 장비 공개 페이지(docs/gear/GearPagesSpec.md GP-1~GP-5).
// /gear, /gear/{key}, /gear/brand/{company} 와 /en·/ja 짝, /sitemap-gear-{n}.xml 을 서버에서 그린다.

const REGION = "asia-northeast3";
const MAX_INSTANCES = 10;
const TIMEOUT_SECONDS = 30;
const MEMORY = "512MiB";

// 한 요청이 기다리는 합은 10초 안쪽이다(Hosting 은 60초에 끊는다):
// 템플릿 3초·요약·제품 읽기는 동시에 하고, 별점만 변형을 읽은 뒤에 읽는다(5초 + 3초).
const PRODUCT_READ_TIMEOUT_MS = 5000;
const RATINGS_READ_TIMEOUT_MS = 3000;
// 목록·브랜드·사이트맵은 요약이 있어야 그린다. 제품 페이지는 요약 없이도 나온다.
const CATALOG_WAIT_TIMEOUT_MS = 8000;
const PRODUCT_CATALOG_WAIT_TIMEOUT_MS = 3000;

// 쿼리 문자열을 바꿔 CDN 을 비켜 가는 반복 요청이 Firestore 를 다시 읽지 않게 한다(GP-5).
const PRODUCT_CACHE_SIZE = 200;
const PRODUCT_CACHE_TTL_MS = 10 * 60 * 1000;

export const GEAR_HTML_CACHE_CONTROL = "public, max-age=3600, s-maxage=86400";
export const GEAR_NOT_FOUND_CACHE_CONTROL = "public, max-age=600, s-maxage=600";
export const GEAR_ERROR_CACHE_CONTROL = "no-store";
// 템플릿이나 부가 정보(별점·카탈로그 요약)를 못 읽은 페이지는 하루 동안 굳지 않게 짧게 둔다.
export const GEAR_PARTIAL_CACHE_CONTROL = GEAR_NOT_FOUND_CACHE_CONTROL;

const ROBOTS_INDEX = "index, follow";
const ROBOTS_NOINDEX = "noindex, follow";
const SITE_SUFFIX = " | useless";
const STATIC_ROOT_ID = "gear-page-static";

const COMMENT_COLLECTION = "gear-comments";
const PUBLIC_TRIP_COLLECTION = "public-trips";
const RELATED_LIMIT = 12;
const PUBLIC_TRIPS_LIMIT = 6;
const PUBLIC_TRIPS_QUERY_LIMIT = 20;
const MAX_BRAND_PRODUCTS = 500;
// 브랜드 첫 문단에 제품 수를 적을 세부 카테고리와 차례(GP-13). 그룹으로 세면 파우치가 배낭이 된다.
const LEAD_CATEGORIES = ["tent", "sleeping_bag", "backpack", "mat"];
const MAX_ITEM_LIST_PRODUCTS = 50;
// Firestore `in` / `array-contains-any` 조건의 값 개수 상한.
const IN_QUERY_LIMIT = 30;
// 공개 여행은 목록에 쓰는 공개 요약 필드만 읽는다(날짜·좌표 없음).
const PUBLIC_TRIP_FIELDS = ["name", "locationName", "campSpotName",
  "totalWeight", "nights", "month", "hidden", "sharedAt"];

// 제품 링크 미리보기만 읽고 일반 이미지·쿠팡 주소·사용자 정보는 제외한다(GP-1, GP-11).
const PRODUCT_FIELDS = ["name", "nameKorean", "nameJapanese", "company",
  "companyKorean", "category", "weight", "color", "colorKorean", "size",
  "sizeKorean", "groupId", "isCustom", "specs", "productUrl", "productImageUrl",
  "officialLinks"];

// 스토어 링크(docs/landing/StoreCampaignLinks.md 형식, 캠페인 gear_page).
const APP_STORE_URL =
  "https://apps.apple.com/app/apple-store/id6751174681?pt=129546318&ct=gear_page&mt=8";
const PLAY_STORE_URL =
  "https://play.google.com/store/apps/details?id=com.doublejbs.useless" +
  "&referrer=utm_source%3Dlessismore_web%26utm_medium%3Dserver_page" +
  "%26utm_campaign%3Dgear_page";

// 정적 소개 페이지(public/site-pages.css)와 같은 톤: 흰 바탕, 좌우 24, 폭 720, 헤어라인, 링크 높이 44.
const GEAR_STYLE = `<style id="gear-page-style">
      #${STATIC_ROOT_ID} { max-width: 720px; margin: 0 auto; padding: 0 24px; box-sizing: border-box; background: #FFFFFF; color: #000000; overflow-wrap: break-word; }
      #${STATIC_ROOT_ID}:lang(ko) { word-break: keep-all; }
      #${STATIC_ROOT_ID} * { box-sizing: border-box; }
      #${STATIC_ROOT_ID} a { color: #000000; text-decoration: underline; text-underline-offset: 3px; }
      #${STATIC_ROOT_ID} a:focus-visible { outline: 2px solid #000000; outline-offset: 2px; }
      .gp-header { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 0 16px; padding: 8px 0; }
      .gp-wordmark { display: flex; align-items: center; min-height: 44px; margin-left: -8px; }
      .gp-languages { display: flex; gap: 16px; font-size: 14px; }
      .gp-crumbs a, .gp-more a, .gp-footer a, #${STATIC_ROOT_ID} .gp-languages a { display: inline-flex; align-items: center; min-height: 44px; }
      #${STATIC_ROOT_ID} .gp-languages a { color: #767676; text-decoration: none; }
      #${STATIC_ROOT_ID} .gp-languages a[aria-current] { color: #000000; font-weight: 600; }
      .gp-crumbs { font-size: 14px; line-height: 20px; color: #555555; margin: 16px 0 0; }
      .gp-title { font-size: 28px; line-height: 36px; letter-spacing: -0.4px; font-weight: 700; margin: 4px 0 0; }
      main > .gp-title:first-child { margin-top: 40px; }
      .gp-lead { font-size: 16px; line-height: 26px; color: #555555; margin: 8px 0 0; }
      .gp-weight { font-size: 30px; line-height: 34px; font-weight: 700; margin: 16px 0 0; font-variant-numeric: tabular-nums; }
      .gp-weight span { white-space: nowrap; }
      .gp-section { margin-top: 32px; padding-top: 32px; border-top: 1px solid #EDEDED; }
      .gp-section-title { font-size: 20px; line-height: 28px; letter-spacing: -0.2px; font-weight: 700; margin: 0 0 8px; }
      .gp-table { width: 100%; border-collapse: collapse; font-size: 14px; line-height: 20px; }
      .gp-table th, .gp-table td { padding: 12px 12px 12px 0; border-top: 1px solid #EDEDED; text-align: left; vertical-align: top; font-weight: 400; overflow-wrap: anywhere; }
      .gp-table td:last-child { padding-right: 0; font-variant-numeric: tabular-nums; }
      .gp-table thead th, .gp-facts tr:first-child > * { border-top: none; }
      .gp-table thead th, .gp-facts th { color: #555555; }
      .gp-facts th { width: 36%; }
      .gp-table td a { display: inline-flex; align-items: center; min-width: 44px; min-height: 44px; margin: -12px 0; }
      .gp-list { margin: 0; padding: 0; list-style: none; }
      .gp-list li { border-top: 1px solid #EDEDED; }
      .gp-list li:first-child { border-top: none; }
      #${STATIC_ROOT_ID} .gp-row { display: block; padding: 14px 0; text-decoration: none; }
      .gp-name { display: block; font-size: 16px; line-height: 22px; font-weight: 500; }
      #${STATIC_ROOT_ID} .gp-row:hover .gp-name { text-decoration: underline; }
      .gp-row-meta { display: block; font-size: 14px; line-height: 20px; margin-top: 2px; font-variant-numeric: tabular-nums; }
      .gp-more { font-size: 14px; line-height: 20px; margin: 8px 0 0; }
      #${STATIC_ROOT_ID} .gp-product-preview { display: flex; align-items: center; gap: 12px; min-height: 48px; margin-top: 12px; padding: 8px; background: #F2F2F2; border-radius: 12px; text-decoration: none; }
      .gp-product-preview img { width: 72px; height: 72px; flex: 0 0 72px; object-fit: cover; border-radius: 8px; }
      #${STATIC_ROOT_ID} .gp-product-preview:hover span { text-decoration: underline; }
      .gp-stores { display: flex; flex-wrap: wrap; gap: 12px; margin: 24px 0 0; }
      #${STATIC_ROOT_ID} .gp-cta { display: inline-flex; align-items: center; min-height: 48px; padding: 10px 24px; border-radius: 24px; background: #000000; color: #FFFFFF; font-size: 16px; font-weight: 600; text-decoration: none; }
      .gp-footer { margin-top: 48px; padding: 16px 0 32px; border-top: 1px solid #EDEDED; font-size: 14px; line-height: 20px; color: #555555; }
      .gp-footer p { margin: 0; }
      .gp-footer-links { display: flex; flex-wrap: wrap; gap: 0 16px; }
      #${STATIC_ROOT_ID} .gp-footer a { color: #555555; }
    </style>`;

if (admin.apps.length === 0) {
  admin.initializeApp();
}

// --- 경로 ---

const PREFIXED_LANGUAGES = [GearLanguage.ENGLISH, GearLanguage.JAPANESE];

const decodeKey = (segment) => {
  const key = safeDecode(segment);

  return key !== null && isValidGearKey(key) ? key : null;
};

// {kind: index|brand|product|sitemap|unknown, language, key|company|page}.
// 키 형식이 맞지 않으면 key·company 가 null(Firestore 를 읽지 않고 404, GP-5).
export const parseGearPath = (path) => {
  const pathOnly = String(path || "").split(/[?#]/)[0];
  const segments = pathOnly.split("/").filter((segment) => segment.length > 0);
  const sitemapMatch = segments.length === 1 ?
    /^sitemap-gear-([1-9]\d{0,3})\.xml$/.exec(segments[0]) :
    null;

  if (sitemapMatch) {
    return {kind: "sitemap", page: Number(sitemapMatch[1])};
  }

  const hasPrefix = PREFIXED_LANGUAGES.includes(segments[0]);
  const language = hasPrefix ? segments[0] : GearLanguage.KOREAN;
  const rest = hasPrefix ? segments.slice(1) : segments;

  if (rest[0] !== GEAR_PATH_PREFIX) {
    return {kind: "unknown", language};
  }

  if (rest.length === 1) {
    return {kind: "index", language};
  }

  if (rest.length === 2) {
    return {kind: "product", language, key: decodeKey(rest[1])};
  }

  if (rest.length === 3 && rest[1] === GEAR_BRAND_PATH_SEGMENT) {
    return {kind: "brand", language, company: decodeKey(rest[2])};
  }

  return {kind: "unknown", language};
};

// --- 제품 ---

// 이 제품의 변형 문서들 → 페이지에 쓰는 값.
const summarizeProduct = (key, variants, language) => {
  const [first] = variants;
  const category = readString(first.category);
  const name = getProductName(variants, language);

  return {
    key,
    name: getPageProductName(first, name, language),
    brand: getPageBrand(first, language),
    brandLabel: getBrandLabel(first, language),
    titleName: getLabeledProductName(first, name, language),
    category,
    groupKey: getCategoryGroup(category).key,
    range: getWeightRange(variants),
  };
};

// 카탈로그 요약의 제품 → 목록 행에 쓰는 값.
const toListProduct = (entry, brand, language) => ({
  key: entry.key,
  name: getPageProductName({company: entry.brandKey}, entry.names[language], language),
  brand,
  category: entry.category,
  groupKey: getCategoryGroup(entry.category).key,
  range: entry.weight,
  languages: entry.languages,
});

// 무게를 아는 제품 먼저, 그다음 이름순.
const createProductComparator = (language) => {
  const collator = new Intl.Collator(language, {numeric: true});

  return (a, b) => Number(b.range !== null) - Number(a.range !== null) ||
    collator.compare(a.name, b.name) || (a.key < b.key ? -1 : 1);
};

// 같은 브랜드·같은 카테고리 그룹의 다른 대표 제품(최대 12개), 카탈로그 요약에서 고른다.
// 키 순서로 이은 고리에서 이 제품 바로 다음부터 집는다 — 앞쪽 몇 개만 링크가 몰리지 않고
// 어느 제품이든 앞의 제품들에서 링크를 받는다. 무게를 모르는 제품(색인 안 함)은 모자랄 때만 넣는다.
export const getRelatedProducts = (catalog, {key, company, category}) => {
  const groupKey = getCategoryGroup(category).key;
  const self = catalog.productsByKey.get(key);
  const canonicalKey = self && self.canonicalKey;
  const siblings = (catalog.productsByBrand.get(getBrandKey(company)) || [])
      .filter((entry) => entry.key !== key && entry.key !== canonicalKey &&
        getCategoryGroup(entry.category).key === groupKey);
  const ring = [
    ...siblings.filter((entry) => entry.key > key),
    ...siblings.filter((entry) => entry.key < key),
  ];

  return [
    ...ring.filter((entry) => entry.weight),
    ...ring.filter((entry) => !entry.weight),
  ].slice(0, RELATED_LIMIT);
};

// 별점 집계 문서들(gear-comments/{gearId}, DM-7) → {average, count}. 별점이 없으면 null.
export const summarizeRatings = (summaries) => {
  const total = summaries.reduce((sum, summary) => {
    const ratingCount = Number(summary && summary.ratingCount);
    const ratingSum = Number(summary && summary.ratingSum);

    if (!(ratingCount > 0) || !(ratingSum > 0)) {
      return sum;
    }

    return {sum: sum.sum + ratingSum, count: sum.count + ratingCount};
  }, {sum: 0, count: 0});

  if (total.count === 0) {
    return null;
  }

  return {
    average: Math.round((total.sum / total.count) * 10) / 10,
    count: total.count,
  };
};

// 쿠팡 주소(단축 주소 포함).
const COUPANG_HOST_PATTERN = /(^|\.)(coupang\.(com|kr)|coupa\.ng)$/i;

// http(s) 주소만. 쿠팡 주소는 어느 필드에 있든 내보내지 않는다(GP-1).
export const readProductUrl = (value) => {
  try {
    const url = new URL(readString(value));
    const isWeb = url.protocol === "https:" || url.protocol === "http:";

    // `coupang.com.` 처럼 끝에 점을 붙여도 같은 호스트다.
    const hostname = url.hostname.replace(/\.+$/, "");

    return isWeb && !COUPANG_HOST_PATTERN.test(hostname) ? url.href : "";
  } catch (error) {
    return "";
  }
};

// 제품 페이지 카드의 링크 {url, imageUrl, isHome}. 없으면 null(GP-11).
const selectPageLink = (variants, language) => {
  if (language !== GearLanguage.KOREAN) {
    return selectOfficialLink(variants, language);
  }

  const gear = variants.find((variant) => readProductUrl(variant.productUrl));

  return gear ? {
    url: readProductUrl(gear.productUrl),
    imageUrl: gear.productImageUrl,
    isHome: false,
  } : null;
};

// --- 메타·구조화 데이터(GP-3) ---

const toAbsoluteUrl = (path) => `${WEB_BASE_URL}${path}`;

// <script> 안에 넣는 JSON — `</script>`·`<!--` 로 깨지지 않게 꺾쇠를 이스케이프한다.
export const serializeJsonLd = (value) => JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");

const buildWeightValue = (range) => {
  const base = {"@type": "QuantitativeValue", "unitCode": "GRM"};

  return range.min === range.max ?
    {...base, value: range.min} :
    {...base, minValue: range.min, maxValue: range.max};
};

// 구글 제품 스니펫의 Product 는 offers·review·aggregateRating 중 하나가 꼭 있어야 한다.
// 가격이 없으므로 별점 집계가 있을 때만 Product 로 내고, 없으면 제품 소개 문서(ItemPage)로 낸다.
// 무게·브랜드 속성은 Product 계열에만 있어 그때는 설명 문장에만 남는다.
const buildProductJsonLd = ({product, url, description, categoryLabel, rating}) =>
  rating ? {
    "@context": "https://schema.org",
    "@type": "Product",
    "name": product.name,
    url,
    description,
    "category": categoryLabel,
    ...(product.brand ? {brand: {"@type": "Brand", "name": product.brand}} : {}),
    ...(product.range ? {weight: buildWeightValue(product.range)} : {}),
    "aggregateRating": {
      "@type": "AggregateRating",
      "ratingValue": rating.average,
      "ratingCount": rating.count,
      "bestRating": 5,
      "worstRating": 1,
    },
  } : {
    "@context": "https://schema.org",
    "@type": "ItemPage",
    "name": joinBrandName(product.brand, product.name),
    url,
    description,
    "mainEntity": {
      "@type": "Thing",
      "name": joinBrandName(product.brand, product.name),
      description,
    },
  };

const renderJsonLd = (value) =>
  `<script type="application/ld+json">${serializeJsonLd(value)}</script>`;

// 이동 경로. crumbs = [{name, path}].
const buildBreadcrumbJsonLd = (crumbs) => ({
  "@context": "https://schema.org",
  "@type": "BreadcrumbList",
  "itemListElement": crumbs.map(({name, path}, index) => ({
    "@type": "ListItem",
    "position": index + 1,
    name,
    "item": toAbsoluteUrl(path),
  })),
});

// 목록 페이지(GP-13). items = [{name, path}] — 색인 대상만 넘긴다. 없으면 목록을 뺀다.
const buildCollectionJsonLd = ({name, url, description, items}) => ({
  "@context": "https://schema.org",
  "@type": "CollectionPage",
  name,
  url,
  description,
  ...(items.length > 0 ? {
    mainEntity: {
      "@type": "ItemList",
      "itemListElement": items.map((item, index) => ({
        "@type": "ListItem",
        "position": index + 1,
        "name": item.name,
        "url": toAbsoluteUrl(item.path),
      })),
    },
  } : {}),
});

// 색인 대상 언어끼리만 잇는다. x-default 는 한국어. 이 페이지가 색인 대상이 아니면 넣지 않는다.
const renderAlternates = (language, languages, getPath) => {
  if (!languages.includes(language)) {
    return "";
  }

  const links = languages.map((entry) => [entry, getPath(entry)]);

  if (languages.includes(GearLanguage.KOREAN)) {
    links.push(["x-default", getPath(GearLanguage.KOREAN)]);
  }

  return links.map(([hreflang, path]) =>
    `<link rel="alternate" hreflang="${hreflang}" ` +
    `href="${escapeHtml(toAbsoluteUrl(path))}" />`).join("\n    ");
};

// --- 본문 ---

const link = (path, label, className = "") =>
  `<a${className ? ` class="${className}"` : ""} href="${escapeHtml(path)}">` +
  `${escapeHtml(label)}</a>`;

const renderInstall = (language) => {
  const text = GEAR_TEXT[language];

  return `<section class="gp-section">` +
    `<h2 class="gp-section-title">${escapeHtml(text.installTitle)}</h2>` +
    `<p class="gp-lead">${escapeHtml(text.installBody)}</p>` +
    `<p class="gp-stores">${link(APP_STORE_URL, "App Store", "gp-cta")}` +
    `${link(PLAY_STORE_URL, "Google Play", "gp-cta")}</p></section>`;
};

// 정적 소개 페이지와 같은 머리글. 언어는 지금 언어와 색인 대상 언어만 잇는다.
const renderHeader = (language, languages, getPath) => {
  const text = GEAR_TEXT[language];
  const shown = GEAR_LANGUAGES.filter((entry) =>
    entry === language || languages.includes(entry));
  const languageLinks = shown.map((entry) =>
    `<a href="${escapeHtml(getPath(entry))}" hreflang="${entry}" lang="${entry}"` +
    `${entry === language ? ` aria-current="page"` : ""}>` +
    `${escapeHtml(GEAR_TEXT[entry].languageName)}</a>`).join("");

  return `<header class="gp-header">` +
    `<a class="gp-wordmark" href="${escapeHtml(text.homePath)}">` +
    `<img src="/logo.png" alt="useless" width="102" height="20" /></a>` +
    (shown.length > 1 ?
      `<nav class="gp-languages" aria-label="Language">${languageLinks}</nav>` :
      "") +
    `</header>`;
};

const renderFooter = (language) => {
  const text = GEAR_TEXT[language];
  const gearWeightLink = text.gearWeightPath ?
    link(text.gearWeightPath, text.gearWeightLabel) :
    "";

  return `<footer class="gp-footer"><p>${escapeHtml(text.siteIntro)}</p>` +
    `<div class="gp-footer-links">${link(text.homePath, text.homeLabel)}` +
    `${link(getGearIndexPath(language), text.allBrands)}` +
    `${link(text.lighterPackPath, text.lighterPackLabel)}${gearWeightLink}</div></footer>`;
};

// 행 전체가 링크다 — 이름만 링크면 누를 높이가 44px 에 못 미친다.
const renderRow = (path, name, meta) =>
  `<li><a class="gp-row" href="${escapeHtml(path)}">` +
  `<span class="gp-name">${escapeHtml(name)}</span>` +
  `<span class="gp-row-meta">${escapeHtml(meta)}</span></a></li>`;

const wrapMain = (inner, {language, languages = [], getPath = getGearIndexPath}) =>
  `<div id="${STATIC_ROOT_ID}">${renderHeader(language, languages, getPath)}` +
  `<main>${inner}</main>${renderFooter(language)}</div>`;

const renderFactRow = (label, valueHtml) =>
  `<tr><th scope="row">${escapeHtml(label)}</th><td>${valueHtml}</td></tr>`;

const SIZE_ORDER = ["XXS", "XS", "S", "M", "L", "XL", "XXL", "XXXL"];

const compareSizes = (a, b) => {
  const rankA = SIZE_ORDER.indexOf(a.toUpperCase());
  const rankB = SIZE_ORDER.indexOf(b.toUpperCase());

  return rankA >= 0 && rankB >= 0 ?
    rankA - rankB :
    a.localeCompare(b, "en", {numeric: true});
};

const renderVariantTable = (variants, language) => {
  const text = GEAR_TEXT[language];
  const rows = [...new Map(variants.map((gear) => {
    const row = {
      color: pickFirst(getColorCandidates(gear, language)),
      size: pickFirst(getSizeCandidates(gear, language)),
      sortSize: pickFirst([gear.size, gear.sizeKorean]),
      weight: formatWeightRange(getWeightRange([gear]), language) || text.noWeight,
    };

    return [JSON.stringify([row.color, row.size, row.weight]), row];
  })).values()].sort((a, b) =>
    a.color.localeCompare(b.color, language) || compareSizes(a.sortSize, b.sortSize));
  const columns = [
    {label: text.color, key: "color"},
    {label: text.size, key: "size"},
  ].filter(({key}) => rows.some((row) => row[key].length > 0));

  if (columns.length === 0) {
    return "";
  }

  const allColumns = [...columns, {label: text.weight, key: "weight"}];
  const head = allColumns.map(({label}) =>
    `<th scope="col">${escapeHtml(label)}</th>`).join("");
  const body = rows.map((row) => `<tr>${allColumns.map(({key}) =>
    `<td>${escapeHtml(row[key] || "-")}</td>`).join("")}</tr>`).join("");

  return `<section class="gp-section">` +
    `<h2 class="gp-section-title">${escapeHtml(text.variants)}</h2>` +
    `<table class="gp-table"><thead><tr>${head}</tr></thead>` +
    `<tbody>${body}</tbody></table></section>`;
};

const renderProductRow = (product, language, categoryLabel) => {
  const meta = [
    formatWeightRange(product.range, language) || GEAR_TEXT[language].noWeight,
    product.brand,
    categoryLabel,
  ].filter((piece) => piece.length > 0).join(" · ");

  return renderRow(getGearPath(language, product.key), product.name, meta);
};

const renderProductList = (products, language) =>
  `<ul class="gp-list">${products.map((product) => renderProductRow(
      product,
      language,
      getFineCategoryLabel(product.category, product.groupKey, language),
  )).join("")}</ul>`;

// 배낭 합계라 영어의 온스는 공유 배낭 화면처럼 정수로 쓴다(GP-15).
const formatTripWeight = (totalWeight, language) => {
  const grams = formatNumber(Math.round(totalWeight));

  return language === GearLanguage.ENGLISH ?
    `${formatPoundOunces(totalWeight)} (${grams} g)` :
    `${grams}g`;
};

const renderTripsSection = (trips, language) => {
  if (!Array.isArray(trips) || trips.length === 0) {
    return "";
  }

  const text = GEAR_TEXT[language];
  const rows = trips.map((trip) => {
    const data = trip.data || {};
    const title = readString(data.name) || text.tripFallbackName;
    const weight = typeof data.totalWeight === "number" &&
        Number.isFinite(data.totalWeight) && data.totalWeight > 0 ?
      formatTripWeight(data.totalWeight, language) :
      "";
    const nights = typeof data.nights === "number" &&
        Number.isFinite(data.nights) && data.nights >= 0 ?
      text.tripNights(Math.round(data.nights)) :
      "";
    const place = readString(data.locationName) || readString(data.campSpotName);
    const meta = [weight, nights, place].filter((piece) => piece.length > 0).join(" · ");

    return renderRow(getTripPath(trip.id), title, meta);
  }).join("");

  return `<section class="gp-section">` +
    `<h2 class="gp-section-title">${escapeHtml(text.trips)}</h2>` +
    `<ul class="gp-list">${rows}</ul></section>`;
};

const renderProductPreview = (pageLink, imageUrl, label) => {
  if (!pageLink) {
    return "";
  }

  return `<a class="gp-product-preview" href="${escapeHtml(pageLink.url)}" ` +
    `rel="nofollow noopener" target="_blank">` +
    (imageUrl ? `<img src="${escapeHtml(imageUrl)}" alt="" loading="lazy" />` : "") +
    `<span>${escapeHtml(label)}</span></a>`;
};

// 좁은 화면에서 `14.6` 과 `oz` 가 갈리지 않게, 줄은 범위의 `–` 뒤와 괄호 앞에서만 바뀐다(GP-15).
const renderLargeWeight = (weight) => {
  const pieces = escapeHtml(weight).split(/(?<=–) | (?=\()/);

  return pieces.length === 1 ?
    pieces[0] :
    pieces.map((piece) => `<span>${piece}</span>`).join(" ");
};

const renderProductBody = ({product, variants, trips, related, rating, language,
  languages, lead, categoryLabel, company, previewImage}) => {
  const text = GEAR_TEXT[language];
  const getPath = (entry) => getGearPath(entry, product.key);
  const hasBrandPage = isValidGearKey(company);
  const renderBrand = (label) => hasBrandPage ?
    link(getGearBrandPath(language, company), label) :
    escapeHtml(label);
  const weight = formatWeightRange(product.range, language);
  const pageLink = selectPageLink(variants, language);
  const pageLinkLabel = pageLink && pageLink.isHome ?
    text.officialSite(product.brand) : text.productLink;
  const specRows = buildSpecRows(variants.map((gear) => gear.specs), {
    category: product.category,
    groupKey: product.groupKey,
    language,
  });
  const facts = [
    product.brand ? renderFactRow(text.brand, renderBrand(product.brandLabel)) : "",
    renderFactRow(text.category, escapeHtml(categoryLabel)),
    renderFactRow(text.weight, escapeHtml(weight || text.noWeight)),
    rating ?
      renderFactRow(text.rating,
          escapeHtml(text.ratingValue(rating.average, rating.count))) :
      "",
  ].join("");
  const crumbs = [
    link(getGearIndexPath(language), text.allBrands),
    product.brand ? renderBrand(product.brand) : "",
  ].filter((crumb) => crumb.length > 0).join(" › ");

  return wrapMain(
      `<p class="gp-crumbs">${crumbs}</p><article>` +
      `<h1 class="gp-title">${escapeHtml(joinBrandName(product.brand, product.name))}</h1>` +
      `<p class="gp-lead">${escapeHtml(lead)}</p>` +
      (weight ? `<p class="gp-weight">${renderLargeWeight(weight)}</p>` : "") +
      `<section class="gp-section"><table class="gp-table gp-facts"><tbody>` +
      `${facts}</tbody></table>` +
      renderProductPreview(pageLink, previewImage, pageLinkLabel) +
      `</section>` +
      renderVariantTable(variants, language) +
      (specRows.length > 0 ?
        `<section class="gp-section">` +
        `<h2 class="gp-section-title">${escapeHtml(text.specs)}</h2>` +
        `<table class="gp-table gp-facts"><tbody>${specRows.map((row) =>
          renderFactRow(row.label, escapeHtml(row.value))).join("")}` +
        `</tbody></table></section>` :
        "") +
      `</article>${renderInstall(language)}` +
      renderTripsSection(trips, language) +
      (related.length > 0 ?
        `<section class="gp-section"><h2 class="gp-section-title">` +
        `${escapeHtml(text.related(product.brand,
            getGroupLabel(product.groupKey, language)))}</h2>` +
        `${renderProductList(related, language)}</section>` :
        "") +
      (hasBrandPage && product.brand ?
        `<p class="gp-more">${link(getGearBrandPath(language, company),
            text.brandLink(product.brand))}</p>` :
        ""),
      {language, languages, getPath},
  );
};

// --- 응답(순수 함수). {status, html, cacheControl} ---

// 템플릿은 SPA 껍데기다. SPA 는 /gear 라우트를 몰라 `*` → /app-install 로 보내 서버 본문이
// 사라지므로, 앱 번들과 root 를 빼고 정적 페이지로 낸다.
// 홈 전용 구간은 템플릿을 받을 때 이미 지워져 있다(groupInviteHtml.js stripHomeOnly).
export const prepareTemplate = (template, language) => {
  const stripped = template
      .replace(/<script\b[^>]*\btype\s*=\s*(["'])module\1[^>]*>[\s\S]*?<\/script\s*>/gi, "")
      .replace(/<link\b[^>]*\brel\s*=\s*(["'])modulepreload\1[^>]*>/gi, "")
      .replace(/<div id="root"><\/div>/i, "");

  return stripped.replace(/<html\b[^>]*>/i, (tag) =>
    `${tag.replace(/\s+lang\s*=\s*(["'])[^"']*\1/i, "").slice(0, -1)} lang="${language}">`);
};

const renderPage = ({template, language, meta, bodyHtml, headHtml = ""}) => {
  const prepared = prepareTemplate(template || buildMinimalTemplate(), language);
  const page = injectPage(prepared, meta, bodyHtml);

  return insertBeforeHeadEnd(page, headHtml ? `${GEAR_STYLE}\n    ${headHtml}` : GEAR_STYLE);
};

const buildPageResponse = ({isPartial = false, ...page}) => ({
  status: 200,
  html: renderPage(page),
  cacheControl: page.template && !isPartial ?
    GEAR_HTML_CACHE_CONTROL :
    GEAR_PARTIAL_CACHE_CONTROL,
});

const buildNoticeHtml = (template, language, message) => renderPage({
  template,
  language,
  meta: {
    title: "useless",
    description: message,
    url: toAbsoluteUrl(getGearIndexPath(language)),
    robots: ROBOTS_NOINDEX,
  },
  bodyHtml: wrapMain(`<p class="gp-lead">${escapeHtml(message)}</p>`, {language}),
});

export const buildGearNotFoundResponse = (template, language) => ({
  status: 404,
  html: buildNoticeHtml(template, language, GEAR_TEXT[language].notFound),
  cacheControl: GEAR_NOT_FOUND_CACHE_CONTROL,
});

// 읽기 실패: 503 + 캐시 안 함 — 크롤러가 "없는 페이지"로 오해하지 않게.
export const buildGearReadErrorResponse = (template, language) => ({
  status: 503,
  html: buildNoticeHtml(template, language, GEAR_TEXT[language].readError),
  cacheControl: GEAR_ERROR_CACHE_CONTROL,
});

// 무게가 갈리는 이유로 적을 것 — 값이 실제로 둘 이상인 것만.
const listVaryingAttributes = (variants, language) => {
  const text = GEAR_TEXT[language];
  const weighted = variants.filter((gear) => getWeightRange([gear]) !== null);
  const isVarying = (getCandidates) => countDistinct(weighted.map((gear) =>
    pickFirst(getCandidates(gear, language)))) > 1;

  return [
    {label: text.color, getCandidates: getColorCandidates},
    {label: text.size, getCandidates: getSizeCandidates},
  ].filter(({getCandidates}) => isVarying(getCandidates)).map(({label}) => label);
};

const buildLead = ({fullName, range, variants, language}) => {
  const text = GEAR_TEXT[language];

  if (!range) {
    return text.noWeightSentence(fullName);
  }

  const weight = formatWeightRange(range, language);

  if (!weight.includes("–")) {
    return text.weightSentence(fullName, weight);
  }

  return text.rangeSentence(
      fullName, weight, listVaryingAttributes(variants, language));
};

// 이 페이지의 대표 키와 색인 언어(GP-3·GP-9). 색인 판정은 사이트맵과 같은 요약 값을 쓰고,
// 요약에 없는 제품(요약 뒤에 등록)이나 요약을 못 읽었을 때만 변형에서 다시 센다.
// 대표가 아닌 중복 제품은 대표도 색인 대상인 언어에서만 색인을 허용한다(canonical 이 대표를 가리킨다).
const resolveIndexing = (catalog, key, variants) => {
  const entry = catalog && catalog.productsByKey.get(key);

  if (!entry) {
    return {canonicalKey: key, languages: getIndexableLanguages(variants)};
  }

  const representative = catalog.productsByKey.get(entry.canonicalKey);

  return representative ? {
    canonicalKey: representative.key,
    languages: entry.languages.filter((language) =>
      representative.languages.includes(language)),
  } : {canonicalKey: key, languages: entry.languages};
};

// result = {documents: [{id, data}], ratings: [집계]|null, trips: [{id, data}]|null, error}.
// catalog 는 카탈로그 요약(없으면 null).
// ratings·trips·catalog 가 null 이면 읽기 실패 — 그 부분만 빼고 짧게 캐시한다.
export const buildProductResponse = ({template, language, key, result, catalog}) => {
  if (result.error) {
    return buildGearReadErrorResponse(template, language);
  }

  const variants = result.documents.slice(0, MAX_PRODUCT_VARIANTS)
      .map((document) => document.data)
      .filter(isUsableVariant);

  if (!key || variants.length === 0) {
    return buildGearNotFoundResponse(template, language);
  }

  const text = GEAR_TEXT[language];
  const product = summarizeProduct(key, variants, language);
  const fullName = joinBrandName(product.brand, product.name);
  const {canonicalKey, languages} = resolveIndexing(catalog, key, variants);
  const lead = buildLead({fullName, range: product.range, variants, language});
  const categoryLabel =
    getFineCategoryLabel(product.category, product.groupKey, language);
  const rating = summarizeRatings(result.ratings || []);
  const url = toAbsoluteUrl(getGearPath(language, canonicalKey));
  const description = truncateDescription(lead);
  const {company} = variants[0];
  const related = catalog && isValidGearKey(company) ?
    getRelatedProducts(catalog, {key, company, category: product.category})
        .map((entry) => toListProduct(entry, product.brand, language)) :
    [];
  const jsonLd = buildProductJsonLd({product, url, description, categoryLabel, rating});
  // 브랜드 페이지가 없으면 그 단계를 뺀다 — 중간 단계는 주소가 있어야 한다.
  const breadcrumb = buildBreadcrumbJsonLd([
    {name: text.allBrands, path: getGearIndexPath(language)},
    ...(product.brand && isValidGearKey(company) ?
      [{name: product.brand, path: getGearBrandPath(language, company)}] :
      []),
    {name: fullName, path: getGearPath(language, canonicalKey)},
  ]);

  return buildPageResponse({
    template,
    language,
    isPartial: catalog === null || result.ratings === null || result.trips === null,
    meta: {
      title: `${text.productTitle(product.titleName)}${SITE_SUFFIX}`,
      description,
      url,
      robots: languages.includes(language) ? ROBOTS_INDEX : ROBOTS_NOINDEX,
    },
    headHtml: [
      // hreflang 은 canonical 이 자기 자신인 페이지끼리만 잇는다.
      canonicalKey === key ?
        renderAlternates(language, languages, (entry) => getGearPath(entry, key)) :
        "",
      renderJsonLd(jsonLd),
      renderJsonLd(breadcrumb),
    ].filter((tag) => tag.length > 0).join("\n    "),
    bodyHtml: renderProductBody({
      product,
      variants,
      trips: Array.isArray(result.trips) ? result.trips : [],
      related,
      rating,
      language,
      languages,
      lead,
      categoryLabel,
      company,
      previewImage: result.previewImage || "",
    }),
  });
};

// 브랜드 첫 문단의 카테고리별 제품 수 문장(GP-13). 적을 카테고리가 없으면 "".
const buildCategorySentence = (products, language) => {
  const counts = LEAD_CATEGORIES
      .map((key) => ({
        label: getGroupLabel(key, language),
        count: products.filter(({category}) => category === key).length,
      }))
      .filter(({count}) => count > 0)
      .map(({label, count}) => ({label, count: formatNumber(count)}));

  return counts.length > 0 ? GEAR_TEXT[language].categorySentence(counts) : "";
};

// company 는 정규 키. catalog 는 카탈로그 요약(없으면 null → 503).
export const buildBrandResponse = ({template, language, company, catalog}) => {
  if (catalog === null) {
    return buildGearReadErrorResponse(template, language);
  }

  const entry = catalog.brandsByKey.get(company);

  if (!entry) {
    return buildGearNotFoundResponse(template, language);
  }

  const text = GEAR_TEXT[language];
  const {languages} = entry;
  const brand = getPageBrand(entry, language);
  const brandLabel = getBrandLabel(entry, language);
  const products = catalog.productsByBrand.get(company)
      .map((product) => toListProduct(product, brand, language))
      .sort(createProductComparator(language));
  // 카테고리 순서로 모은 뒤에 자른다 — 의류가 많은 브랜드에서 텐트·침낭이 빠지지 않게(GP-13).
  const shown = CATEGORY_GROUPS
      .flatMap(({key}) => products.filter(({groupKey}) => groupKey === key))
      .slice(0, MAX_BRAND_PRODUCTS);
  const getPath = (pathLanguage) => getGearBrandPath(pathLanguage, company);
  const buildFacts = (name) => [
    text.brandSentence(name, formatNumber(products.length)),
    buildCategorySentence(products, language),
  ].filter((sentence) => sentence.length > 0).join(" ");
  const buildDescription = (name) => truncateDescription(buildFacts(name));
  const lead = buildFacts(brandLabel) +
    (shown.length < products.length ? ` ${text.brandLimited(shown.length)}` : "");
  const sections = CATEGORY_GROUPS
      .map((group) => ({
        group,
        items: shown.filter((product) => product.groupKey === group.key),
      }))
      .filter(({items}) => items.length > 0)
      .map(({group, items}) =>
        `<section class="gp-section"><h2 class="gp-section-title">` +
        `${escapeHtml(getGroupLabel(group.key, language))}</h2>` +
        `${renderProductList(items, language)}</section>`)
      .join("");
  const title = text.brandTitle(brandLabel);
  const url = toAbsoluteUrl(getPath(language));
  // 구조화 데이터에는 병기하지 않은 브랜드를 쓴다(GP-1·GP-12).
  const collection = buildCollectionJsonLd({
    name: text.brandTitle(brand),
    url,
    description: buildDescription(brand),
    items: shown.filter((product) => product.languages.includes(language))
        .slice(0, MAX_ITEM_LIST_PRODUCTS)
        .map((product) => ({
          name: joinBrandName(brand, product.name),
          path: getGearPath(language, product.key),
        })),
  });
  const breadcrumb = buildBreadcrumbJsonLd([
    {name: text.allBrands, path: getGearIndexPath(language)},
    {name: brand, path: getPath(language)},
  ]);

  return buildPageResponse({
    template,
    language,
    meta: {
      title: `${title}${SITE_SUFFIX}`,
      description: buildDescription(brandLabel),
      url,
      robots: languages.includes(language) ? ROBOTS_INDEX : ROBOTS_NOINDEX,
    },
    headHtml: [
      renderAlternates(language, languages, getPath),
      renderJsonLd(collection),
      renderJsonLd(breadcrumb),
    ].filter((tag) => tag.length > 0).join("\n    "),
    bodyHtml: wrapMain(
        `<p class="gp-crumbs">${link(getGearIndexPath(language), text.allBrands)}</p>` +
        `<h1 class="gp-title">${escapeHtml(title)}</h1>` +
        `<p class="gp-lead">${escapeHtml(lead)}</p>${sections}${renderInstall(language)}`,
        {language, languages, getPath},
    ),
  });
};

// 브랜드 목록. catalog 가 null 이면 503. 제품 수는 중복을 뺀 대표 제품 기준이다.
// 정렬은 병기하지 않은 이름(label)으로 한다.
export const buildIndexResponse = ({template, language, catalog}) => {
  if (catalog === null) {
    return buildGearReadErrorResponse(template, language);
  }

  const text = GEAR_TEXT[language];
  const collator = new Intl.Collator(language, {numeric: true});
  const brands = catalog.brands
      .map((entry) => ({...entry, label: getPageBrand(entry, language)}))
      .sort((a, b) => collator.compare(a.label, b.label) ||
        b.productCount - a.productCount);
  const lead = text.indexSentence(
      formatNumber(brands.length),
      formatNumber(catalog.brands.reduce(
          (sum, entry) => sum + entry.productCount, 0)),
  );
  const rows = brands.map((entry) =>
    renderRow(
        getGearBrandPath(language, entry.key),
        getBrandLabel(entry, language),
        text.productCount(entry.productCount),
    )).join("");
  const url = toAbsoluteUrl(getGearIndexPath(language));
  const description = truncateDescription(lead);
  const collection = buildCollectionJsonLd({
    name: text.indexTitle,
    url,
    description,
    items: brands.filter((entry) => entry.languages.includes(language))
        .map((entry) => ({name: entry.label, path: getGearBrandPath(language, entry.key)})),
  });

  return buildPageResponse({
    template,
    language,
    meta: {
      title: `${text.indexTitle}${SITE_SUFFIX}`,
      description,
      url,
      robots: ROBOTS_INDEX,
    },
    headHtml: `${renderAlternates(language, GEAR_LANGUAGES, getGearIndexPath)}\n    ` +
      renderJsonLd(collection),
    bodyHtml: wrapMain(
        `<h1 class="gp-title">${escapeHtml(text.indexTitle)}</h1>` +
        `<p class="gp-lead">${escapeHtml(lead)}</p>` +
        `<section class="gp-section"><ul class="gp-list">${rows}</ul></section>` +
        renderInstall(language),
        {language, languages: GEAR_LANGUAGES},
    ),
  });
};

// 장비 사이트맵 파일. {status, body, contentType, cacheControl}
export const buildGearSitemapResponse = (catalog, page) => {
  if (catalog === null) {
    return {
      status: 503,
      body: "Service Unavailable",
      contentType: "text/plain; charset=utf-8",
      cacheControl: GEAR_ERROR_CACHE_CONTROL,
    };
  }

  const paths = getGearSitemapPaths(catalog, page);

  if (paths.length === 0) {
    return {
      status: 404,
      body: "Not Found",
      contentType: "text/plain; charset=utf-8",
      cacheControl: GEAR_NOT_FOUND_CACHE_CONTROL,
    };
  }

  return {
    status: 200,
    body: buildUrlsetXml(paths.map((path) => toSitemapUrl(path, ""))),
    contentType: "application/xml; charset=utf-8",
    cacheControl: GEAR_SITEMAP_CACHE_CONTROL,
  };
};

// --- Firestore ---

const toDocuments = (snapshot) => snapshot.docs.map((document) =>
  ({id: document.id, data: document.data()}));

const getCollection = (name) => admin.firestore().collection(name);

// groupId 로 찾고, 없으면 문서 id 로 찾는다(GP-1).
export const readVariants = async (key, collection = getCollection(GEAR_COLLECTION)) => {
  const snapshot = await collection
      .where("groupId", "==", key)
      .select(...PRODUCT_FIELDS)
      .limit(MAX_PRODUCT_VARIANTS)
      .get();

  if (!snapshot.empty) {
    return toDocuments(snapshot);
  }

  const document = await collection.doc(key).get();

  if (!document.exists) {
    return [];
  }

  const data = document.data();

  // 단건 읽기는 필드를 고를 수 없어 여기서 추린다(이미지·쿠팡 주소·사용자 정보를 들고 있지 않게).
  return [{
    id: document.id,
    data: Object.fromEntries(PRODUCT_FIELDS
        .filter((field) => data[field] !== undefined)
        .map((field) => [field, data[field]])),
  }];
};

// 집계 문서가 있는 변형만 읽힌다 — 없는 문서까지 세는 getAll 보다 읽기가 적다.
const readRatings = async (ids) => {
  const chunks = [];

  for (let index = 0; index < ids.length; index += IN_QUERY_LIMIT) {
    chunks.push(ids.slice(index, index + IN_QUERY_LIMIT));
  }

  const snapshots = await Promise.all(chunks.map((chunk) =>
    getCollection(COMMENT_COLLECTION)
        .where(admin.firestore.FieldPath.documentId(), "in", chunk)
        .select("ratingSum", "ratingCount")
        .get()));

  return snapshots.flatMap((snapshot) =>
    snapshot.docs.map((document) => document.data()));
};

const toSharedAtMs = (value) => {
  if (!value) {
    return 0;
  }

  if (typeof value.toMillis === "function") {
    return value.toMillis();
  }

  if (typeof value.seconds === "number") {
    return value.seconds * 1000;
  }

  const parsed = Date.parse(String(value));

  return Number.isFinite(parsed) ? parsed : 0;
};

// 변형 id 목록 중 하나라도 gearIds 에 있는 공개 여행(중복 제거·숨김 제외·최신 공유순).
export const selectVisibleTrips = (documents) => {
  const unique = new Map();

  documents.forEach((document) => {
    if (!document || !document.id || unique.has(document.id)) {
      return;
    }

    if (document.data && document.data.hidden === true) {
      return;
    }

    unique.set(document.id, document);
  });

  return [...unique.values()]
      .sort((a, b) =>
        toSharedAtMs(b.data && b.data.sharedAt) -
        toSharedAtMs(a.data && a.data.sharedAt))
      .slice(0, PUBLIC_TRIPS_LIMIT);
};

const readTrips = async (ids) => {
  const chunks = [];

  for (let index = 0; index < ids.length; index += IN_QUERY_LIMIT) {
    chunks.push(ids.slice(index, index + IN_QUERY_LIMIT));
  }

  const snapshots = await Promise.all(chunks.map((chunk) =>
    getCollection(PUBLIC_TRIP_COLLECTION)
        .where("gearIds", "array-contains-any", chunk)
        .select(...PUBLIC_TRIP_FIELDS)
        .limit(PUBLIC_TRIPS_QUERY_LIMIT)
        .get()));

  return selectVisibleTrips(snapshots.flatMap(toDocuments));
};

// 제품 읽기(변형 최대 60건 + 별점 집계 + 공개 여행). 같은 제품은 언어·쿼리가 달라도 10분 동안 다시 읽지 않는다.
// 실패는 캐시하지 않는다. 동시 요청은 읽기 하나를 나눠 쓴다.
export const createProductReader = ({
  readProductVariants = readVariants,
  readProductRatings = readRatings,
  readProductTrips = readTrips,
  now = () => Date.now(),
} = {}) => {
  const cache = createLruCache({
    maxSize: PRODUCT_CACHE_SIZE,
    ttlMs: PRODUCT_CACHE_TTL_MS,
    now,
  });

  // 별점은 실패해도 페이지를 막지 않는다.
  const readOptionalRatings = async (key, ids) => {
    try {
      return await withTimeout(
          readProductRatings(ids), RATINGS_READ_TIMEOUT_MS, "ratings read");
    } catch (error) {
      logger.warn("gearPages ratings read failed", {key, error: error.message});

      return null;
    }
  };

  // 공개 여행은 실패해도 페이지를 막지 않는다.
  const readOptionalTrips = async (key, ids) => {
    try {
      return await withTimeout(
          readProductTrips(ids), RATINGS_READ_TIMEOUT_MS, "public trips read");
    } catch (error) {
      logger.warn("gearPages public trips read failed", {key, error: error.message});

      return null;
    }
  };

  const read = async (key) => {
    try {
      const documents = await withTimeout(
          readProductVariants(key), PRODUCT_READ_TIMEOUT_MS, "product read");
      const usable = documents.filter((document) => isUsableVariant(document.data));

      // 없는 제품이거나 제품 페이지로 넘길 변형 id 면 더 읽지 않는다.
      if (usable.length === 0 || getProductKey(usable[0]) !== key) {
        return {documents, ratings: [], trips: [], error: null};
      }

      const ids = usable.map((document) => document.id);
      const [ratings, trips] = await Promise.all([
        readOptionalRatings(key, ids),
        readOptionalTrips(key, ids),
      ]);

      return {documents, ratings, trips, error: null};
    } catch (error) {
      logger.warn("gearPages product read failed", {key, error: error.message});

      return {documents: [], ratings: [], trips: [], error};
    }
  };

  return async (key) => {
    const cached = cache.get(key);

    if (cached) {
      return cached;
    }

    const pending = read(key);

    cache.set(key, pending);

    const result = await pending;

    if ((result.error || result.ratings === null || result.trips === null) &&
        cache.get(key) === pending) {
      cache.remove(key);
    }

    return result;
  };
};

// 변형 문서 id 로 들어온 주소를 제품 페이지로 보낼 경로. 아니면 null.
export const getRedirectPath = (language, key, documents) => {
  const usable = documents.find((document) => isUsableVariant(document.data));
  const productKey = usable ? getProductKey(usable) : key;

  return productKey === key ? null : getGearPath(language, productKey);
};

// --- 요청 처리 ---

const sendHtml = (res, {status, html, cacheControl}) => {
  res.set("Content-Type", "text/html; charset=utf-8");
  res.set("Cache-Control", cacheControl);
  res.status(status).send(html);
};

// 정규화 전 주소(`/gear/brand/NEMO`)를 보낼 경로. 이미 정규 주소면 null.
export const getBrandRedirectPath = (language, company) =>
  getBrandKey(company) === company ? null : getGearBrandPath(language, company);

const redirect = (res, path) => {
  res.set("Cache-Control", GEAR_HTML_CACHE_CONTROL);
  res.redirect(301, path);
};

// 요청 처리기. 읽는 쪽을 주입받아 테스트가 Firestore·Storage 없이 상태와 캐시를 확인한다.
// readCatalog(waitMs) → 카탈로그 요약|null, readProduct(key) → {documents, ratings, error}.
export const createGearHandler = ({
  readTemplate, readCatalog, readProduct, readPreview = loadProductPreview,
}) => {
  const handleProduct = async (res, {language, key}) => {
    const [template, catalog, result] = await Promise.all([
      readTemplate(),
      readCatalog(PRODUCT_CATALOG_WAIT_TIMEOUT_MS),
      readProduct(key),
    ]);
    const redirectPath = getRedirectPath(language, key, result.documents);

    if (redirectPath) {
      redirect(res, redirectPath);

      return;
    }

    const pageLink = result.error ? null : selectPageLink(result.documents
        .map((document) => document.data)
        .filter(isUsableVariant), language);

    if (pageLink && !pageLink.isHome) {
      const previewImage = readPreviewImageUrl(pageLink.imageUrl, pageLink.url) ||
        await readPreview(pageLink.url);

      sendHtml(res, buildProductResponse({
        template, language, key, result: {...result, previewImage}, catalog,
      }));

      return;
    }

    sendHtml(res, buildProductResponse({template, language, key, result, catalog}));
  };

  const handleBrand = async (res, {language, company}) => {
    const redirectPath = getBrandRedirectPath(language, company);

    if (redirectPath) {
      redirect(res, redirectPath);

      return;
    }

    const [template, catalog] = await Promise.all([
      readTemplate(),
      readCatalog(CATALOG_WAIT_TIMEOUT_MS),
    ]);

    sendHtml(res, buildBrandResponse({template, language, company, catalog}));
  };

  const handleIndex = async (res, {language}) => {
    const [template, catalog] = await Promise.all([
      readTemplate(),
      readCatalog(CATALOG_WAIT_TIMEOUT_MS),
    ]);

    sendHtml(res, buildIndexResponse({template, language, catalog}));
  };

  const handleSitemap = async (res, page) => {
    const {status, body, contentType, cacheControl} = buildGearSitemapResponse(
        await readCatalog(CATALOG_WAIT_TIMEOUT_MS), page);

    res.set("Content-Type", contentType);
    res.set("Cache-Control", cacheControl);
    res.status(status).send(body);
  };

  return async (req, res) => {
    if (req.method !== "GET" && req.method !== "HEAD") {
      res.set("Allow", "GET, HEAD");
      res.status(405).send("Method Not Allowed");

      return;
    }

    const route = parseGearPath(req.path);

    if (route.kind === "sitemap") {
      await handleSitemap(res, route.page);

      return;
    }

    if (route.kind === "index") {
      await handleIndex(res, route);

      return;
    }

    if (route.kind === "brand" && route.company) {
      await handleBrand(res, route);

      return;
    }

    if (route.kind === "product" && route.key) {
      await handleProduct(res, route);

      return;
    }

    sendHtml(res, buildGearNotFoundResponse(await readTemplate(), route.language));
  };
};

// 장비 공개 페이지(제품·브랜드·목록)와 장비 사이트맵. GET·HEAD 외 405.
export const gearPages = onRequest({
  region: REGION,
  maxInstances: MAX_INSTANCES,
  timeoutSeconds: TIMEOUT_SECONDS,
  memory: MEMORY,
}, createGearHandler({
  readTemplate: getTemplate,
  readCatalog: readGearCatalog,
  readProduct: createProductReader(),
}));
