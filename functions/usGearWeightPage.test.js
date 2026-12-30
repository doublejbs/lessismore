import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";

// 정적 페이지와 스펙을 대조한다. 배포 묶음 밖의 파일이라 테스트에서만 읽는다.
const readText = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

const PAGE = readText("../public/en/gear-weight/index.html");
const SPEC = readText("../docs/landing/UsGearWeightSpec.md");
const LLMS = readText("../public/llms.txt");
const PAGE_URL = "https://lessismore-7e070.web.app/en/gear-weight/";
const OUNCES_PER_POUND = 16;
const EXAMPLE_TOTALS = [
  {pounds: "6 lb 1.3 oz", metric: "2.8 kg"},
  {pounds: "8 lb 7 oz", metric: "3.8 kg"},
];

const stripTags = (html) => html.replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
const decode = (html) => html.replace(/&amp;/g, "&").replace(/&quot;/g, "\"");
const readTables = () =>
  [...PAGE.matchAll(/<table[^>]*>([\s\S]*?)<\/table>/g)].map((match) => match[1]);
const readBodyRows = (table) =>
  [.../<tbody>([\s\S]*?)<\/tbody>/.exec(table)[1].matchAll(/<tr>([\s\S]*?)<\/tr>/g)]
      .map((match) => match[1]);
