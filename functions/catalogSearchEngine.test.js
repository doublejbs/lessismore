import {test} from "node:test";
import assert from "node:assert/strict";

import {
  NumericFilter,
  SearchSort,
  createGearIndex,
  createPostIndex,
  getPluralForms,
  getTypoCount,
  searchGears,
  searchPosts,
  splitWords,
} from "./catalogSearchEngine.js";

const gear = (id, company, companyKorean, name, nameKorean, rest = {}) =>
  ({id, company, companyKorean, name, nameKorean, category: "etc", weight: 100, ...rest});

const GEARS = [
  gear("chair", "Helinox", "헬리녹스", "Chair One (re)", "체어원 (re)", {color: "Black", colorKorean: "블랙", count: 4}),
  gear("chair-xl", "Helinox", "헬리녹스", "Chair One XL", "체어원 엑스라지", {color: "Blue"}),
  gear("fillo", "nemo", "니모", "Fillo Elite", "필로 엘리트"),
  gear("tensor", "NEMO", "니모", "Tensor™ Regular", "텐서 레귤러", {count: 30}),
  gear("lunar", "six-moon-designs", "식스문디자인", "Lunar Solo Tent", "루나 솔로 텐트", {category: "tent", weight: 740}),
  gear("moon", "Big Six", "빅식스", "Moon Designs Tent", "문 텐트", {category: "tent", weight: 0}),
  gear("cot", "Helinox", "헬리녹스", "Cot One", "코트원"),
  gear("cotton", "Fjallraven", "피엘라벤", "Övik Cotton Socks", "오빅 코튼 양말"),
  gear("westen", "Westen Mountaineering", "웨스턴마운티니어링", "VersaLite", "버사라이트"),
  gear("western", "western-mountaineering", "웨스턴마운티니어링", "AlpinLite", "알핀라이트"),
  gear("cruiser", "montbell", "몽벨", "Storm Cruiser", "스톰 크루저", {nameJapanese: "ストームクルーザー ジャケット"}),
  gear("busker", "Zero", "제로", "Circus Bag", "서커스 가방"),
  gear("altra", "Altra", "알트라", "Olympus", "올림푸스"),
  gear("ultra", "Zero", "제로", "Ultra Pole", "울트라 폴"),
];
const index = createGearIndex([...GEARS].reverse());

const search = (query, options = {}, target = index) =>
  searchGears(target, {query, page: 0, hitsPerPage: 100, ...options});
const find = (query, options, target) =>
  search(query, options, target).hits.map(({objectID}) => objectID);
const EXACT = {
  queryType: "prefixNone", minWordSizefor1Typo: 7, minWordSizefor2Typos: 9, ignorePlurals: ["en"],
};
const PHRASE = {advancedSyntax: true, advancedSyntaxFeatures: ["exactPhrase"]};

test("글자 맞추기: 전각·대소문자·™·작은따옴표·악센트 차이를 없앤다", () => {
  assert.deepEqual(splitWords("ＮＥＭＯ Tensor™ Arc'teryx Men’s X-Lite 1.5P"),
      ["nemo", "tensor", "arcteryx", "mens", "x", "lite", "1", "5p"]);
  assert.deepEqual(splitWords("Övik ガイド ｶﾞｲﾄﾞ"), ["ovik", "ガイド", "ガイド"]);
  assert.deepEqual(splitWords("체어원"), ["체어원"]);
  assert.deepEqual(splitWords(undefined), []);
});

test("1단계: 모든 말이 들어 있는 장비, 띄어쓰기를 없앤 글자에서도 찾는다", () => {
  assert.deepEqual(find("니모 텐서"), ["tensor"]);
  assert.deepEqual(find("체어원re"), ["chair"]);
  assert.deepEqual(find("필로엘리트"), ["fillo"]);
  assert.deepEqual(find("어원"), ["chair", "chair-xl"]);
  assert.deepEqual(find("헬리녹스 블랙"), ["chair"]);
  assert.deepEqual(find("ストームクルーザー"), ["cruiser"]);
  assert.deepEqual(find("크루저 없는말"), []);
});

test("2단계: 띄어쓰기를 모두 없애고 찾는다", () => {
  assert.deepEqual(find("서 커스 가방"), ["busker"]);
  assert.deepEqual(find("체 어 원re"), ["chair"]);
  assert.deepEqual(find("fil loel ite"), ["fillo"]);
});

