import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";

import {
  buildDetailMeta,
  buildDetailResponse,
  buildNotFoundResponse,
  buildPageResponse,
  buildReadErrorResponse,
  buildRegionListMeta,
  buildRegionMeta,
  buildRegionResponse,
  buildSitemapIndexResponse,
  buildSitemapIndexXml,
  buildSitemapResponse,
  buildSitemapXml,
  getIndexableSpots,
  getRegionLabel,
  getRelatedSpots,
  hasPossibleIndexableSpots,
  injectPage,
  isIndexable,
  parseCampSpotPath,
  renderDetailBody,
  renderRegionBody,
  renderRegionListBody,
  truncateDescription,
} from "./campSpotPages.js";
import {createCachedLoader} from "./asyncLoader.js";
import {stripHomeOnly} from "./groupInviteHtml.js";

const WEB = "https://lessismore-7e070.web.app";

const FILE_CONFIG = JSON.parse(
    readFileSync(new URL("./campSpotIndexing.json", import.meta.url), "utf8"),
);

// 스펙 §2의 출발 기본값(색인 0건). 판정 테스트는 이 값을 기준으로 한다.
const DEFAULT_CONFIG = {
  enabled: false,
  sources: ["curated"],
  excludeKeywords: [],
  includeIds: [],
  excludeIds: [],
};

const ENABLED_CONFIG = {
  enabled: true,
  sources: ["curated"],
  excludeKeywords: [],
  includeIds: [],
  excludeIds: [],
};

const makeSpot = (overrides = {}) => ({
  name: "선자령",
  type: "wild",
  region: "강원",
  city: "평창군",
  description: "바람이 많은 능선 박지",
  warnings: "",
  source: "curated",
  status: "active",
  updatedAt: "2026-11-30T10:00:00.000Z",
  ...overrides,
});

const TEMPLATE = `<!doctype html>
<html lang="kr">
  <head>
    <meta charset="UTF-8" />
    <meta
      name="description"
      content="Manage your backpacking gears."
    />
    <meta name="robots" content="index, follow" />
    <meta property="og:url" content="https://lessismore-7e070.web.app/" />
    <meta property="og:title" content="USELESS - 백패킹 장비 관리" />
    <meta property="og:description" content="백패킹 장비를 관리하고 무게를 줄여보세요." />
    <meta property="og:image" content="https://lessismore-7e070.web.app/logo.JPG" />
    <meta property="twitter:url" content="https://lessismore-7e070.web.app/" />
    <meta property="twitter:title" content="USELESS - 백패킹 장비 관리" />
    <meta property="twitter:description" content="백패킹 장비를 관리하고 무게를 줄여보세요." />
    <meta property="twitter:image" content="https://lessismore-7e070.web.app/logo.JPG" />
    <title>USELESS</title>
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="/assets/index.js"></script>
  </body>
</html>
`;

// --- 색인 판정(§2) ---

test("설정 파일은 스펙 §2 결정 기록과 같다(손으로 고른 53곳만 색인)", () => {
  const {includeIds, ...rest} = FILE_CONFIG;
  const {includeIds: _defaultIds, ...defaultRest} = DEFAULT_CONFIG;

  assert.deepEqual(rest, defaultRest);
  assert.deepEqual(_defaultIds, []);
  assert.equal(includeIds.length, 53);
  assert.equal(new Set(includeIds).size, 53);
  [
    "g1vAXSt5e0pQ8UYSBaZu",
    "L61F6BGdM4JkaehpJqmM",
    "eCwfMtOW0Had75GJRQUt",
  ].forEach((id) => {
    assert.ok(includeIds.includes(id));
  });
});

test("기본 설정에서는 어떤 박지도 색인하지 않는다", () => {
  assert.equal(isIndexable("a", makeSpot(), DEFAULT_CONFIG), false);
  assert.equal(
      isIndexable("b", makeSpot({source: "gocamping"}), DEFAULT_CONFIG),
      false,
  );
});

test("enabled면 curated만 색인하고 gocamping은 제외한다", () => {
  assert.equal(isIndexable("a", makeSpot(), ENABLED_CONFIG), true);
  assert.equal(
      isIndexable("b", makeSpot({source: "gocamping"}), ENABLED_CONFIG),
      false,
  );
});

test("비활성 박지는 includeIds에 있어도 제외한다", () => {
  const config = {...ENABLED_CONFIG, includeIds: ["a"]};

  assert.equal(isIndexable("a", makeSpot({status: "hidden"}), config), false);
  assert.equal(isIndexable("a", null, config), false);
});

