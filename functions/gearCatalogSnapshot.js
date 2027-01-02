import {Buffer} from "node:buffer";
import {promisify} from "node:util";
import {gzip} from "node:zlib";
import admin from "firebase-admin";
import {onSchedule} from "firebase-functions/v2/scheduler";
import {logger} from "firebase-functions";
import {createSearchFileWriter} from "./catalogSearchData.js";
import {compareText} from "./compareText.js";
import {readString} from "./groupInviteHtml.js";
import {CATALOG_VERSION, getCatalogFile} from "./gearCatalog.js";
import {
  GEAR_COLLECTION,
  GEAR_LANGUAGES,
  MAX_PRODUCT_VARIANTS,
  getBrandKey,
  getIndexableLanguages,
  getProductKey,
  isUsableVariant,
  isValidGearKey,
} from "./gearKeys.js";
import {getProductName, getWeightRange} from "./gearProductName.js";

// 장비 카탈로그 요약 만들기(docs/gear/GearPagesSpec.md GP-8·GP-9).
// 하루 한 번 `/gear` 를 스캔해 제품 단위 요약을 Storage 에 둔다. 페이지·사이트맵은 이 파일만 읽는다.

const REGION = "asia-northeast3";
const TIME_ZONE = "Asia/Seoul";
const SCHEDULE = "every day 04:30";

// 한 번에 다 읽으면 스냅샷이 메모리를 크게 쓴다. 나눠 읽고 필요한 필드만 남긴다.
const SCAN_PAGE_SIZE = 4000;
// 이미지·쿠팡 주소·사용자 정보는 읽지 않는다(GP-1).
const SCAN_FIELDS = ["name", "nameKorean", "nameJapanese", "company",
  "companyKorean", "category", "weight", "color", "colorKorean", "size",
  "sizeKorean", "groupId", "isCustom"];
// 검색 파일에만 담는 필드(앱 레포 specs/CatalogSearch.md SQ-1). 웹 요약에는 넘기지 않는다.
const SEARCH_ONLY_FIELDS = ["specs", "createDate"];

// 이름이 같은 제품을 하나로 볼 무게 차이(GP-9). 겹치지 않아도 10%까지는 같은 제품으로 본다.
const DUPLICATE_WEIGHT_RATIO = 1.1;

if (admin.apps.length === 0) {
  admin.initializeApp();
}

const gzipAsync = promisify(gzip);

// --- 중복 묶기(GP-9) ---