test("3단계: 오타는 4자부터 1자, 8자부터 2자이고 온전한 단어로만 고친다", () => {
  assert.deepEqual(find("tensr"), ["tensor"]);
  assert.deepEqual(find("tesnor"), ["tensor"]);
  assert.deepEqual(find("tnesr"), []);
  assert.deepEqual(find("mountainering"), ["westen", "western"]);
  assert.deepEqual(find("montaineerin"), ["westen", "western"]);
  // 3자 이하는 고치지 않는다. `로커스` 가 `서커스` 에 걸리지 않는다.
  assert.deepEqual(find("로커스"), []);
  // `텐서레귤` 처럼 이름의 일부인 고친 말은 쓰지 않는다.
  assert.deepEqual(find("cruisr jack"), []);
  // 맞는 장비가 있으면 오타를 찾지 않는다.
  assert.deepEqual(find("altra"), ["altra"]);
  assert.deepEqual(find("altra", {minWordSizefor1Typo: 7}), ["altra"]);
  assert.deepEqual(find("tensr", {minWordSizefor1Typo: 7}), []);
});

test("오타 횟수: 넣기·빼기·바꾸기·뒤바꾸기, 한도를 넘으면 한도 + 1", () => {
  assert.equal(getTypoCount("tensor", "tensor", 2), 0);
  assert.equal(getTypoCount("tesnor", "tensor", 2), 1);
  assert.equal(getTypoCount("tenor", "tensor", 2), 1);
  assert.equal(getTypoCount("tentors", "tensor", 2), 2);
  assert.equal(getTypoCount("abcdef", "uvwxyz", 2), 3);
  assert.equal(getTypoCount("ab", "abcdef", 2), 3);
});

test("prefixNone: 온전한 단어만 찾고, 영어 복수형은 같은 말로 본다", () => {
  assert.deepEqual(find("cot", EXACT), ["cot"]);
  assert.deepEqual(find("cot"), ["cot", "cotton"]);
  assert.deepEqual(find("chairone", EXACT), []);
  assert.deepEqual(find("sock", EXACT), ["cotton"]);
  assert.deepEqual(find("poles", EXACT), ["ultra"]);
  assert.deepEqual(find("sock", {...EXACT, ignorePlurals: false}), []);
  assert.deepEqual(find("altra", EXACT), ["altra"]);
  // 온전한 단어만 찾을 때 긴 말은 다른 표기도 함께 나온다.
  assert.deepEqual(find("olympuss", EXACT), ["altra"]);
  assert.deepEqual(getPluralForms("batteries").includes("battery"), true);
  assert.deepEqual(getPluralForms("knife").includes("knives"), true);
  assert.deepEqual(getPluralForms("glass").includes("glas"), false);
  assert.deepEqual(getPluralForms("box").includes("boxes"), true);
});

test("표기가 갈린 브랜드는 정식 이름으로 함께 찾는다", () => {
  assert.deepEqual(find("western mountaineering").sort(), ["westen", "western"]);
  assert.deepEqual(find("western", EXACT).sort(), ["westen", "western"]);
});

test("exactPhrase: 따옴표 안은 한 칸에 이어진 단어 그대로다", () => {
  assert.deepEqual(find("\"six moon designs\" tent", PHRASE), ["lunar"]);
  assert.deepEqual(find("\"six moon\"", PHRASE), ["lunar"]);
  assert.deepEqual(find("\"six moo\"", PHRASE), []);
  assert.deepEqual(find("\"cot\"", PHRASE), ["cot"]);
  // 구문을 켜지 않으면 따옴표는 없는 것과 같다.
  assert.deepEqual(find("\"six moon designs\" tent").sort(), ["lunar", "moon"]);
  // 닫지 않은 따옴표도 그냥 말이다.
  assert.deepEqual(find("\"six moon tent", PHRASE).sort(), ["lunar", "moon"]);
  assert.deepEqual(find("\"\"", PHRASE), []);
});

test("optionalWords: 없어도 남고, 있으면 앞에 온다. 모두 선택어면 하나는 맞아야 한다", () => {
  assert.deepEqual(find("헬리녹스 xl", {optionalWords: ["xl"]}), ["chair-xl", "chair", "cot"]);
  assert.deepEqual(find("one blue", {optionalWords: ["one", "blue"]})[0], "chair-xl");
  assert.deepEqual(find("없는말 zzz", {optionalWords: ["없는말", "zzz"]}), []);
  // 낱말이 여럿인 값과 따옴표로 묶은 값.
  assert.deepEqual(find("fillo elite nothing-here", {optionalWords: ["nothing-here"]}), ["fillo"]);
  assert.deepEqual(find("\"big agnes\" lunar", {...PHRASE, optionalWords: ["\"big agnes\""]}), ["lunar"]);
});