test("excludeIds는 includeIds보다 먼저 적용된다", () => {
  const config = {...ENABLED_CONFIG, includeIds: ["a"], excludeIds: ["a"]};

  assert.equal(isIndexable("a", makeSpot(), config), false);
});

test("includeIds는 enabled·source·키워드와 무관하게 색인한다", () => {
  const config = {
    ...DEFAULT_CONFIG,
    includeIds: ["a"],
    excludeKeywords: ["금지"],
  };
  const spot = makeSpot({source: "gocamping", warnings: "취사 금지"});

  assert.equal(isIndexable("a", spot, config), true);
  assert.equal(isIndexable("b", spot, config), false);
});

test("excludeKeywords는 name·description·warnings에서 찾는다", () => {
  const config = {...ENABLED_CONFIG, excludeKeywords: ["금지", "사유지"]};

  assert.equal(isIndexable("a", makeSpot({name: "사유지 언덕"}), config), false);
  assert.equal(
      isIndexable("a", makeSpot({description: "야영 금지 구역 인접"}), config),
      false,
  );
  assert.equal(isIndexable("a", makeSpot({warnings: "취사 금지"}), config), false);
  assert.equal(isIndexable("a", makeSpot(), config), true);
});

test("getIndexableSpots는 색인 대상만 남긴다", () => {
  const spots = [
    {id: "a", data: makeSpot()},
    {id: "b", data: makeSpot({source: "gocamping"})},
    {id: "c", data: makeSpot({status: "hidden"})},
  ];

  assert.deepEqual(
      getIndexableSpots(spots, ENABLED_CONFIG).map((spot) => spot.id),
      ["a"],
  );
  assert.deepEqual(getIndexableSpots(spots, DEFAULT_CONFIG), []);
});

// --- 경로 파싱 ---

test("상세 경로의 id를 디코딩한다(%3A)", () => {
  assert.deepEqual(parseCampSpotPath("/camp-share/curated%3Aseonjaryeong"), {
    kind: "detail",
    id: "curated:seonjaryeong",
  });
});

test("끝 슬래시와 쿼리를 무시한다", () => {
  assert.deepEqual(parseCampSpotPath("/camp-share/abc/?utm=x"), {
    kind: "detail",
    id: "abc",
  });
  assert.deepEqual(parseCampSpotPath("/camp-spots/"), {kind: "regionList"});
  assert.deepEqual(parseCampSpotPath("/camp-spots?x=1"), {kind: "regionList"});
});

test("잘못된 id는 null이다", () => {
  assert.deepEqual(parseCampSpotPath("/camp-share/%E0%A4%A"), {
    kind: "detail",
    id: null,
  });
  assert.deepEqual(parseCampSpotPath("/camp-share/a%2Fb"), {
    kind: "detail",
    id: null,
  });
  assert.deepEqual(parseCampSpotPath("/camp-share/__x__"), {
    kind: "detail",
    id: null,
  });
  assert.deepEqual(parseCampSpotPath("/camp-share/.."), {
    kind: "detail",
    id: null,
  });
});

test("지역 경로와 사이트맵 경로를 구분한다", () => {
  assert.deepEqual(parseCampSpotPath(`/camp-spots/${encodeURIComponent("강원")}`), {
    kind: "region",
    region: "강원",
  });
  assert.deepEqual(parseCampSpotPath("/sitemap.xml"), {kind: "sitemapIndex"});
  assert.deepEqual(parseCampSpotPath("/sitemap-pages.xml"), {kind: "sitemapPages"});
  assert.deepEqual(parseCampSpotPath("/camp-share"), {kind: "unknown"});
  assert.deepEqual(parseCampSpotPath("/camp-spots/a/b"), {kind: "unknown"});
});

// --- 라벨·메타(§3·§4) ---

test("지역 라벨은 전남광주만 바꾼다", () => {
  assert.equal(getRegionLabel("전남광주"), "전남·광주");
  assert.equal(getRegionLabel("강원"), "강원");
});

test("상세 메타 문자열", () => {
  const meta = buildDetailMeta("a", makeSpot(), true);

  assert.equal(meta.title, "선자령 - 강원 노지 | USELESS");
  assert.equal(meta.description, "강원 평창군 노지. 바람이 많은 능선 박지");
  assert.equal(meta.url, `${WEB}/camp-share/a`);
  assert.equal(meta.robots, "index, follow");
  assert.equal(buildDetailMeta("a", makeSpot(), false).robots, "noindex, follow");
});

