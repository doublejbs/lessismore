import {performance} from "node:perf_hooks";
import process from "node:process";
import {promisify} from "node:util";
import {gunzip, gzip} from "node:zlib";
import admin from "firebase-admin";
import {logger} from "firebase-functions";
import {createCachedLoader, createStaleLoader, withTimeout} from "./asyncLoader.js";
import {createIndexFromSegment, createPostIndex, hasGear} from "./catalogSearchEngine.js";
import {decodeSearchFile, encodeSearchFile} from "./catalogSearchFile.js";
import {compareText} from "./compareText.js";
import {GEAR_COLLECTION} from "./gearKeys.js";

// 검색에 쓰는 데이터(앱 레포 specs/CatalogSearch.md SQ-1·SQ-2·SQ-8). 예약 함수 gearCatalogSnapshot 이 하루
// 한 번 검색 파일을 만들고, 함수 catalogSearch 가 그것을 메모리에 올려 새 장비를 합친다.

// `bags/` 접두를 쓰는 이유는 gearCatalog.js 와 같다 — 배포된 Storage 규칙이 클라이언트에 닫아 둔 경로다.
export const SEARCH_FILE_PATH = "bags/_seo/gear-search-v2.bin.gz";

const TEXT_FIELDS = ["name", "nameKorean", "nameJapanese", "company", "companyKorean",
  "category", "color", "colorKorean", "size", "sizeKorean", "groupId"];
export const SEARCH_FIELDS = [...TEXT_FIELDS, "weight", "specs", "createDate"];

const RANK_COLLECTION = "gear-rank";
const POST_COLLECTION = "community-posts";

// `/gear` 는 누구나 쓸 수 있어 아주 큰 값이 들어올 수 있다. 지금 카탈로그에서 가장 긴 글은 115자다.
const MAX_TEXT_LENGTH = 200;
// 스펙은 짧은 값 몇 개다. 넘으면 스펙만 뺀다.
const MAX_SPECS_LENGTH = 4000;

// 직전 파일보다 이만큼 줄면 잘못 읽은 것으로 보고 저장하지 않는다.
const MIN_GEAR_RATIO = 0.9;

export const MAX_RECENT_GEARS = 500;
export const MAX_POSTS = 1000;

const FILE_TTL_MS = 60 * 60 * 1000;
const RECENT_TTL_MS = 5 * 60 * 1000;
const POST_TTL_MS = 5 * 60 * 1000;
const RETRY_DELAY_MS = 10 * 1000;
// 기기 시계가 조금 빠른 사람이 추가한 장비까지는 새 장비로 본다.
const MAX_CLOCK_SKEW_MS = 24 * 60 * 60 * 1000;

// 풀면 수십 MB 다. 작은 조각으로 받으면 합치는 데 시간이 든다.
const UNZIP_CHUNK_BYTES = 1024 * 1024;

// 첫 실행은 파일이 만들어진 때를 알기 전에 새 장비를 함께 읽는다. 파일은 하루 한 번 만들어지므로 이만큼이면
// 넉넉하고, 파일에 이미 있는 장비는 합칠 때 빠진다. 파일이 더 오래됐으면 5분 뒤 다시 읽을 때 마저 들어온다.
const FIRST_RECENT_RANGE_MS = 3 * 24 * 60 * 60 * 1000;

const DOWNLOAD_TIMEOUT_MS = 15 * 1000;
const RECENT_TIMEOUT_MS = 3 * 1000;
const POST_TIMEOUT_MS = 5 * 1000;
// Cloud Run 은 응답을 보낸 뒤 CPU 를 거의 주지 않는다. 새로 읽기는 요청 안에서 기다리고, 이 시간을 넘으면
// 쓰던 값으로 답한다. 못 끝낸 일은 다음 요청이 이어받는다.
const REFRESH_WAIT_MS = 2500;
// 쓰던 값이 없을 때와 미리 깨울 때 기다리는 시간. 앱은 10초에 포기한다(SQ-7).
const FIRST_WAIT_MS = 20 * 1000;

if (admin.apps.length === 0) {
  admin.initializeApp();
}

const gzipAsync = promisify(gzip);
const gunzipAsync = promisify(gunzip);

// --- 검색 파일 쓰기(SQ-1) ---

const isPlainObject = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);

// 문서에서 검색에 쓰는 값만. 없거나 모양이 틀린 값은 뺀다. 이미지·쿠팡 주소·사용자 정보는 담지 않는다.
export const toSearchGear = ({id, data}) => {
  const gear = {id};

  TEXT_FIELDS.forEach((field) => {
    // 숫자로 들어간 이름(`1020`)이 있다.
    if (typeof data[field] === "string" || Number.isFinite(data[field])) {
      gear[field] = String(data[field]).slice(0, MAX_TEXT_LENGTH);
    }
  });

  ["weight", "createDate"].forEach((field) => {
    if (Number.isFinite(data[field])) {
      gear[field] = data[field];
    }
  });

  if (isPlainObject(data.specs) && JSON.stringify(data.specs).length <= MAX_SPECS_LENGTH) {
    gear.specs = data.specs;
  }

  return gear;
};