test("removeWordsIfNoResults: 0건이면 맨 뒤 묶음부터 빼고 뺀 말을 알려 준다", () => {
  const remove = {removeWordsIfNoResults: "lastWords"};
  const similar = search(" 니모  텐서 알파인 쉘터 ", remove);

  assert.deepEqual(similar.hits.map(({objectID}) => objectID), ["tensor"]);
  assert.equal(similar.queryAfterRemoval, "니모  텐서 <em>알파인 쉘터</em>");
  assert.equal(search("니모 텐서", remove).queryAfterRemoval, undefined);
  assert.equal(search("니모 텐서 알파인").nbHits, 0);
  // 오타 단계에서 찾으면 빼지 않는다.
  assert.equal(search("nemo tensr", remove).queryAfterRemoval, undefined);

  // 없어도 되는 말은 빼도 결과가 같으므로 꼭 있어야 하는 말까지 뺀다.
  assert.equal(search("니모 텐서 알파인 쉘터", {...remove, optionalWords: ["쉘터"]}).queryAfterRemoval,
      "니모 텐서 <em>알파인 쉘터</em>");

  const none = search("없는말 니모", remove);

  assert.equal(none.nbHits, 0);
  assert.equal(none.queryAfterRemoval, undefined);
  // 따옴표 구절은 한 말이다.
  assert.equal(search("lunar \"no such words\"", {...PHRASE, ...remove}).queryAfterRemoval,
      "lunar <em>\"no such words\"</em>");
});

test("순위: 온전한 단어 > 앞부분 > 중간, 그다음 브랜드·보유 수·무게·이름 길이", () => {
  const rank = (query, gears) => find(query, {}, createGearIndex(gears));
  const plain = (id, name, rest) => gear(id, "brand", "브랜드", name, "", rest);

  assert.deepEqual(rank("lite", [
    plain("a", "Ultralite"), plain("b", "Liters"), plain("c", "Lite")]), ["c", "b", "a"]);
  assert.deepEqual(rank("lite", [
    plain("a", "Lite"), gear("b", "liteway", "라이트웨이", "Lite", "")]), ["b", "a"]);
  assert.deepEqual(rank("lite", [
    plain("a", "Lite"), plain("b", "Lite", {count: 10})]), ["b", "a"]);
  assert.deepEqual(rank("lite", [
    plain("a", "Lite", {weight: 0}), plain("b", "Lite")]), ["b", "a"]);
  assert.deepEqual(rank("lite", [
    plain("a", "Lite With Many More Words"), plain("b", "Lite")]), ["b", "a"]);
  // 색이 같은 것보다 이름이 같은 것이 먼저다.
  assert.deepEqual(rank("black", [
    plain("a", "Chair", {color: "Black"}), plain("b", "Black Chair")]), ["b", "a"]);
  // 모두 같으면 id 순이고 입력 순서와 무관하다.
  assert.deepEqual(rank("lite", [plain("b", "Lite"), plain("a", "Lite")]), ["a", "b"]);
});

test("둘러보기: 빈 검색어는 전부를 정렬하고, 값이 없는 장비는 뒤에 둔다", () => {
  const target = createGearIndex([
    gear("a", "x", "", "A", "", {weight: 0, createDate: 3}),
    gear("b", "x", "", "B", "", {weight: 20, createDate: 1, count: 5}),
    gear("c", "x", "", "C", "", {weight: 10, createDate: 1}),
    gear("d", "x", "", "D", "", {weight: undefined}),
  ]);
  const sort = (value, options) => find("", {sort: value, ...options}, target);

  assert.deepEqual(find("  ", {}, target), ["b", "a", "c", "d"]);
  assert.deepEqual(sort(SearchSort.POPULAR), ["b", "a", "c", "d"]);
  assert.deepEqual(sort(SearchSort.LATEST), ["a", "b", "c", "d"]);
  assert.deepEqual(sort(SearchSort.WEIGHT_ASC), ["a", "c", "b", "d"]);
  assert.deepEqual(sort(SearchSort.WEIGHT_DESC), ["b", "c", "a", "d"]);
  assert.deepEqual(sort(SearchSort.WEIGHT_ASC, {numericFilters: [NumericFilter.MEASURED]}), ["c", "b"]);
  assert.deepEqual(sort(SearchSort.WEIGHT_ASC, {numericFilters: [NumericFilter.UNMEASURED]}), ["a"]);
  // 검색어가 있어도 정렬을 지킨다.
  assert.deepEqual(find("x", {sort: SearchSort.WEIGHT_DESC}, target), ["b", "c", "a", "d"]);
});

