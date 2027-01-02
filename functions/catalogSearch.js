import {Buffer} from "node:buffer";
import {performance} from "node:perf_hooks";
import {setImmediate as waitNextTick} from "node:timers/promises";
import {onRequest} from "firebase-functions/v2/https";
import {logger} from "firebase-functions";
import {createGearIndexReader, createPostIndexReader} from "./catalogSearchData.js";
import {NumericFilter, SearchSort, searchGears, searchPosts} from "./catalogSearchEngine.js";

// 장비·게시글 검색 함수(앱 레포 specs/CatalogSearch.md SQ-6). 카탈로그를 메모리에 올려 두고 찾는다.
// 로그에는 검색어·결과·IP 를 남기지 않는다.

const REGION = "asia-northeast3";
// 검색 하나는 대개 수 ms~수십 ms 동안 CPU 를 혼자 쓴다. 한 인스턴스가 여러 요청을 받아야 카탈로그를
// 다시 올리는 첫 실행이 줄고, 너무 많이 받으면 뒤의 요청이 줄에서 오래 기다린다.
const CONCURRENCY = 20;
const CPU = 1;
// 파일을 다시 읽는 동안 옛 데이터와 새 데이터를 함께 들고 있어 500MiB 를 넘기도 한다.
const MEMORY = "1GiB";
const MIN_INSTANCES = 0;
// 몰린 요청이 비용으로 번지지 않게 막는 잠정값. 배포 뒤 부하를 재고 다시 정한다.
const MAX_INSTANCES = 10;
const TIMEOUT_SECONDS = 30;

const GEAR_INDEX_NAME = "useless-gear-search";
const POST_INDEX_NAME = "useless-community-posts";
const PUBLISHED_FILTER = "status:published";

const GEAR_SORTS = new Map([
  [GEAR_INDEX_NAME, SearchSort.RELEVANCE],
  ...[SearchSort.POPULAR, SearchSort.LATEST, SearchSort.WEIGHT_ASC, SearchSort.WEIGHT_DESC]
      .map((sort) => [`${GEAR_INDEX_NAME}_${sort}`, sort]),
]);

const MAX_BODY_BYTES = 64 * 1024;
const MAX_REQUESTS = 20;
// 사용자가 치는 말은 앱이 100자로 막는다. 앱이 일본어·약자를 영문 브랜드로 바꾼 검색어는 그보다 길어질 수
// 있어, 지금까지 쓰던 검색 서버(Algolia)의 한도인 512자까지 받는다.
export const MAX_QUERY_LENGTH = 512;
const MAX_HITS_PER_PAGE = 100;
const DEFAULT_HITS_PER_PAGE = 20;
const MAX_PAGE = 10000;
// 브랜드를 모두 골라도(브랜드마다 한글·영문 값 둘) 들어간다. 그 위는 본문 한도가 막는다.
const MAX_FACET_GROUPS = 10;
const MAX_FACET_LENGTH = 200;
const MAX_OPTIONAL_WORDS = 100;
const MAX_WORD_LENGTH = 512;
// 앱이 보내는 오타 시작 길이(7·9). 더 짧으면 거의 모든 낱말과 견주게 된다.
const MIN_TYPO_LENGTH = 7;
const MAX_TYPO_LENGTH = 9;

// HTTP 요청 하나가 검색에 쓸 수 있는 시간. 앱에서 가장 무거운 이름 가져오기 20개는 맥에서 0.15초쯤이라
// 몇 배 느린 서버에서도 넘지 않는다. 넘으면 503 으로 끝낸다 — 오타·말 빼기만 생략하면 서버 속도에 따라
// 결과가 달라지고, 앱이 그 결과를 켜 둔 동안 기억한다.
const MAX_SEARCH_MS = 1500;

// --- 요청 검증 ---

class InvalidRequestError extends Error {}

const isIntegerIn = (min, max) => (value) =>
  Number.isInteger(value) && value >= min && value <= max;