const getSearchFile = () => admin.storage().bucket().file(SEARCH_FILE_PATH);

// 장비 id → 보유 수.
const readGearCounts = async () => {
  const snapshot = await admin.firestore().collection(RANK_COLLECTION).select("count").get();

  return Object.fromEntries(snapshot.docs
      .map((document) => [document.id, document.get("count")])
      .filter(([, count]) => Number.isFinite(count) && count > 0));
};

// 직전 파일의 장비 수. 파일이 없거나 수가 적혀 있지 않으면 0.
const readPreviousGearCount = async (file) => {
  try {
    const [{metadata}] = await file.getMetadata();

    return Number(metadata?.gearCount) || 0;
  } catch (error) {
    if (error.code === 404) {
      return 0;
    }

    throw error;
  }
};

/** 스캔한 문서를 add 로 받아 두었다가 save 로 저장한다. 파일의 형식은 catalogSearchFile.js 에 있다. */
export const createSearchFileWriter = ({
  file = getSearchFile(), readCounts = readGearCounts, log = logger,
} = {}) => {
  const gears = [];
  let droppedSpecsCount = 0;

  const add = (document) => {
    const gear = toSearchGear(document);

    if (document.data.specs && !gear.specs) {
      droppedSpecsCount += 1;
    }

    gears.push(gear);
  };

  const save = async (generatedAt) => {
    const gearCount = gears.length;

    if (gearCount === 0) {
      throw new Error("gear search scan returned no gears");
    }

    const previousCount = await readPreviousGearCount(file);

    if (gearCount < previousCount * MIN_GEAR_RATIO) {
      // 다시 해도 결과가 같으므로 던지지 않는다. 일부러 줄였으면 Storage 파일의 메타데이터 `gearCount` 를
      // 지우고 이 함수를 다시 실행한다.
      log.error("gear search file not saved: too few gears", {previousCount, gearCount});

      return {isSaved: false, gearCount};
    }

    const counts = await readCounts();
    const content = encodeSearchFile({
      generatedAt,
      gears: gears
          .map((gear) => ({...gear, count: Object.hasOwn(counts, gear.id) ? counts[gear.id] : 0}))
          .sort((a, b) => compareText(a.id, b.id)),
    });
    const compressed = await gzipAsync(content);

    await file.save(compressed, {
      resumable: false,
      contentType: "application/gzip",
      metadata: {
        cacheControl: "private, no-store",
        metadata: {gearCount: String(gearCount)},
      },
    });

    return {
      isSaved: true,
      gearCount,
      droppedSpecsCount,
      bytes: content.length,
      compressedBytes: compressed.length,
    };
  };

  return {add, save};
};

// --- 검색 파일 읽기 ---

const downloadSearchFile = async () => {
  const [compressed] = await withTimeout(
      getSearchFile().download(), DOWNLOAD_TIMEOUT_MS, "gear search download");

  return compressed;
};

// 걸린 시간을 times 에 적는다.
const createTimer = (times, clock = () => performance.now()) => async (name, run) => {
  const startedAt = clock();

  try {
    return await run();
  } finally {
    times[name] = Math.round(clock() - startedAt);
  }
};

const readSearchFile = async (measure) => {
  const compressed = await measure("downloadMs", downloadSearchFile);

  return measure("unzipMs", () => gunzipAsync(compressed, {chunkSize: UNZIP_CHUNK_BYTES}));
};

// --- 새 장비 합치기(SQ-2) ---

// since 뒤에 추가된 장비. 한도를 넘으면 최신부터다. 먼 미래로 적힌 문서가 한도를 차지하지 않게 거른다.
const readRecentGears = async (since) => {
  const snapshot = await admin.firestore().collection(GEAR_COLLECTION)
      .where("createDate", ">", since)
      .where("createDate", "<=", Date.now() + MAX_CLOCK_SKEW_MS)
      .orderBy("createDate", "desc")
      .limit(MAX_RECENT_GEARS)
      .select(...SEARCH_FIELDS)
      .get();

  return snapshot.docs.map((document) =>
    toSearchGear({id: document.id, data: document.data()}));
};

// 앞선 요청이 시작한 읽기는, 그 요청이 끝나 CPU 가 멈춘 사이 제한 시간을 넘겨 실패할 수 있다. 그것을 함께
// 기다리다 값을 못 얻었으면 한 번 더 읽는다.
const retryIfJoined = async (isJoined, read) => {
  const value = await read();

  return value === null && isJoined ? read() : value;
};

// 없으면 답할 수 없는 데이터를 읽는다. 쓰던 값이 있으면 waitMs 까지만 기다리고, 실패 뒤 잠시는 다시 읽지
// 않는다. 쓰던 값이 없으면 요청마다 읽어 본다. 못 읽었으면 null.
const createRequiredLoader = ({load, ttlMs, onError, now}) => {
  let failedAt = -Infinity;
  let isLoading = false;
  const loader = createCachedLoader({
    ttlMs,
    now,
    load: async () => {
      isLoading = true;

      try {
        return await load();
      } catch (error) {
        failedAt = now();
        onError(error);

        throw error;
      } finally {
        isLoading = false;
      }
    },
  });
  const wait = async (waitMs) => {
    try {
      return await withTimeout(loader.get(), waitMs, "required value wait");
    } catch (error) {
      return loader.getStale();
    }
  };

  return async (waitMs) => {
    const stale = loader.getStale();

    if (stale !== null) {
      return now() - failedAt < RETRY_DELAY_MS ? stale : wait(waitMs);
    }

    return retryIfJoined(isLoading, () => wait(FIRST_WAIT_MS));
  };
};