test("상세 메타는 전남·광주 라벨을 쓴다", () => {
  const meta = buildDetailMeta(
      "a",
      makeSpot({region: "전남광주", city: "", type: "shelter"}),
      false,
  );

  assert.equal(meta.title, "선자령 - 전남·광주 대피소 | USELESS");
  assert.equal(meta.description, "전남·광주 대피소. 바람이 많은 능선 박지");
});

test("canonical은 id를 인코딩한다", () => {
  const meta = buildDetailMeta("curated:a b", makeSpot(), true);

  assert.equal(meta.url, `${WEB}/camp-share/curated%3Aa%20b`);
});

test("설명은 공백을 정리하고 150자에서 자른다", () => {
  assert.equal(truncateDescription("  a \n\n b\tc  "), "a b c");

  const long = "가".repeat(200);
  const truncated = truncateDescription(long);

  assert.equal(truncated, `${"가".repeat(150)}…`);
  assert.equal(truncateDescription("가".repeat(150)), "가".repeat(150));
});

test("지역 목록·지역 메타", () => {
  const listMeta = buildRegionListMeta(true);

  assert.equal(listMeta.title, "지역별 백패킹 박지 | USELESS");
  assert.equal(listMeta.url, `${WEB}/camp-spots`);
  assert.equal(listMeta.robots, "index, follow");
  assert.equal(buildRegionListMeta(false).robots, "noindex, follow");

  const regionMeta = buildRegionMeta("전남광주", 3);

  assert.equal(regionMeta.title, "전남·광주 백패킹 박지 3곳 | USELESS");
  assert.equal(
      regionMeta.description,
      "전남·광주의 백패킹 박지 3곳 — 노지·대피소·야영장 위치와 주의사항",
  );
  assert.equal(
      regionMeta.url,
      `${WEB}/camp-spots/${encodeURIComponent("전남광주")}`,
  );
  assert.equal(regionMeta.robots, "index, follow");
});

// --- 관련 링크(§3-6) ---

test("관련 링크는 같은 지역 색인 대상 최대 8개, 자기 제외, 이름순", () => {
  const indexable = [];

  for (let i = 0; i < 10; i++) {
    indexable.push({id: `k${i}`, data: makeSpot({name: `박지${9 - i}`})});
  }

  indexable.push({id: "other", data: makeSpot({region: "경기", name: "가"})});

  const related = getRelatedSpots("k0", makeSpot(), indexable);

  assert.equal(related.length, 8);
  assert.equal(related.some((spot) => spot.id === "k0"), false);
  assert.equal(related.some((spot) => spot.id === "other"), false);
  assert.deepEqual(
      related.map((spot) => spot.data.name),
      ["박지0", "박지1", "박지2", "박지3", "박지4", "박지5", "박지6", "박지7"],
  );
});

test("관련 링크는 색인 대상 목록에서만 고른다", () => {
  const spots = [
    {id: "a", data: makeSpot({name: "가"})},
    {id: "b", data: makeSpot({name: "나", source: "gocamping"})},
  ];
  const indexable = getIndexableSpots(spots, ENABLED_CONFIG);

  assert.deepEqual(
      getRelatedSpots("x", makeSpot(), indexable).map((spot) => spot.id),
      ["a"],
  );
});

// --- 본문 ---

