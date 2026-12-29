import {promisify} from "node:util";
import {gunzip} from "node:zlib";
import admin from "firebase-admin";
import {logger} from "firebase-functions";
import {createStaleLoader, withTimeout} from "./asyncLoader.js";
import {
  GEAR_LANGUAGES,
  getGearBrandPath,
  getGearIndexPath,
  getGearPath,
} from "./gearKeys.js";

// 장비 카탈로그 요약 읽기와 장비 사이트맵(docs/gear/GearPagesSpec.md GP-4·GP-8).
// 요약은 예약 함수 gearCatalogSnapshot 이 하루 한 번 만든다 — 요청 중에는 `/gear` 를 스캔하지 않는다.
// campSpotPages(사이트맵 색인)와 gearPages 가 함께 쓰므로 campSpotPages 를 import 하지 않는다.

// `bags/` 접두를 쓰는 이유: 배포된 Storage 규칙은 `community/`·`groups/`·`bags/` 밖의 경로를 누구나
// 읽고 쓸 수 있게 열어 둔다. `bags/` 에서는 `{bagId}/routes/*.gpx` 만 열려 이 파일은 서버만 다룬다.
export const CATALOG_FILE_PATH = "bags/_seo/gear-catalog-v1.json.gz";
export const CATALOG_VERSION = 1;

export const MAX_GEAR_SITEMAP_URLS = 20000;
// 색인과 장비 파일이 함께 쓴다 — 오래 굳으면 서로 다른 날의 요약이 섞인다.
export const GEAR_SITEMAP_CACHE_CONTROL = "public, max-age=600, s-maxage=3600";

const CATALOG_CACHE_TTL_MS = 60 * 60 * 1000;
// 파일이 없거나 읽기에 실패한 뒤 다시 읽기까지.
const CATALOG_DOWNLOAD_TIMEOUT_MS = 15000;
const CATALOG_RETRY_DELAY_MS = 60 * 1000;

if (admin.apps.length === 0) {
  admin.initializeApp();
}

const gunzipAsync = promisify(gunzip);

export const getCatalogFile = () => admin.storage().bucket().file(CATALOG_FILE_PATH);

// 요약에서 생략한 이름을 채우고, 페이지가 찾기 쉽게 키·브랜드별로 묶는다.
// 브랜드별 목록은 대표 제품만, 키 순서 그대로다.
export const indexCatalog = ({generatedAt, brands, products}) => {
  const productsByKey = new Map();
  const productsByBrand = new Map();
  const brandsByKey = new Map(brands.map((brand) => [brand.key, brand]));
  const entries = products.map(({names, ...product}) => {
    const en = names.en || names.ko;

    return {...product, names: {ko: names.ko, en, ja: names.ja || en}};
  });

  entries.forEach((product) => {
    productsByKey.set(product.key, product);

    if (product.canonicalKey || !product.brandKey) {
      return;
    }

    const siblings = productsByBrand.get(product.brandKey) || [];

    siblings.push(product);
    productsByBrand.set(product.brandKey, siblings);
  });

  return {
    generatedAt,
    brands,
    products: entries,
    brandsByKey,
    productsByKey,
    productsByBrand,
  };
};

export const parseCatalog = (text) => {
  const summary = JSON.parse(text);

  if (summary.version !== CATALOG_VERSION || !Array.isArray(summary.products) ||
      !Array.isArray(summary.brands)) {
    throw new Error("unexpected gear catalog summary");
  }

  return indexCatalog(summary);
};

const loadCatalog = async () => {
  // 다운로드가 매달리면 로더가 재시도 경로를 타지 못한다. 자체 제한을 둔다.
  const [compressed] = await withTimeout(
      getCatalogFile().download(), CATALOG_DOWNLOAD_TIMEOUT_MS,
      "gear catalog download");

  return parseCatalog((await gunzipAsync(compressed)).toString("utf8"));
};

// 카탈로그 요약(인스턴스 메모리 1시간). waitMs 안에 못 읽으면 이전 값, 그마저 없으면 null.
export const readGearCatalog = createStaleLoader({
  load: loadCatalog,
  ttlMs: CATALOG_CACHE_TTL_MS,
  retryDelayMs: CATALOG_RETRY_DELAY_MS,
  onError: (error) =>
    logger.warn("gear catalog summary read failed", {error: error.message}),
});

// --- 사이트맵(GP-4) ---

// 색인 대상 경로 전부: 브랜드 목록 → 브랜드 → 제품. 대표가 아닌 중복 제품은 뺀다.
export const listGearSitemapPaths = (catalog) => [
  ...GEAR_LANGUAGES.map(getGearIndexPath),
  ...catalog.brands.flatMap((brand) => brand.languages.map((language) =>
    getGearBrandPath(language, brand.key))),
  ...catalog.products
      .filter((product) => !product.canonicalKey)
      .flatMap((product) => product.languages.map((language) =>
        getGearPath(language, product.key))),
];

export const getGearSitemapCount = (catalog, size = MAX_GEAR_SITEMAP_URLS) =>
  Math.ceil(listGearSitemapPaths(catalog).length / size);

// 1부터 세는 n번째 파일의 경로. 범위를 벗어나면 [].
export const getGearSitemapPaths = (
    catalog, page, size = MAX_GEAR_SITEMAP_URLS,
) => listGearSitemapPaths(catalog).slice((page - 1) * size, page * size);