const readCells = (row) =>
  [...row.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((match) => match[1]);

// "1 lb 10.2 oz"·"26.2 oz"·"2 lb" → 온스. 소수 오차를 없애려 100분의 1온스로 맞춘다.
const parseOunces = (text) => {
  const match = /^(?:(\d+) lb)?(?: ?([\d.]+) oz)?$/.exec(text.trim());

  assert.ok(match && text.trim(), `읽지 못한 무게: ${text}`);

  const ounces = Number(match[1] || 0) * OUNCES_PER_POUND + Number(match[2] || 0);

  return Math.round(ounces * 100) / 100;
};

// 16 oz 미만은 oz, 그 이상은 lb oz(온스가 0이면 lb만).
const formatPounds = (ounces) => {
  const pounds = Math.floor(ounces / OUNCES_PER_POUND);
  const rest = Math.round((ounces - pounds * OUNCES_PER_POUND) * 100) / 100;

  return [pounds && `${pounds} lb`, rest && `${rest} oz`].filter(Boolean).join(" ");
};

const parseGrams = (metric) => {
  const [, value, unit] = /^([\d.,]+) (k?g)$/.exec(metric);

  return Number(value.replace(/,/g, "")) * (unit === "kg" ? 1000 : 1);
};

const readWeight = (html) => {
  const match = /([^<>]+?) <small>([^<]+)<\/small>(?:<\/span>)?$/.exec(html.trim());

  assert.ok(match, `무게가 없는 칸: ${html}`);

  return {pounds: match[1], metric: match[2]};
};

// 스펙 "공식 확인 값" 표: 제품 이름 → {종류, 온스, 표기한 g/kg, 조건}
const readOfficial = () => {
  const section = SPEC.split("## 공식 확인 값")[1];
  const rows = [...section.matchAll(
      /^\| ([^|]+) \| ([^|]+) \| ([^|/]*oz|[^|/]*lb) \/ ([^|]+) \| ([^|]+) \|/gm)];

  return new Map(rows.map(([, kind, name, pounds, metric, condition]) =>
    [name, {kind, ounces: parseOunces(pounds), metric, condition}]));
};

const readProductRows = (table) => readBodyRows(table).map((row) => {
  const nameHtml = /<th scope="row">([\s\S]*?)<\/th>/.exec(row)[1];
  const cells = readCells(row);

  return {
    name: stripTags(nameHtml.replace(/<small>[\s\S]*?<\/small>/g, ""))
        .replace("Hyperlite Mountain Gear", "HMG"),
    note: stripTags((/<small>([\s\S]*?)<\/small>/.exec(nameHtml) || ["", ""])[1]),
    shown: cells.length > 1 ? stripTags(cells[0]) : "",
    ...readWeight(cells.at(-1)),
  };
});

test("영어 무게 페이지: JSON-LD 질문·답이 본문·스펙과 글자까지 같다", () => {
  const jsonLd = /<script type="application\/ld\+json">([\s\S]*?)<\/script>/.exec(PAGE);
  const [faq] = JSON.parse(jsonLd[1])["@graph"];
  const questions = faq.mainEntity.map((entry) => [entry.name, entry.acceptedAnswer.text]);
  const section = PAGE.split("<h2>Frequently asked questions</h2>")[1].split("</section>")[0];
  const body = [...section.matchAll(/<h3>([^<]*)<\/h3><p>([\s\S]*?)<\/p>/g)]
      .map((match) => [decode(match[1]), decode(stripTags(match[2]))]);
  const spec = [...SPEC.matchAll(/^\d\. `([^`]+)` — `([^`]+)`$/gm)]
      .map((match) => [match[1], match[2]]);

  assert.equal(faq["@type"], "FAQPage");
  assert.equal(faq["@id"], `${PAGE_URL}#faq`);
  assert.equal(faq.url, PAGE_URL);
  assert.equal(body.length, 4);
  assert.deepEqual(questions, body);
  assert.deepEqual(body, spec);
});

test("영어 무게 페이지: 스펙의 문안이 글자 그대로 있다", () => {
  const section = SPEC.split("## 문안")[1].split("\n## ")[0];
  const text = decode(`${stripTags(PAGE)} ${PAGE}`);
  const sentences = [
    ...section.matchAll(/^(?:문장|- (?:title|h1|lead|description)): `([^`]+)`$/gm),
    ...section.matchAll(/^(?:- |\d\. )`([^`]+)`$/gm),
    ...section.matchAll(/^### h2 `([^`]+)`$/gm),
  ].map((match) => match[1]);

  assert.ok(sentences.length >= 26, String(sentences.length));
  sentences.forEach((sentence) => assert.ok(text.includes(sentence), sentence));
});

test("영어 무게 페이지: 제품이 빠짐없이 한 번씩 나오고 oz·g이 모두 스펙과 같다", () => {
  const official = readOfficial();
  const tables = readTables().slice(1).map(readProductRows);

  assert.equal(official.size, 29);
  assert.equal(tables.length, 5);
  assert.deepEqual(
      tables.flat().map(({name}) => name).sort(),
      [...official.keys()].sort(),
  );

  ["1P", "2P", "침낭", "배낭", "매트"].forEach((kind, index) =>
    tables[index].forEach(({name, pounds, metric}) => {
      const expected = official.get(name);

      assert.equal(expected.kind, kind, name);
      assert.equal(pounds, formatPounds(expected.ounces), name);
      assert.equal(metric, expected.metric, name);
      // 두 단위가 같은 무게인지 따로 확인한다. Z Lite Sol 은 제조사가 0.41 kg 으로 반올림해 차이가 크다.
      const tolerance = name.includes("Z Lite Sol") ? 0.04 : 0.015;

      assert.ok(Math.abs(parseGrams(metric) / (expected.ounces * 28.3495) - 1) < tolerance, name);
    }));
});

test("영어 무게 페이지: 표가 가벼운 순이다(같으면 g 순)", () => {
  readTables().slice(1).map(readProductRows).forEach((rows) => {
    const weights = rows.map(({pounds, metric}) => [parseOunces(pounds), parseGrams(metric)]);

    assert.deepEqual(weights, [...weights].sort((a, b) => a[0] - b[0] || a[1] - b[1]));
  });
});

test("영어 무게 페이지: 예시 표의 제품이 스펙과 같고 합계가 온스의 합이다", () => {
  const official = readOfficial();
  const [example] = readTables();
  const rows = readBodyRows(example).map(readCells);
  const totals = readCells(/<tfoot>([\s\S]*?)<\/tfoot>/.exec(example)[1]).map(readWeight);
  const spec = SPEC.split("## 예시 두 벌")[1].split("\n## ")[0];
  const specRows = [...spec.matchAll(/^\| (?:Pack|Tent|Bag|Pad) \| ([^|]+) \| ([^|]+) \|$/gm)];

  assert.equal(rows.length, 4);
  assert.equal(specRows.length, 4);
  rows.forEach((cells, rowIndex) => cells.forEach((cell, column) => {
    const name = stripTags(cell.split("<span")[0]);
    const {pounds, metric} = readWeight(cell);
    const specCell = specRows[rowIndex][column + 1];

    assert.ok(specCell.startsWith(`${name} `), name);
    assert.equal(parseOunces(specCell.slice(name.length)), parseOunces(pounds), name);
    assert.ok([...official].some(([key, value]) =>
      key.startsWith(name.replace(/ \(.*\)$/, "")) &&
      pounds === formatPounds(value.ounces) && metric === value.metric), name);
  }));

  EXAMPLE_TOTALS.forEach((total, column) => {
    const sum = rows.reduce((acc, cells) =>
      acc + parseOunces(readWeight(cells[column]).pounds), 0);

    assert.equal(formatPounds(sum), total.pounds);
    assert.equal(`${(sum * 28.3495 / 1000).toFixed(1)} kg`, total.metric);
    assert.deepEqual(totals[column], total);
  });
});

test("영어 무게 페이지: 온도·용량·R값·트레킹 폴 표시가 스펙의 조건과 같다", () => {
  const official = readOfficial();
  const [solo, duo, bags, packs, pads] = readTables().slice(1).map(readProductRows);

  [...solo, ...duo].forEach(({name, note}) => {
    const {condition} = official.get(name);

    assert.equal(note.includes("Trekking poles required"),
        condition.includes("트레킹 폴 필요"), name);
    assert.equal(note === "Minimum weight", condition === "minimum", name);
    assert.equal(note === "Trail weight", condition === "trail", name);
  });
  bags.forEach(({name, shown}) => {
    assert.match(shown, /^\d+°F$/, name);
    assert.match(name, new RegExp(`${parseInt(shown, 10)}(?:°F)?$`));
  });
  assert.deepEqual(packs.map(({shown}) => shown), ["60 L", "55 L", "55 L", "60 L", "68 L", "55 L"]);
  packs.forEach(({name, shown}) => {
    const volume = shown.replace(" L", "");

    assert.ok(name.includes(volume) || official.get(name).condition.includes(`${volume}L`), name);
  });
  pads.forEach(({name, shown, note}) => {
    const {condition} = official.get(name);
    const expected = condition.replace(", minimum weight", "")
        .replace("에어", "Air").replace("폼", "Foam").replace(/\.0$/, "");

    assert.equal(shown, expected, name);
    assert.equal(note, condition.includes("minimum weight") ? "Minimum weight" : "", name);
  });
});

test("영어 무게 페이지: 문장 속 범위가 표의 최소·최대와 같다", () => {
  const [solo, duo, , packs] = readTables().slice(1).map(readProductRows);
  const readRange = (rows) => `${rows[0].pounds} to ${rows.at(-1).pounds}`;
  const text = stripTags(PAGE);

  assert.ok(text.includes(`one-person tents on this page weigh ${readRange(solo)}`));
  assert.ok(text.includes(`two-person tents weigh ${readRange(duo)}`));
  assert.ok(text.includes(`packs on this page weigh ${readRange(packs)} empty`));
  assert.ok(LLMS.includes(`One-person tents listed on the page: ${readRange(solo)}.`));
  assert.ok(LLMS.includes(`Two-person tents: ${readRange(duo)}.`));
});

test("영어 무게 페이지: 브랜드 링크는 공개 페이지가 있는 브랜드에만 있다", () => {
  const brands = {
    "Durston": "durston-gear",
    "NEMO": "nemo",
    "Big Agnes": "big-agnes",
    "Zpacks": "zpacks",
    "Gossamer Gear": "gossamer-gear",
    "MSR": "msr",
    "Sea to Summit": "sea-to-summit",
    "Western Mountaineering": "western-mountaineering",
    "Hyperlite Mountain Gear": "hmg",
    "ULA": "ula",
    "Therm-a-Rest": "thermarest",
    "Feathered Friends": "feathered-friends",
  };

  readTables().slice(1).flatMap(readBodyRows).forEach((row) => {
    const link = /<th scope="row"><a href="\/en\/gear\/brand\/([^"]+)">([^<]+)<\/a>/.exec(row);

    if (!link) {
      assert.match(row, /<th scope="row">Kelty /);

      return;
    }

    assert.equal(brands[link[2]], link[1]);
  });
});