test("글자가 없는 검색어는 0건이다", () => {
  assert.equal(search("😘😘").nbHits, 0);
  assert.equal(search("...").nbPages, 0);
});

test("필터: 안쪽은 OR, 바깥은 AND, 대소문자를 가리지 않는다", () => {
  assert.deepEqual(find("", {facetFilters: [["companyKorean:니모", "company:니모"]]}), ["tensor", "fillo"]);
  assert.deepEqual(find("", {facetFilters: [["company:Nemo", "company:altra"]]}), ["tensor", "altra", "fillo"]);
  assert.deepEqual(find("텐트", {facetFilters: [["category:tent"], ["company:six-moon-designs"]]}), ["lunar"]);
  assert.deepEqual(find("", {facetFilters: [["category:none"]]}), []);
  assert.equal(search("", {facetFilters: [[]]}).nbHits, GEARS.length);
  // 필터 안에서 0건이면 다음 단계로 간다.
  assert.deepEqual(find("altra", {facetFilters: [["company:zero"]]}), ["ultra"]);
});

test("쪽: 1,000건까지만 넘기고 전체 수는 그대로 준다. 쪽이 겹치지 않는다", () => {
  const many = createGearIndex(Array.from({length: 1234}, (_, order) =>
    gear(`g${order}`, "x", "", "Item", "", {count: order % 7})));
  const getPage = (page, hitsPerPage = 100) => search("item", {page, hitsPerPage}, many);
  const ids = Array.from({length: 10}, (_, page) => getPage(page).hits).flat();

  assert.equal(new Set(ids.map(({objectID}) => objectID)).size, 1000);
  assert.equal(getPage(0).nbHits, 1234);
  assert.equal(getPage(0).nbPages, 10);
  assert.deepEqual(getPage(10), {hits: [], nbHits: 1234, page: 10, nbPages: 10, hitsPerPage: 100});
  assert.equal(getPage(33, 30).hits.length, 10);
  assert.deepEqual(getPage(0, 0), {hits: [], nbHits: 1234, page: 0, nbPages: 0, hitsPerPage: 0});
});

test("결과: 가진 값만 주고 보유 수는 내보내지 않는다", () => {
  assert.deepEqual(search("체어원re").hits, [{
    objectID: "chair", company: "Helinox", companyKorean: "헬리녹스", name: "Chair One (re)",
    nameKorean: "체어원 (re)", category: "etc", weight: 100, color: "Black", colorKorean: "블랙",
  }]);
});

test("아주 많은 말은 앞의 50개만 본다", () => {
  const query = `${Array.from({length: 50}, () => "체어원").join(" ")} 없는말`;

  assert.equal(search(query).nbHits, 2);
});

test("게시글: 제목 > 본문 > 작성자 순이고 같으면 최신순이다", () => {
  const posts = createPostIndex([
    {id: "author", title: "안녕하세요", body: "반갑습니다", authorName: "텐트왕"},
    {id: "body", title: "질문", body: "가벼운 텐트 추천", authorName: "a"},
    {id: "title-new", title: "텐트 후기", body: "", authorName: "b"},
    {id: "title-old", title: "텐트 후기", body: "", authorName: "c"},
    {id: "other", title: "침낭", body: "Montbell down hugger"},
  ]);
  const findPosts = (query) =>
    searchPosts(posts, {query, page: 0, hitsPerPage: 20}).hits;

  assert.deepEqual(findPosts("텐트"),
      ["title-new", "title-old", "body", "author"].map((objectID) => ({objectID})));
  assert.deepEqual(findPosts("침낭 montbel"), [{objectID: "other"}]);
  assert.deepEqual(findPosts("montbelk"), [{objectID: "other"}]);
  assert.deepEqual(findPosts("텐트후기").length, 2);
  assert.equal(findPosts("").length, 5);
  assert.deepEqual(searchPosts(createPostIndex([]), {query: "텐트", page: 0, hitsPerPage: 20}),
      {hits: [], nbHits: 0, page: 0, nbPages: 0, hitsPerPage: 20});
});