const isOneOf = (...values) => (value) => values.includes(value);
const isArrayOf = (isItem, maxLength = Infinity) => (value) =>
  Array.isArray(value) && value.length <= maxLength && value.every(isItem);
const isTextWithin = (maxLength) => (value) =>
  typeof value === "string" && value.length <= maxLength;
const isBoolean = (value) => typeof value === "boolean";

const isFacet = (value) => isTextWithin(MAX_FACET_LENGTH)(value) &&
  /^(?:companyKorean|company|category):/.test(value);

// 받는 필드와 값. 여기 없는 필드가 오면 거절한다.
const FIELD_CHECKS = new Map([
  ["indexName", (value) => value === POST_INDEX_NAME || GEAR_SORTS.has(value)],
  ["query", isTextWithin(MAX_QUERY_LENGTH)],
  ["page", isIntegerIn(0, MAX_PAGE)],
  ["hitsPerPage", isIntegerIn(0, MAX_HITS_PER_PAGE)],
  ["facetFilters", isArrayOf(isArrayOf(isFacet), MAX_FACET_GROUPS)],
  ["numericFilters", isArrayOf(isOneOf(...Object.values(NumericFilter)), 2)],
  ["optionalWords", isArrayOf(isTextWithin(MAX_WORD_LENGTH), MAX_OPTIONAL_WORDS)],
  ["queryType", isOneOf("prefixNone", "prefixLast")],
  ["minWordSizefor1Typo", isIntegerIn(MIN_TYPO_LENGTH, MAX_TYPO_LENGTH)],
  ["minWordSizefor2Typos", isIntegerIn(MIN_TYPO_LENGTH, MAX_TYPO_LENGTH)],
  ["ignorePlurals", (value) => value === false || isArrayOf(isOneOf("en"), 1)(value)],
  ["advancedSyntax", isBoolean],
  ["advancedSyntaxFeatures", isArrayOf(isOneOf("exactPhrase"), 1)],
  ["removeWordsIfNoResults", isOneOf("lastWords")],
  ["filters", isOneOf(PUBLISHED_FILTER)],
  // 받지만 쓰지 않는다.
  ["attributesToRetrieve", isArrayOf(isTextWithin(MAX_FACET_LENGTH), 100)],
  ["attributesToHighlight", isArrayOf(isTextWithin(MAX_FACET_LENGTH), 100)],
  ["analytics", isBoolean],
  ["clickAnalytics", isBoolean],
]);

const GEAR_ONLY_FIELDS = ["facetFilters", "numericFilters"];

const parseSearchRequest = (request) => {
  if (!request || typeof request !== "object" || Array.isArray(request)) {
    throw new InvalidRequestError("request is invalid");
  }

  Object.entries(request).forEach(([field, value]) => {
    const isValid = FIELD_CHECKS.get(field);

    if (!isValid) {
      throw new InvalidRequestError("request has an unknown field");
    }

    if (!isValid(value)) {
      throw new InvalidRequestError(`${field} is invalid`);
    }
  });

  if (request.indexName === undefined) {
    throw new InvalidRequestError("indexName is required");
  }

  const isPosts = request.indexName === POST_INDEX_NAME;

  if (isPosts ?
    GEAR_ONLY_FIELDS.some((field) => request[field] && request[field].length > 0) :
    request.filters !== undefined) {
    throw new InvalidRequestError("filter is not supported by the index");
  }

  return {
    ...request,
    query: request.query ?? "",
    page: request.page ?? 0,
    hitsPerPage: request.hitsPerPage ?? DEFAULT_HITS_PER_PAGE,
    sort: GEAR_SORTS.get(request.indexName),
    isPosts,
  };
};