test("영어 무게 페이지: canonical 은 자기 자신이고 다른 언어판 표시가 없다", () => {
  assert.deepEqual(
      [...PAGE.matchAll(/<link rel="canonical" href="([^"]+)"/g)].map((match) => match[1]),
      [PAGE_URL],
  );
  assert.ok(PAGE.includes(`<meta property="og:url" content="${PAGE_URL}" />`));
  assert.ok(PAGE.includes("<meta property=\"og:locale\" content=\"en_US\" />"));
  assert.doesNotMatch(PAGE, /hreflang|og:locale:alternate/);
});

test("영어 무게 페이지: average 는 평균이 아니라고 밝히는 한 곳에만 쓴다", () => {
  assert.equal((PAGE.match(/average/gi) || []).length, 1);
  assert.ok(PAGE.includes("so it is not an average of the US market."));
});

test("영어 무게 페이지: 스토어 링크 두 곳에 캠페인이 붙는다", () => {
  assert.equal(PAGE.split("&amp;ct=en_gear_weight&amp;").length, 3);
  assert.equal(PAGE.split("utm_campaign%3Den_gear_weight\"").length, 3);
  assert.equal(PAGE.split("class=\"store\"").length, 5);
});

test("영어 무게 페이지: 영어 정적 페이지 세 곳에서 연결한다", () => {
  ["index.html", "faq/index.html", "lighterpack-alternative/index.html"].forEach((path) =>
    assert.ok(readText(`../public/en/${path}`)
        .includes("<li><a href=\"/en/gear-weight/\">Backpacking gear weights</a></li>"), path));
});

test("llms.txt: 영어 무게 구역의 수치는 모두 영어 무게 페이지에 있는 값이다", () => {
  const section = LLMS.split("## Backpacking gear weights")[1].split("\n## ")[0];
  const text = stripTags(PAGE);
  const weights = section.match(/\d+ lb [\d.]+ oz|[\d.]+ (?:lb|kg|g)\b/g);
  const medians = [...section.matchAll(
      /(about [\d.]+ lb \([\d.]+ k?g\)) for (\d+) (two-person tents|sleeping bags|pads)/g)];

  assert.ok(LLMS.includes(`](${PAGE_URL})`));
  assert.ok(weights.length >= 13);
  weights.forEach((weight) => assert.ok(text.includes(weight), weight));
  EXAMPLE_TOTALS.forEach(({pounds, metric}) =>
    assert.ok(section.includes(`${pounds} (${metric})`), pounds));
  // 중앙값이 서로 바뀌지 않게 종류별로 짝을 확인한다.
  assert.equal(medians.length, 3);
  medians.forEach(([, weight, count, kind]) =>
    assert.match(text, new RegExp(
        `median of the ${count} ${kind} in the (?:useless )?catalog is ` +
        weight.replace(/[.()]/g, "\\$&"))));
});
