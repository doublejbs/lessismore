import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";

// 정적 페이지와 스펙을 대조한다. 배포 묶음 밖의 파일이라 테스트에서만 읽는다.
const readText = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

const PAGE = readText("../public/ja/gear-weight/index.html");
const SPEC = readText("../docs/landing/JapanGearWeightSpec.md");
const PAGE_URL = "https://lessismore-7e070.web.app/ja/gear-weight/";
const EXAMPLE_TOTALS = [2682, 3766];

const stripTags = (html) => html.replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
const normalizeName = (name) => name.replace(/\s+/g, "");
const parseNumber = (text) => Number(text.replace(/,/g, ""));

const readTables = () =>
  [...PAGE.matchAll(/<table[^>]*>([\s\S]*?)<\/table>/g)].map((match) => match[1]);

const readRows = (html) =>
  [...html.matchAll(/<tr>([\s\S]*?)<\/tr>/g)].map((match) => match[1]);

const readBodyRows = (table) =>
  readRows(/<tbody>([\s\S]*?)<\/tbody>/.exec(table)[1]);

const readCells = (row) =>
  [...row.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((match) => match[1]);

const readWeight = (html) => {
  const match = /([\d,]+)g$/.exec(stripTags(html));

  assert.ok(match, `무게가 없는 칸: ${html}`);

  return parseNumber(match[1]);
};

// 스펙 "공식 확인 값" 표: 제품 이름 → {종류, 무게}
const readOfficialWeights = () => {
  const section = SPEC.split("## 공식 확인 값")[1].split("\n## ")[0];
  const rows = [...section.matchAll(/^\| ([^|]+) \| ([^|]+) \| ([\d,]+) \|/gm)];

  return new Map(rows.map(([, kind, name, weight]) =>
    [normalizeName(name), {kind, weight: parseNumber(weight)}]));
};

const readProductRows = (table) => readBodyRows(table).map((row) => {
  const nameHtml = /<th scope="row">([\s\S]*?)<\/th>/.exec(row)[1];

  return {
    name: normalizeName(stripTags(nameHtml.replace(/<small>[\s\S]*?<\/small>/g, ""))),
    weight: readWeight(readCells(row).at(-1)),
  };
});

test("일본어 무게 페이지: JSON-LD 질문·답이 본문과 글자까지 같다", () => {
  const jsonLd = /<script type="application\/ld\+json">([\s\S]*?)<\/script>/.exec(PAGE);
  const [faq] = JSON.parse(jsonLd[1])["@graph"];
  const questions = faq.mainEntity.map((entry) => [entry.name, entry.acceptedAnswer.text]);
  const section = PAGE.split("<h2>よくある質問</h2>")[1].split("</section>")[0];
  const body = [...section.matchAll(/<h3>([^<]*)<\/h3><p>([^<]*)<\/p>/g)]
      .map((match) => [match[1], match[2]]);

  assert.equal(faq["@type"], "FAQPage");
  assert.equal(faq["@id"], `${PAGE_URL}#faq`);
  assert.equal(faq.url, PAGE_URL);
  assert.equal(body.length, 4);
  assert.deepEqual(questions, body);
});

test("일본어 무게 페이지: 예시 표의 합계가 행의 합과 같다", () => {
  const [example] = readTables();
  const rows = readBodyRows(example).map((row) => readCells(row).map(readWeight));
  const sums = EXAMPLE_TOTALS.map((_, index) =>
    rows.reduce((sum, row) => sum + row[index], 0));
  const totals = readCells(/<tfoot>([\s\S]*?)<\/tfoot>/.exec(example)[1]).map(readWeight);

  assert.equal(rows.length, 4);
  assert.deepEqual(sums, EXAMPLE_TOTALS);
  assert.deepEqual(totals, EXAMPLE_TOTALS);
});

test("일본어 무게 페이지: 제품 무게가 모두 스펙의 공식 확인 값과 같다", () => {
  const official = readOfficialWeights();
  const [example, ...tables] = readTables();
  const products = tables.map(readProductRows);

  assert.equal(tables.length, 5);
  products.forEach((rows) => {
    const weights = rows.map(({weight}) => weight);

    rows.forEach(({name, weight}) =>
      assert.equal(official.get(name)?.weight, weight, name));
    assert.deepEqual(weights, [...weights].sort((a, b) => a - b));
  });
  // 스펙의 제품이 빠짐없이 한 번씩 나온다.
  assert.deepEqual(
      products.flat().map(({name}) => name).sort(),
      [...official.keys()].sort(),
  );

  // 예시 표는 사이즈를 괄호로 적으므로 이름은 앞부분으로 찾는다.
  readBodyRows(example).flatMap(readCells).forEach((cell) => {
    const name = normalizeName(stripTags(cell.replace(/<span class="weight">[\s\S]*$/, "")))
        .replace(/（.*）$/, "");
    const weight = readWeight(cell);

    assert.ok([...official].some(([key, value]) =>
      key.startsWith(name) && value.weight === weight), `${name} ${weight}`);
  });
});

test("일본어 무게 페이지: canonical 은 자기 자신이고 다른 언어판 표시가 없다", () => {
  assert.deepEqual(
      [...PAGE.matchAll(/<link rel="canonical" href="([^"]+)"/g)].map((match) => match[1]),
      [PAGE_URL],
  );
  assert.ok(PAGE.includes(`<meta property="og:url" content="${PAGE_URL}" />`));
  assert.doesNotMatch(PAGE, /hreflang|og:locale:alternate/);
});

test("일본어 무게 페이지: 중앙값을 평균이라고 쓰지 않는다", () => {
  assert.equal(PAGE.split("平均ではありません").length, 2);
  assert.doesNotMatch(PAGE.replace("平均ではありません", ""), /平均/);
});

test("일본어 무게 페이지: 온도·용량·길이가 스펙의 조건과 같다", () => {
  const section = SPEC.split("## 공식 확인 값")[1].split("\n## ")[0];
  const conditions = new Map(
      [...section.matchAll(/^\| [^|]+ \| ([^|]+) \| [\d,]+ \| ([^|]+) \|/gm)]
          .map(([, name, condition]) => [normalizeName(name), condition]));
  const [, , , sleepingBags, packs, mats] = readTables();
  const readConditionRows = (table) => readBodyRows(table).map((row) => ({
    name: readProductRows(`<tbody><tr>${row}</tr></tbody>`)[0].name,
    shown: stripTags(readCells(row)[0]),
  }));
  const readTemperatures = (text) => text.match(/-?\d+(?=℃)/g);

  assert.equal(readBodyRows(sleepingBags).length, 8);
  readConditionRows(sleepingBags).forEach(({name, shown}) => {
    assert.ok(readTemperatures(shown), name);
    assert.deepEqual(readTemperatures(shown), readTemperatures(conditions.get(name)), name);
  });
  [...readConditionRows(packs), ...readConditionRows(mats)].forEach(({name, shown}) => {
    const [size] = /[\d〜+]+(?:L|cm)/.exec(shown);

    assert.ok(conditions.get(name).split(/[ ,]+/).includes(size), `${name} ${size}`);
  });
});

test("일본어 무게 페이지: 문장 속 숫자가 표·집계와 같다", () => {
  const official = readOfficialWeights();
  const toKg = (weight) => `約${(weight / 1000).toFixed(1)}kg`;
  const lead = /<p class="lead">([^<]*)<\/p>/.exec(PAGE)[1];
  const description = /<meta name="description" content="([^"]*)"/.exec(PAGE)[1];
  const solo = readProductRows(readTables()[1]).map(({weight}) => weight);
  const range = [Math.min(...solo), Math.max(...solo)]
      .map((weight) => `${weight.toLocaleString("en-US")}g`).join("から");
  const stats = SPEC.split("## 집계")[1].split("\n## ")[0];
  const readStat = (kind) => {
    const [, median, count] =
      new RegExp(`\\| ${kind} \\| [\\d,]+ \\| ([\\d,]+) \\| [\\d,]+ \\| (\\d+) \\|`).exec(stats);

    return {median: parseNumber(median), count};
  };
  const tent = readStat("2인용 텐트");
  const bag = readStat("침낭");
  const mat = readStat("매트");

  EXAMPLE_TOTALS.forEach((total) => {
    assert.ok(lead.includes(toKg(total)), lead);
    assert.ok(description.includes(toKg(total)), description);
  });
  assert.equal(PAGE.split(range).length, 3);
  assert.ok(PAGE.includes(`2人用テント${tent.count}製品の中央値は${toKg(tent.median)}です`));
  assert.ok(PAGE.includes(`寝袋${bag.count}製品の中央値は${toKg(bag.median)}です`));
  assert.ok(PAGE.includes(
      `マット${mat.count}製品の中央値は約${Math.round(mat.median / 10) * 10}gです`));
  assert.ok(PAGE.includes("エアプラス 280が-1℃、450が-7℃です"));
  assert.equal(official.size, 30);
});
