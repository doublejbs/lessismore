import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";

import {GearLanguage, getGearBrandPath} from "./gearKeys.js";
import {getBrandLabel} from "./gearProductName.js";

// AI 답변용 목록과 정적 페이지의 링크(docs/gear/GearPagesSpec.md GP-14).
// 배포 묶음 밖의 파일이라 테스트에서만 읽는다.
const readText = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

const WEB = "https://lessismore-7e070.web.app";
const INSTAGRAM_URL = "https://www.instagram.com/useless.hiker/";
const LLMS = readText("../public/llms.txt");
const GEAR_WEIGHT_PAGE = readText("../public/ja/gear-weight/index.html");
const HOME_PATHS = ["../index.html", "../public/en/index.html", "../public/ja/index.html"];

// 2026-12-31 운영에서 200 이고 일본어 색인 대상인 것만. 늘릴 때는 200 을 먼저 확인한다.
const LINKED_BRANDS = ["yamatomichi", "montbell", "snowpeak", "evernew", "paago-works", "soto",
  "uniflame", "arai-tent", "isuka", "nanga", "finetrack", "primus", "mammut"];

const getLabel = (company) => getBrandLabel({company}, GearLanguage.JAPANESE).toLowerCase();

const EXPECTED_LINKS = LINKED_BRANDS.map((company) =>
  [getGearBrandPath(GearLanguage.JAPANESE, company), getLabel(company)]);

test("일본어 정적 페이지: 브랜드 구역의 주소와 표기가 브랜드 페이지와 같다", () => {
  [readText("../public/ja/index.html"), GEAR_WEIGHT_PAGE].forEach((html) => {
    const section = html.split("<h2>ブランド別のギア重量</h2>")[1].split("</section>")[0];
    const links = [...section.matchAll(/<a href="([^"]+)">([^<]+)<\/a>/g)]
        .map((match) => [match[1], match[2].toLowerCase()]);

    assert.deepEqual(links, EXPECTED_LINKS);
    assert.doesNotMatch(section, /\d/);
  });
});

test("llms.txt: 브랜드 페이지 목록", () => {
  const section = LLMS.split("## Gear weights by brand")[1].split("\n## ")[0];
  const links = [...section.matchAll(/^- \[([^\]]+)\]\(([^)]+)\)/gm)]
      .map((match) => [match[2], match[1].toLowerCase()]);

  assert.deepEqual(links, [
    ...EXPECTED_LINKS.map(([path, label]) => [`${WEB}${path}`, label]),
    [`${WEB}${getGearBrandPath(GearLanguage.ENGLISH, "kelty")}`, "kelty (english)"],
  ]);
});

test("llms.txt: 무게 수치는 모두 일본어 무게 페이지에 있는 값이다", () => {
  const section = LLMS.split("## Tent camping gear weights")[1].split("\n## ")[0];
  const text = GEAR_WEIGHT_PAGE.replace(/<[^>]+>/g, "");
  const weights = section.match(/[\d,.]+ ?k?g\b/g).map((weight) => weight.replace(" ", ""));
  const counts = [...section.matchAll(/(\d+) (two-person tents|sleeping bags|mats)/g)];

  assert.ok(weights.length >= 7);
  weights.forEach((weight) => assert.ok(text.includes(weight), weight));
  assert.equal(counts.length, 3);
  counts.forEach(([, count, kind]) => {
    const label = {"two-person tents": "2人用テント", "sleeping bags": "寝袋", "mats": "マット"}[kind];

    assert.ok(text.includes(`${label}${count}製品の中央値`), kind);
    // 중앙값이 서로 바뀌지 않게 종류별로 짝을 확인한다.
    const [, weight] = new RegExp(`about ([\\d.]+k?g) for ${count} ${kind}`).exec(section);

    assert.match(text, new RegExp(`${label}${count}製品の中央値は約${weight.replace(".", "\\.")}`));
  });
});

test("홈 세 페이지: Organization 의 sameAs 에 공식 인스타그램이 있다", () => {
  HOME_PATHS.forEach((path) => {
    const [, json] = /<script type="application\/ld\+json">([\s\S]*?)<\/script>/
        .exec(readText(path));
    const organization = JSON.parse(json)["@graph"]
        .find((entry) => entry["@type"] === "Organization");

    assert.deepEqual(organization.sameAs, [INSTAGRAM_URL], path);
  });
});