/**
 * 장비 색인을 주는 함수. 파일은 1시간, 새 장비는 5분마다 다시 읽는다. 어느 쪽이 실패해도 쓰던 것으로
 * 답하고 잠시 뒤 다시 읽는다. 바뀐 것이 없으면 색인을 다시 만들지 않는다. 한 번도 못 만들었으면 null.
 * isWarming 이면 새로 읽기가 끝날 때까지 기다린다.
 */
export const createGearIndexReader = ({
  readFile = readSearchFile,
  readRecent = readRecentGears,
  now = () => Date.now(),
  log = logger,
  refreshWaitMs = REFRESH_WAIT_MS,
} = {}) => {
  const warn = (label) => (error) =>
    log.warn(`${label} failed`, {error: error.message});
  let last = {base: null, recent: null, recentKey: null, index: null};
  let times = {};
  let pending = null;

  const readBase = createRequiredLoader({
    load: async () => {
      const content = await readFile(createTimer(times));

      return createTimer(times)("decodeMs", async () => decodeSearchFile(content));
    },
    ttlMs: FILE_TTL_MS,
    onError: warn("gear search file read"),
    now,
  });
  const readRecentGroup = createStaleLoader({
    load: () => withTimeout(
        readRecent(last.base ? Date.parse(last.base.generatedAt) : now() - FIRST_RECENT_RANGE_MS),
        RECENT_TIMEOUT_MS, "recent gear read"),
    ttlMs: RECENT_TTL_MS,
    retryDelayMs: RETRY_DELAY_MS,
    onError: warn("recent gear read"),
    now,
  });

  const update = async () => {
    const startedAt = performance.now();

    times = {};

    const [base, recent] = await Promise.all([
      readBase(FIRST_WAIT_MS),
      createTimer(times)("recentMs", () => readRecentGroup(FIRST_WAIT_MS)),
    ]);

    if (!base) {
      return;
    }

    if (last.base === base && last.recent === recent) {
      return;
    }

    // 파일이 바뀌면 전에 읽은 새 장비는 대부분 그 안에 있다. 파일에 없는 것만 합친다.
    const added = (recent || []).filter(({id}) => !hasGear(base.segment, id));
    const recentKey = JSON.stringify(added);

    if (last.base === base && last.recentKey === recentKey) {
      last = {...last, recent};

      return;
    }

    const index = await createTimer(times)("indexMs", async () =>
      createIndexFromSegment(base.segment, added));

    last = {base, recent, recentKey, index};
    log.info("gear search index built", {
      generatedAt: base.generatedAt,
      gearCount: index.text.size,
      recentCount: added.length,
      ...times,
      durationMs: Math.round(performance.now() - startedAt),
      // 프로그램이 켜진 뒤로 흐른 시간. 첫 실행이면 모듈을 불러온 시간까지 든다.
      uptimeMs: Math.round(process.uptime() * 1000),
    });
  };

  // 겹친 요청은 같은 일을 함께 기다린다.
  const wait = async (waitMs) => {
    pending = pending || update().finally(() => {
      pending = null;
    });

    try {
      await withTimeout(pending, waitMs, "gear search refresh");
    } catch (error) {
      warn("gear search refresh")(error);
    }

    return last.index;
  };

  return ({isWarming = false} = {}) => last.index === null ?
    retryIfJoined(pending !== null, () => wait(FIRST_WAIT_MS)) :
    wait(isWarming ? FIRST_WAIT_MS : refreshWaitMs);
};

// --- 게시글(SQ-8) ---

// 공개 글만 최신순으로 읽는다(피드와 같은 색인). 작성자 id 같은 다른 필드는 읽지 않는다.
const readPublishedPosts = async () => {
  const snapshot = await admin.firestore().collection(POST_COLLECTION)
      .where("status", "==", "published")
      .orderBy("createdAt", "desc")
      .limit(MAX_POSTS)
      .select("title", "body", "authorName")
      .get();

  return snapshot.docs.map((document) => ({id: document.id, ...document.data()}));
};

// 게시글 색인을 주는 함수. 기다리는 방법은 장비와 같다.
export const createPostIndexReader = ({
  readPosts = readPublishedPosts, now = () => Date.now(), log = logger,
} = {}) => {
  const read = createRequiredLoader({
    load: async () => createPostIndex(
        await withTimeout(readPosts(), POST_TIMEOUT_MS, "community post read")),
    ttlMs: POST_TTL_MS,
    onError: (error) => log.warn("community post read failed", {error: error.message}),
    now,
  });

  return () => read(REFRESH_WAIT_MS);
};