/** 본문을 검사해 검색할 요청들로 바꾼다. 틀리면 InvalidRequestError. */
export const parseBody = (body, byteLength) => {
  if (byteLength > MAX_BODY_BYTES) {
    throw new InvalidRequestError("body is too large");
  }

  if (!body || typeof body !== "object" || Object.keys(body).join() !== "requests" ||
    !Array.isArray(body.requests) ||
    !isIntegerIn(1, MAX_REQUESTS)(body.requests.length)) {
    throw new InvalidRequestError("requests is invalid");
  }

  return body.requests.map(parseSearchRequest);
};

// --- 핸들러 ---

class SearchTimeError extends Error {
  name = "SearchTimeError";
}

// 검색에 쓴 시간만 더한다. 다른 요청에 차례를 넘긴 동안은 세지 않는다.
const createTimeBudget = (clock) => {
  let spentMs = 0;

  return (search) => {
    const startedAt = clock();
    const checkTime = () => {
      if (spentMs + clock() - startedAt > MAX_SEARCH_MS) {
        throw new SearchTimeError("search took too long");
      }
    };

    checkTime();

    const result = search(checkTime);

    spentMs += clock() - startedAt;

    return result;
  };
};

const getByteLength = ({rawBody, body}) =>
  rawBody ? rawBody.length : Buffer.byteLength(JSON.stringify(body ?? null));

/**
 * 함수 본체. readGears·readPosts 는 색인을 주고, 한 번도 못 읽었으면 null 을 준다. 요청에 필요한 쪽만
 * 읽어 한쪽이 안 돼도 다른 쪽 검색은 답한다.
 */
export const createCatalogSearchHandler = ({
  readGears, readPosts, log = logger, clock = () => performance.now(),
}) => {
  const search = async (requests) => {
    const [gears, posts] = await Promise.all([
      requests.some(({isPosts}) => !isPosts) ? readGears() : null,
      requests.some(({isPosts}) => isPosts) ? readPosts() : null,
    ]);

    if (requests.some(({isPosts}) => !(isPosts ? posts : gears))) {
      return null;
    }

    const results = [];
    const runWithin = createTimeBudget(clock);

    for (const [position, request] of requests.entries()) {
      // 묶음 하나가 함께 온 다른 요청을 오래 막지 않게 차례를 넘긴다.
      if (position > 0) {
        await waitNextTick();
      }

      results.push(runWithin((checkTime) => request.isPosts ?
        searchPosts(posts, {...request, checkTime}) :
        searchGears(gears, {...request, checkTime})));
    }

    return results;
  };

  return async (req, res) => {
    res.set("Cache-Control", "no-store");

    try {
      if (req.method === "GET" && req.query.warm === "1") {
        await readGears({isWarming: true});
        res.status(204).send("");

        return;
      }

      if (req.method !== "POST") {
        res.status(req.method === "GET" ? 400 : 405).json({error: "POST is required"});

        return;
      }

      const results = await search(parseBody(req.body, getByteLength(req)));

      if (results) {
        res.status(200).json({results});
      } else {
        res.status(503).json({error: "search is unavailable"});
      }
    } catch (error) {
      if (error instanceof InvalidRequestError) {
        res.status(400).json({error: error.message});

        return;
      }

      // 오류 메시지에 검색어가 섞일 수 있어 종류와 코드 위치만 남긴다.
      log.error("catalog search failed", {
        name: error?.name ?? "Error",
        at: String(error?.stack).match(/^ {4}at .*$/m)?.[0].trim() ?? null,
      });
      res.status(503).json({error: "search is unavailable"});
    }
  };
};

export const catalogSearch = onRequest({
  region: REGION,
  memory: MEMORY,
  cpu: CPU,
  concurrency: CONCURRENCY,
  minInstances: MIN_INSTANCES,
  maxInstances: MAX_INSTANCES,
  timeoutSeconds: TIMEOUT_SECONDS,
  cors: true,
  // 비로그인도 쓴다(SR-5).
  invoker: "public",
}, createCatalogSearchHandler({
  readGears: createGearIndexReader(),
  readPosts: createPostIndexReader(),
}));