test("상세 본문: 이름·유형·지역·태그·주의사항·설명·CTA 자리", () => {
  const html = renderDetailBody("a", makeSpot({
    warnings: "낙석 주의",
    tags: ["mountain", "unknown"],
  }), {relatedSpots: [], hasIndexableSpots: false, isFallback: false});

  assert.match(html, /^<main id="camp-spot-static"/);
  assert.match(html, /<h1[^>]*>선자령<\/h1>/);
  assert.match(html, />노지</);
  assert.match(html, />강원 평창군</);
  assert.match(html, />#산</);
  assert.doesNotMatch(html, /#unknown/);
  assert.match(html, /낙석 주의/);
  assert.match(html, /노지 야영은 국립공원·상수원보호구역 등에서 금지될 수 있어요/);
  assert.match(html, /바람이 많은 능선 박지/);
  assert.match(html, /<div id="camp-spot-cta"><\/div>/);
  assert.match(html, /href="\/"/);
  // 색인 0건이면 지역 링크도 없다
  assert.doesNotMatch(html, /href="\/camp-spots/);
});

test("야영장은 노지 고정 문구를 내지 않는다", () => {
  const html = renderDetailBody("a", makeSpot({type: "campground"}), {
    relatedSpots: [],
    hasIndexableSpots: false,
    isFallback: false,
  });

  assert.doesNotMatch(html, /노지 야영은/);
});

test("사진이 있으면 바로 아래 크레딧 줄을 붙인다", () => {
  const withImage = renderDetailBody(
      "a",
      makeSpot({imageUrl: "https://example.com/a.jpg"}),
      {relatedSpots: [], hasIndexableSpots: false, isFallback: false},
  );

  assert.match(
      withImage,
      /<img [^>]*src="https:\/\/example.com\/a.jpg"[^>]*>\s*<p class="cs-credit">사진: 한국관광공사 고캠핑<\/p>/,
  );

  const withoutImage = renderDetailBody("a", makeSpot(), {
    relatedSpots: [],
    hasIndexableSpots: false,
    isFallback: false,
  });

  assert.doesNotMatch(withoutImage, /cs-credit/);
});

test("템플릿 실패 시 CTA 자리에 스토어 링크를 낸다", () => {
  const html = renderDetailBody("a", makeSpot(), {
    relatedSpots: [],
    hasIndexableSpots: false,
    isFallback: true,
  });

  assert.doesNotMatch(html, /id="camp-spot-cta"/);
  assert.match(html, /ct=camp_share&amp;mt=8/);
  assert.match(html, /utm_medium%3Dserver_fallback%26utm_campaign%3Dcamp_share/);
});

test("상세 본문의 관련 링크", () => {
  const related = [{id: "c:1", data: makeSpot({name: "대관령"})}];
  const html = renderDetailBody("a", makeSpot(), {
    relatedSpots: related,
    hasIndexableSpots: true,
    isFallback: false,
  });

  assert.match(html, /강원의 다른 박지/);
  assert.match(html, /<a href="\/camp-share\/c%3A1">대관령<\/a>/);
  assert.match(html, /href="\/camp-spots\/%EA%B0%95%EC%9B%90">강원 박지 전체 보기</);
  assert.match(html, /href="\/camp-spots">지역별 박지</);

  const onlyAll = renderDetailBody("a", makeSpot(), {
    relatedSpots: [],
    hasIndexableSpots: true,
    isFallback: false,
  });

  assert.doesNotMatch(onlyAll, /다른 박지/);
  assert.doesNotMatch(onlyAll, /전체 보기/);
  assert.match(onlyAll, /href="\/camp-spots">지역별 박지</);
});

test("이름·설명의 <, &, \"를 이스케이프한다", () => {
  const spot = makeSpot({
    name: "<b>A&B\"",
    description: "<script>x</script> & \"q\"",
  });
  const html = renderDetailBody("a", spot, {
    relatedSpots: [],
    hasIndexableSpots: false,
    isFallback: false,
  });

  assert.doesNotMatch(html, /<b>A/);
  assert.doesNotMatch(html, /<script>/);
  assert.match(html, /&lt;b&gt;A&amp;B&quot;/);
  assert.match(html, /&lt;script&gt;x&lt;\/script&gt; &amp; &quot;q&quot;/);

  const page = injectPage(TEMPLATE, buildDetailMeta("a", spot, true), html);

  assert.match(page, /<title>&lt;b&gt;A&amp;B&quot; - 강원 노지 \| USELESS<\/title>/);
});

test("지역 목록 본문: 개수와 가나다순", () => {
  const indexable = [
    {id: "a", data: makeSpot({region: "충북"})},
    {id: "b", data: makeSpot({region: "강원"})},
    {id: "c", data: makeSpot({region: "강원"})},
    {id: "d", data: makeSpot({region: "전남광주"})},
  ];
  const html = renderRegionListBody(indexable);

  assert.match(html, /<a href="\/camp-spots\/%EA%B0%95%EC%9B%90">강원 \(2\)<\/a>/);
  assert.match(html, />전남·광주 \(1\)</);
  assert.ok(html.indexOf("강원 (2)") < html.indexOf("전남·광주 (1)"));
  assert.ok(html.indexOf("전남·광주 (1)") < html.indexOf("충북 (1)"));

  assert.match(renderRegionListBody([]), /아직 공개된 박지가 없어요/);
});

test("지역별 본문: 이름순 항목과 다른 지역 링크", () => {
  const indexable = [
    {id: "b", data: makeSpot({name: "나", type: "shelter"})},
    {id: "a", data: makeSpot({name: "가", city: "인제군"})},
    {id: "x", data: makeSpot({region: "경기", name: "다"})},
  ];
  const html = renderRegionBody("강원", indexable);

  assert.match(html, /<a href="\/camp-share\/a">가<\/a>/);
  assert.ok(html.indexOf(">가<") < html.indexOf(">나<"));
  assert.match(html, /대피소/);
  assert.match(html, /인제군/);
  assert.doesNotMatch(html, /camp-share\/x/);
  assert.match(html, /href="\/camp-spots\/%EA%B2%BD%EA%B8%B0">경기</);
});

// --- 템플릿 주입 ---

test("템플릿 주입: head 태그 교체와 본문 삽입", () => {
  const meta = buildDetailMeta("a", makeSpot(), false);
  const page = injectPage(TEMPLATE, meta, "<main id=\"camp-spot-static\">X</main>");

  assert.match(page, /<title>선자령 - 강원 노지 \| USELESS<\/title>/);
  assert.match(
      page,
      /<meta name="description" content="강원 평창군 노지. 바람이 많은 능선 박지" \/>/,
  );
  assert.doesNotMatch(page, /Manage your backpacking gears/);
  assert.match(page, /<meta name="robots" content="noindex, follow" \/>/);
  assert.doesNotMatch(page, /index, follow" \/>[\s\S]*index, follow/);
  assert.match(page, /<link rel="canonical" href="https:\/\/lessismore-7e070.web.app\/camp-share\/a" \/>/);
  assert.match(page, /<meta property="og:url" content="https:\/\/lessismore-7e070.web.app\/camp-share\/a" \/>/);
  assert.match(page, /<meta property="twitter:title" content="선자령 - 강원 노지 \| USELESS" \/>/);
  assert.match(page, /<meta property="og:description" content="강원 평창군 노지/);
  // og:image 는 사이트 기본값 유지
  assert.match(page, /og:image" content="https:\/\/lessismore-7e070.web.app\/logo.JPG"/);
  assert.match(page, /<main id="camp-spot-static">X<\/main>\s*<div id="root"><\/div>/);
  assert.match(page, /<style id="camp-spot-style">[\s\S]*\.cs-[\s\S]*<\/style>\s*<\/head>/);
});

test("템플릿: 배포본 index.html 의 홈 전용 구간만 지운다", () => {
  const source = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  const stripped = stripHomeOnly(source);

  const jsonLd = /<script type="application\/ld\+json">([\s\S]*?)<\/script>/.exec(source);
  const graph = JSON.parse(jsonLd[1])["@graph"];

  assert.deepEqual(graph.map((node) => node["@type"]), ["SoftwareApplication", "Organization"]);
  assert.doesNotMatch(jsonLd[1], /offers|price|aggregateRating/);
  assert.doesNotMatch(stripped, /ld\+json|home-only|SoftwareApplication/);
  assert.match(stripped, /<title>/);
  assert.match(stripped, /<div id="root"><\/div>/);
  // 표시가 없는 옛 템플릿은 그대로 둔다.
  assert.equal(stripHomeOnly("<head><title>a</title></head>"), "<head><title>a</title></head>");
});

// --- 사이트맵(§7) ---

test("사이트맵: 색인 0건이면 /와 정적 페이지만", () => {
  const xml = buildSitemapXml([]);

  assert.match(xml, /^<\?xml version="1.0" encoding="UTF-8"\?>/);
  assert.match(xml, /<loc>https:\/\/lessismore-7e070.web.app\/<\/loc>/);
  assert.equal((xml.match(/<url>/g) || []).length, 11);
  ["/en/", "/ja/", "/faq/", "/en/faq/", "/ja/faq/", "/lighterpack-alternative/",
    "/en/lighterpack-alternative/", "/ja/lighterpack-alternative/",
    "/en/gear-weight/", "/ja/gear-weight/"].forEach((path) => {
    assert.ok(xml.includes(`<loc>https://lessismore-7e070.web.app${path}</loc>`), path);
  });
});

test("사이트맵 색인: 페이지 파일 + 장비 파일, 카탈로그 읽기 실패면 짧게 캐시", () => {
  const xml = buildSitemapIndexXml(2);

  assert.match(xml, /<sitemapindex xmlns=/);
  assert.deepEqual(
      [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((match) => match[1]),
      ["sitemap-pages.xml", "sitemap-gear-1.xml", "sitemap-gear-2.xml"]
          .map((file) => `https://lessismore-7e070.web.app/${file}`),
  );

  const ok = buildSitemapIndexResponse(
      {generatedAt: "2026-12-24T19:30:00.000Z", products: [], brands: []});

  assert.match(ok.xml,
      /sitemap-gear-1\.xml<\/loc>\s*<lastmod>2026-12-24T19:30:00\.000Z<\/lastmod>/);
  assert.equal((ok.xml.match(/<lastmod>/g) || []).length, 1);
  assert.equal(ok.cacheControl, "public, max-age=600, s-maxage=3600");

  const failed = buildSitemapIndexResponse(null);

  assert.match(failed.xml, /sitemap-pages\.xml/);
  assert.doesNotMatch(failed.xml, /sitemap-gear/);
  assert.equal(failed.cacheControl, "public, max-age=60, s-maxage=60");
});

test("사이트맵: 목록·지역·상세와 lastmod", () => {
  const indexable = [
    {id: "c:1", data: makeSpot()},
    {id: "b", data: makeSpot({region: "전남광주", updatedAt: undefined})},
  ];
  const xml = buildSitemapXml(indexable);

  assert.equal((xml.match(/<url>/g) || []).length, 16);
  assert.match(xml, /<loc>https:\/\/lessismore-7e070.web.app\/camp-spots<\/loc>/);
  assert.match(xml, /\/camp-spots\/%EA%B0%95%EC%9B%90<\/loc>/);
  assert.match(xml, /\/camp-spots\/%EC%A0%84%EB%82%A8%EA%B4%91%EC%A3%BC<\/loc>/);
  assert.match(
      xml,
      /<loc>https:\/\/lessismore-7e070.web.app\/camp-share\/c%3A1<\/loc>\s*<lastmod>2026-11-30<\/lastmod>/,
  );
  assert.match(xml, /camp-share\/b<\/loc>\s*<\/url>/);
});

// --- 리뷰 반영 ---

const HTML_CACHE = "public, max-age=300, s-maxage=600";
const ERROR_CACHE = "public, max-age=60, s-maxage=60";

const NO_LIST = {relatedSpots: [], hasIndexableSpots: false, isFallback: false};

test("템플릿이 없을 때 404와 읽기 실패 문구를 나눈다", () => {
  const notFound = buildNotFoundResponse(null);

  assert.equal(notFound.status, 404);
  assert.match(notFound.html, /박지 정보를 찾을 수 없어요/);
  assert.match(notFound.html, /<meta name="robots" content="noindex, follow"/);
  assert.match(notFound.html, /G-NC0J0766BX/);

  const readError = buildReadErrorResponse(null);

  assert.equal(readError.status, 200);
  assert.match(readError.html, /잠시 후 다시 시도해 주세요/);
  assert.doesNotMatch(readError.html, /박지 정보를 찾을 수 없어요/);
  assert.match(readError.html, /<meta name="robots" content="noindex, follow"/);
});

test("템플릿이 있으면 404·읽기 실패 모두 템플릿 그대로 + noindex", () => {
  const notFound = buildNotFoundResponse(TEMPLATE);
  const readError = buildReadErrorResponse(TEMPLATE);

  [notFound, readError].forEach((response) => {
    assert.match(response.html, /<meta name="robots" content="noindex, follow" \/>/);
    assert.match(response.html, /<title>USELESS<\/title>/);
    assert.doesNotMatch(response.html, /camp-spot-static/);
  });
});

test("에러·폴백 응답은 60초 캐시", () => {
  assert.equal(buildNotFoundResponse(TEMPLATE).cacheControl, HTML_CACHE);
  assert.equal(buildNotFoundResponse(null).cacheControl, ERROR_CACHE);
  assert.equal(buildReadErrorResponse(TEMPLATE).cacheControl, ERROR_CACHE);
  assert.equal(buildReadErrorResponse(null).cacheControl, ERROR_CACHE);

  const meta = buildDetailMeta("a", makeSpot(), true);

  assert.equal(buildPageResponse(TEMPLATE, meta, "<main></main>").cacheControl,
      HTML_CACHE);
  assert.equal(buildPageResponse(null, meta, "<main></main>").cacheControl,
      ERROR_CACHE);
});

test("사이트맵 응답: 읽기 실패면 /와 정적 페이지만 + 60초 캐시", () => {
  const failed = buildSitemapResponse(null);

  assert.equal(failed.status, 200);
  assert.equal(failed.cacheControl, ERROR_CACHE);
  assert.equal((failed.xml.match(/<url>/g) || []).length, 11);

  assert.equal(
      buildSitemapResponse([]).cacheControl,
      "public, max-age=600, s-maxage=3600",
  );
});

test("상세 응답: 읽기 실패·없음·비활성·잘못된 id", () => {
  const base = {template: TEMPLATE, indexableSpots: [], config: ENABLED_CONFIG};

  const readError = buildDetailResponse({
    ...base,
    id: "a",
    spotResult: {spot: null, error: new Error("x")},
  });

  assert.equal(readError.status, 200);
  assert.equal(readError.cacheControl, ERROR_CACHE);

  [
    {id: "a", spotResult: {spot: null, error: null}},
    {id: "a", spotResult: {spot: makeSpot({status: "hidden"}), error: null}},
    {id: null, spotResult: {spot: null, error: null}},
  ].forEach((input) => {
    const response = buildDetailResponse({...base, ...input});

    assert.equal(response.status, 404);
    assert.match(response.html, /noindex, follow/);
  });
});

test("상세 응답: 목록 읽기만 실패하면 관련 섹션 생략", () => {
  const response = buildDetailResponse({
    template: TEMPLATE,
    id: "a",
    spotResult: {spot: makeSpot(), error: null},
    indexableSpots: null,
    config: ENABLED_CONFIG,
  });

  assert.equal(response.status, 200);
  assert.equal(response.cacheControl, HTML_CACHE);
  assert.match(response.html, /<h1[^>]*>선자령<\/h1>/);
  assert.doesNotMatch(response.html, /href="\/camp-spots/);
  assert.match(response.html, /<meta name="robots" content="index, follow" \/>/);
});

test("상세 응답: 템플릿이 없으면 스토어 링크 + 60초 캐시", () => {
  const response = buildDetailResponse({
    template: null,
    id: "a",
    spotResult: {spot: makeSpot(), error: null},
    indexableSpots: [],
    config: DEFAULT_CONFIG,
  });

  assert.equal(response.status, 200);
  assert.equal(response.cacheControl, ERROR_CACHE);
  assert.match(response.html, /ct=camp_share/);
  assert.doesNotMatch(response.html, /id="camp-spot-cta"/);
  assert.match(response.html, /noindex, follow/);
});

test("지역 비교는 앞뒤 공백을 뺀 값으로, 빈 지역은 관련 없음", () => {
  const indexable = [
    {id: "a", data: makeSpot({region: " 강원 ", name: "가"})},
    {id: "b", data: makeSpot({region: "강원", name: "나"})},
    {id: "c", data: makeSpot({region: "  ", name: "다"})},
    {id: "d", data: makeSpot({region: "", name: "라"})},
  ];

  assert.deepEqual(
      getRelatedSpots("b", makeSpot({region: "강원 "}), indexable)
          .map((spot) => spot.id),
      ["a"],
  );
  assert.deepEqual(getRelatedSpots("x", makeSpot({region: " "}), indexable), []);
  assert.deepEqual(getRelatedSpots("x", makeSpot({region: ""}), indexable), []);

  const listHtml = renderRegionListBody(indexable);

  assert.match(listHtml, />강원 \(2\)</);
  assert.equal((listHtml.match(/<li>/g) || []).length, 1);

  const regionHtml = renderRegionBody(" 강원", indexable);

  assert.match(regionHtml, /강원 백패킹 박지 2곳/);

  const xml = buildSitemapXml(indexable);

  assert.equal((xml.match(/\/camp-spots\//g) || []).length, 1);
  assert.match(xml, /\/camp-spots\/%EA%B0%95%EC%9B%90<\/loc>/);
});

test("지역 응답: 공백 정리·빈 지역·모르는 지역·읽기 실패", () => {
  const indexable = [{id: "a", data: makeSpot({region: " 강원 "})}];

  const ok = buildRegionResponse(TEMPLATE, "강원 ", indexable);

  assert.equal(ok.status, 200);
  assert.match(
      ok.html,
      /<link rel="canonical" href="https:\/\/lessismore-7e070.web.app\/camp-spots\/%EA%B0%95%EC%9B%90" \/>/,
  );
  assert.match(ok.html, /href="\/camp-spots">지역별 박지</);

  assert.equal(buildRegionResponse(TEMPLATE, " ", indexable).status, 404);
  assert.equal(buildRegionResponse(TEMPLATE, null, indexable).status, 404);
  assert.equal(buildRegionResponse(TEMPLATE, "경기", indexable).status, 404);
  assert.equal(buildRegionResponse(TEMPLATE, "강원", []).status, 404);

  const failed = buildRegionResponse(TEMPLATE, "강원", null);

  assert.equal(failed.status, 200);
  assert.equal(failed.cacheControl, ERROR_CACHE);
});

test("유형 라벨이 없으면 배지를 생략한다", () => {
  const html = renderDetailBody("a", makeSpot({type: "unknown"}), NO_LIST);

  assert.doesNotMatch(html, /cs-badge/);
  assert.match(renderDetailBody("a", makeSpot(), NO_LIST), /cs-badge/);
});

test("설명 자르기는 코드포인트 기준이다", () => {
  const emoji = "\u{1F600}";

  assert.equal(truncateDescription(emoji.repeat(150)), emoji.repeat(150));
  assert.equal(truncateDescription(emoji.repeat(200)), `${emoji.repeat(150)}…`);
});

test("문서 id 길이는 바이트로 잰다(1500바이트)", () => {
  // 한글 1자 = 3바이트
  assert.deepEqual(
      parseCampSpotPath(`/camp-share/${encodeURIComponent("가".repeat(500))}`),
      {kind: "detail", id: "가".repeat(500)},
  );
  assert.deepEqual(
      parseCampSpotPath(`/camp-share/${encodeURIComponent("가".repeat(501))}`),
      {kind: "detail", id: null},
  );
});

test("설정상 색인 대상이 없으면 목록을 읽지 않는다", () => {
  assert.equal(hasPossibleIndexableSpots(DEFAULT_CONFIG), false);
  assert.equal(hasPossibleIndexableSpots(ENABLED_CONFIG), true);
  assert.equal(
      hasPossibleIndexableSpots({...DEFAULT_CONFIG, includeIds: ["a"]}),
      true,
  );
});

test("캐시 로더: 진행 중 읽기를 공유하고 TTL 동안 재사용한다", async () => {
  let calls = 0;
  let time = 0;
  const loader = createCachedLoader({
    load: async () => {
      calls += 1;

      return `v${calls}`;
    },
    ttlMs: 100,
    now: () => time,
  });

  const [first, second] = await Promise.all([loader.get(), loader.get()]);

  assert.equal(calls, 1);
  assert.equal(first, "v1");
  assert.equal(second, "v1");

  time = 50;

  assert.equal(await loader.get(), "v1");
  assert.equal(calls, 1);

  time = 200;

  assert.equal(await loader.get(), "v2");
  assert.equal(calls, 2);
});

test("캐시 로더: 실패하면 공유를 비우고 묵은 값은 남긴다", async () => {
  let calls = 0;
  let time = 0;
  const loader = createCachedLoader({
    load: async () => {
      calls += 1;

      if (calls === 2 || calls === 3) {
        throw new Error("fail");
      }

      return `v${calls}`;
    },
    ttlMs: 100,
    now: () => time,
  });

  assert.equal(await loader.get(), "v1");

  time = 200;

  const results = await Promise.allSettled([loader.get(), loader.get()]);

  assert.equal(calls, 2);
  assert.deepEqual(results.map((result) => result.status), ["rejected", "rejected"]);
  assert.equal(loader.getStale(), "v1");

  await assert.rejects(loader.get());
  assert.equal(calls, 3);
  assert.equal(await loader.get(), "v4");
});

test("이름·설명의 $& $' 가 치환 패턴으로 해석되지 않는다", () => {
  const spot = makeSpot({name: "A$&B$'C", description: "설명 $& 끝 $' $`"});
  const page = injectPage(
      TEMPLATE,
      buildDetailMeta("a", spot, true),
      renderDetailBody("a", spot, NO_LIST),
  );

  assert.ok(page.includes("<title>A$&amp;B$&#39;C - 강원 노지 | USELESS</title>"));
  assert.ok(page.includes(
      "<meta name=\"description\" content=\"강원 평창군 노지. 설명 $&amp; 끝 $&#39; $`\" />",
  ));
  assert.ok(page.includes("<h1 class=\"cs-title\">A$&amp;B$&#39;C</h1>"));
  assert.ok(page.includes("설명 $&amp; 끝 $&#39; $`</p>"));
  assert.equal((page.match(/<div id="root"><\/div>/g) || []).length, 1);
});