// 대소문자·™®©·공백·구두점 차이를 없앤 이름. 뜻이 있는 `+` 와 음수 부호는 단어로 남긴다.
export const normalizeProductName = (name) => readString(name)
    .replace(/[™®©]/g, "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/['’`]/g, "")
    .replace(/\+/g, " plus ")
    .replace(/(^|[\s(/])[-−](?=\d)/g, "$1 minus ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

const isWeightClose = (a, b) => {
  const [lighter, heavier] = a.min <= b.min ? [a, b] : [b, a];

  return heavier.min <= lighter.max * DUPLICATE_WEIGHT_RATIO;
};

// 이름이 같은 제품들을 무게가 서로 겹치거나 가까운 것끼리 나눈다. 모든 구성원끼리 가까워야 한다 —
// 이웃끼리만 보면 100·109·118g 처럼 이어져 크게 다른 제품이 한 묶음이 된다.
// 무게를 모르는 제품은 묶음이 하나로 정해질 때만 넣는다(어느 쪽인지 알 수 없으면 따로 둔다).
const splitByWeight = (products) => {
  const weighted = products.filter(({weight}) => weight)
      .sort((a, b) => a.weight.min - b.weight.min || compareText(a.key, b.key));
  const unweighted = products.filter(({weight}) => !weight);
  const clusters = [];

  weighted.forEach((product) => {
    const cluster = clusters.find((members) =>
      members.every(({weight}) => isWeightClose(weight, product.weight)));

    if (cluster) {
      cluster.push(product);
    } else {
      clusters.push([product]);
    }
  });

  if (clusters.length === 0) {
    return [unweighted];
  }

  return clusters.length === 1 ?
    [[...clusters[0], ...unweighted]] :
    [...clusters, ...unweighted.map((product) => [product])];
};

// 대표: 무게 있는 쪽 → 색인 언어가 많은 쪽(일본어 이름이 있는 쪽이 대표가 되게) → 변형 많은 쪽 → 키 사전순.
const compareRepresentative = (a, b) =>
  Number(b.weight !== null) - Number(a.weight !== null) ||
  (b.languages || []).length - (a.languages || []).length ||
  b.variantCount - a.variantCount || compareText(a.key, b.key);

// 제품들 → Map<대표가 아닌 키, 대표 키>.
export const findDuplicates = (products) => {
  const groups = new Map();

  products.forEach((product) => {
    const name = normalizeProductName(product.names.en);

    if (!product.brandKey || name.length === 0) {
      return;
    }

    const groupKey = JSON.stringify([product.brandKey, name]);

    groups.set(groupKey, [...(groups.get(groupKey) || []), product]);
  });

  const canonicalKeys = new Map();

  [...groups.values()].filter((group) => group.length > 1)
      .flatMap(splitByWeight)
      .forEach((cluster) => {
        const [representative, ...others] = [...cluster].sort(compareRepresentative);

        others.forEach(({key}) => canonicalKeys.set(key, representative.key));
      });

  return canonicalKeys;
};

// --- 요약 ---

const summarizeProduct = ([key, variants]) => {
  const [first] = variants;

  return {
    key,
    names: Object.fromEntries(GEAR_LANGUAGES.map((language) =>
      [language, getProductName(variants, language)])),
    company: isValidGearKey(first.company) ? first.company : "",
    companyKorean: readString(first.companyKorean),
    brandKey: isValidGearKey(first.company) ? getBrandKey(first.company) : "",
    category: readString(first.category),
    weight: getWeightRange(variants),
    languages: getIndexableLanguages(variants),
    variantCount: variants.length,
  };
};

// 한 브랜드의 표기 중 가장 많이 쓰인 것(같으면 정규 키, 그다음 글자순)을 화면 표기로 쓴다.
const summarizeBrand = ([key, products]) => {
  const labels = new Map();

  products.forEach(({company}) =>
    labels.set(company, (labels.get(company) || 0) + 1));

  const [[company]] = [...labels.entries()].sort((a, b) =>
    b[1] - a[1] || Number(b[0] === key) - Number(a[0] === key) ||
    compareText(a[0], b[0]));
  const spelled = [
    ...products.filter((product) => product.company === company),
    ...products,
  ].find(({companyKorean}) => companyKorean.length > 0);

  return {
    key,
    company,
    companyKorean: spelled ? spelled.companyKorean : "",
    productCount: products.length,
    languages: GEAR_LANGUAGES.filter((language) =>
      products.some(({languages}) => languages.includes(language))),
  };
};

// 다른 언어와 같은 이름은 생략한다(gearCatalog.js indexCatalog 가 채운다).
const compactNames = ({ko, en, ja}) => ({
  ko,
  ...(en !== ko ? {en} : {}),
  ...(ja !== en ? {ja} : {}),
});

// 문서를 하나씩 받아 제품으로 모은다. 문서 id 순서로 넣어야 페이지(앞 60개)와 판정이 같다.
export const createSnapshotBuilder = () => {
  const groups = new Map();

  const add = ({id, data}) => {
    const key = getProductKey({id, data});
    const group = groups.get(key) || {readCount: 0, variants: []};

    groups.set(key, group);
    group.readCount += 1;

    if (group.readCount <= MAX_PRODUCT_VARIANTS && isUsableVariant(data)) {
      group.variants.push(data);
    }
  };

  // {version, generatedAt, brands, products}. products 는 키 순서.
  // canonicalKey 는 대표가 아닌 중복 제품에만 있다.
  const build = (generatedAt) => {
    const products = [...groups.entries()]
        .filter(([, {variants}]) => variants.length > 0)
        .map(([key, {variants}]) => summarizeProduct([key, variants]))
        .sort((a, b) => compareText(a.key, b.key));
    const canonicalKeys = findDuplicates(products);
    const productsByBrand = new Map();

    products.forEach((product) => {
      if (!product.brandKey || canonicalKeys.has(product.key)) {
        return;
      }

      const siblings = productsByBrand.get(product.brandKey) || [];

      siblings.push(product);
      productsByBrand.set(product.brandKey, siblings);
    });

    return {
      version: CATALOG_VERSION,
      generatedAt,
      brands: [...productsByBrand.entries()].map(summarizeBrand)
          .sort((a, b) => compareText(a.key, b.key)),
      products: products.map((product) => ({
        key: product.key,
        names: compactNames(product.names),
        brandKey: product.brandKey,
        category: product.category,
        weight: product.weight,
        languages: product.languages,
        ...(canonicalKeys.has(product.key) ?
          {canonicalKey: canonicalKeys.get(product.key)} :
          {}),
      })),
    };
  };

  return {add, build};
};

const toSummaryDocument = ({id, data}) => ({
  id,
  data: Object.fromEntries(Object.entries(data)
      .filter(([field]) => !SEARCH_ONLY_FIELDS.includes(field))),
});

// readPage(cursor) → {documents: [{id, data}], nextCursor}. nextCursor 가 null 이면 끝.
// onDocument 는 같은 스캔으로 검색 파일을 만드는 쪽이 받는다.
export const scanCatalog = async (readPage, generatedAt, onDocument = () => {}) => {
  const builder = createSnapshotBuilder();
  let cursor = null;

  do {
    const {documents, nextCursor} = await readPage(cursor);

    documents.forEach((document) => {
      builder.add(toSummaryDocument(document));
      onDocument(document);
    });
    cursor = nextCursor;
  } while (cursor !== null);

  return builder.build(generatedAt);
};

const readCatalogPage = async (cursor) => {
  const query = admin.firestore().collection(GEAR_COLLECTION)
      .orderBy(admin.firestore.FieldPath.documentId())
      .select(...SCAN_FIELDS, ...SEARCH_ONLY_FIELDS)
      .limit(SCAN_PAGE_SIZE);
  const snapshot = await (cursor ? query.startAfter(cursor) : query).get();

  return {
    documents: snapshot.docs.map((document) =>
      ({id: document.id, data: document.data()})),
    nextCursor: snapshot.size === SCAN_PAGE_SIZE ?
      snapshot.docs[snapshot.size - 1].id :
      null,
  };
};

// 제품이 하나도 없으면 던져 이전 요약을 지킨다.
const saveSummary = async (summary, file) => {
  if (summary.products.length === 0) {
    throw new Error("gear catalog scan returned no products");
  }

  const text = JSON.stringify(summary);
  const compressed = await gzipAsync(text);

  // 내려받을 때 저절로 풀리지 않게 contentEncoding 대신 gzip 파일 그대로 둔다.
  await file.save(compressed, {
    resumable: false,
    contentType: "application/gzip",
    metadata: {cacheControl: "private, no-store"},
  });

  return {
    generatedAt: summary.generatedAt,
    productCount: summary.products.length,
    brandCount: summary.brands.length,
    bytes: Buffer.byteLength(text),
    compressedBytes: compressed.length,
  };
};

// 스캔 한 번 → 웹 요약과 검색 파일 저장. 한쪽이 실패해도 다른 쪽은 저장하고, 끝에 던져 다시 돌게 한다.
// searchWriter({add, save})가 없으면 웹 요약만 만든다. add 가 던지면 검색 파일만 포기한다.
export const writeCatalogSnapshot = async ({
  readPage, file, searchWriter = null, now = () => new Date(),
}) => {
  const generatedAt = now().toISOString();
  let addError = null;

  const addToSearch = (document) => {
    if (!searchWriter || addError) {
      return;
    }

    try {
      searchWriter.add(document);
    } catch (error) {
      addError = error;
    }
  };

  const saveSearch = async () => {
    if (addError) {
      throw addError;
    }

    return searchWriter.save(generatedAt);
  };

  const summary = await scanCatalog(readPage, generatedAt, addToSearch);
  const results = await Promise.allSettled([
    saveSummary(summary, file),
    ...(searchWriter ? [saveSearch()] : []),
  ]);
  const errors = results.filter(({status}) => status === "rejected")
      .map(({reason}) => reason);

  if (errors.length > 0) {
    throw new AggregateError(errors, errors.map(({message}) => message).join("; "));
  }

  const [summaryResult, searchResult] = results;

  return {
    ...summaryResult.value,
    ...(searchResult ? {search: searchResult.value} : {}),
  };
};

export const gearCatalogSnapshot = onSchedule({
  schedule: SCHEDULE,
  timeZone: TIME_ZONE,
  region: REGION,
  timeoutSeconds: 540,
  memory: "1GiB",
  maxInstances: 1,
  retryCount: 3,
}, async () => {
  const result = await writeCatalogSnapshot({
    readPage: readCatalogPage,
    file: getCatalogFile(),
    searchWriter: createSearchFileWriter(),
  });

  logger.info("gear catalog snapshot written", result);
});
