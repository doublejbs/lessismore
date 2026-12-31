import {test} from "node:test";
import assert from "node:assert/strict";
import {existsSync, readFileSync, readdirSync} from "node:fs";

// 영어·일본어 소개 페이지와 스펙(docs/landing/OverseasIntroSpec.md)을 대조한다.
// 배포 묶음 밖의 파일이라 테스트에서만 읽는다.
const getUrl = (path) => new URL(path, import.meta.url);
const readText = (path) => readFileSync(getUrl(path), "utf8");

const WEB = "https://lessismore-7e070.web.app";
const SPEC = readText("../docs/landing/OverseasIntroSpec.md");
const SCREENS = ["trip", "warehouse", "search", "packing", "import"];
const SPEC_ROWS = [...SPEC.matchAll(
    /^\| [^|]+ \| \*\*(.+?)\*\* — (.+?) \| \*\*(.+?)\*\* — (.+?) \|$/gm)];

const PAGES = [
  {
    language: "en",
    copy: SPEC_ROWS.map((row) => [row[1], row[2]]),
    templateNote: "You can save a gear list as a template and use it again.",
    textFeatures: ["Check the forecast", "Plan with a group", "See what others carry"],
    sections: ["What you can do", "Good to know", "More"],
    packingWords: /Check items off|reminder/,
  },
  {
    language: "ja",
    copy: SPEC_ROWS.map((row) => [row[3], row[4]]),
    templateNote: "リストはテンプレートとして保存し、次の旅でも使えます。",
    textFeatures: ["天気予報を確認", "グループで準備", "ほかの人の持ち物を見る"],
    sections: ["できること", "ご利用の前に", "日本のブランドのギア重量", "関連ページ"],
    packingWords: /パッキング|通知/,
  },
].map((page) => ({...page, html: readText(`../public/${page.language}/index.html`)}));

const readImages = (html) =>
  [...html.split("<main>")[1].matchAll(/<img ([^>]+?) ?\/>/g)].map((match) =>
    Object.fromEntries([...match[1].matchAll(/([\w-]+)="([^"]*)"/g)]
        .map((attribute) => [attribute[1], attribute[2]])));

const readFeatures = (html) =>
  [...html.matchAll(/<h3>(.+?)<\/h3>\s*<p>(.+?)<\/p>/g)].map((match) => [match[1], match[2]]);

// 손실 압축 webp(VP8) 머리에서 가로·세로를 읽는다.
const readWebpSize = (path) => {
  const file = readFileSync(getUrl(path));

  assert.equal(file.toString("latin1", 8, 16), "WEBPVP8 ", path);

  return [file.readUInt16LE(26) & 0x3fff, file.readUInt16LE(28) & 0x3fff];
};

PAGES.forEach(({language, html, copy, templateNote, textFeatures, sections, packingWords}) => {
  test(`${language} 소개: 앱 화면 5개가 순서대로 있고 크기 속성이 실제 파일과 같다`, () => {
    const images = readImages(html);

    assert.deepEqual(images.map((image) => image.src),
        SCREENS.map((name) => `/${language}/app/${name}.webp`));
    images.forEach((image) => {
      const path = `../public${image.src}`;

      assert.ok(existsSync(getUrl(path)), path);
      assert.deepEqual([Number(image.width), Number(image.height)], readWebpSize(path), path);
      assert.ok(image.alt.trim(), `${path} alt`);
      assert.equal(image.decoding, "async", path);
    });
  });

  test(`${language} 소개: 첫 화면만 바로 읽고 나머지는 늦게 읽는다`, () => {
    assert.deepEqual(readImages(html).map((image) => image.loading),
        [undefined, "lazy", "lazy", "lazy", "lazy"]);
  });

  test(`${language} 소개: 화면 있는 기능의 문안이 스펙 표와 같고 글 기능 3개가 뒤따른다`, () => {
    const features = readFeatures(html);

    assert.equal(copy.length, SCREENS.length);
    assert.deepEqual(features.slice(0, SCREENS.length), copy);
    assert.deepEqual(features.slice(SCREENS.length).map(([title]) => title), textFeatures);
    assert.doesNotMatch(features[SCREENS.length][1], packingWords);
    assert.ok(html.includes(`<li>${templateNote}</li>`));
  });

  test(`${language} 소개: 구역 순서와 제목 단계`, () => {
    const levels = [...html.matchAll(/<h([1-6])/g)].map((match) => Number(match[1]));

    assert.deepEqual([...html.matchAll(/<h2>(.+?)<\/h2>/g)].map((match) => match[1]), sections);
    assert.equal(levels[0], 1);
    levels.slice(1).forEach((level, index) => assert.ok(level - levels[index] <= 1));
  });

  test(`${language} 소개: 글이 화면보다 먼저 나온다`, () => {
    const blocks = html.split("<div class=\"screen-feature\">").slice(1);

    assert.equal(blocks.length, SCREENS.length);
    blocks.forEach((block) => {
      assert.ok(block.indexOf("<h3>") >= 0 && block.indexOf("<h3>") < block.indexOf("<img "));
    });
  });

  test(`${language} 소개: 같은 스토어 버튼이 기능 앞과 본문 끝에 있다`, () => {
    const stores = [...html.matchAll(/<p class="stores[^"]*">([\s\S]*?)<\/p>/g)];

    assert.equal(stores.length, 2);
    assert.equal(stores[0][1], stores[1][1]);
    assert.match(stores[0][1], /apps\.apple\.com[^"]+ct=app_intro/);
    assert.match(stores[0][1], /play\.google\.com[^"]+utm_campaign%3Dapp_intro/);
    assert.ok(stores[0].index < html.indexOf("<section>"));
    assert.ok(stores[1].index > html.lastIndexOf("</section>"));
  });

  test(`${language} 소개: canonical 과 언어 연결을 유지한다`, () => {
    const alternates = [...html.matchAll(
        /<link rel="alternate" hreflang="([^"]+)" href="([^"]+)"/g)]
        .map((match) => [match[1], match[2]]);

    assert.ok(html.includes(`<link rel="canonical" href="${WEB}/${language}/" />`));
    assert.deepEqual(alternates, [
      ["ko", `${WEB}/`], ["en", `${WEB}/en/`], ["ja", `${WEB}/ja/`], ["x-default", `${WEB}/`],
    ]);
  });

  test(`${language} 소개: 화면 폴더에 그룹·커뮤니티 이미지가 없다`, () => {
    const files = readdirSync(getUrl(`../public/${language}/app/`))
        .filter((name) => name.endsWith(".webp"));

    assert.deepEqual(files.sort(), SCREENS.map((name) => `${name}.webp`).sort());
  });
});
