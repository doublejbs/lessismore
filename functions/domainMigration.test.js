import {test} from "node:test";
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {existsSync, readFileSync} from "node:fs";
import {fileURLToPath} from "node:url";

import {HOSTING_ORIGIN, WEB_BASE_URL} from "./webAddress.js";
import {buildBagShareResponse} from "./bagSharePages.js";
import {buildSitemapIndexXml, buildSitemapXml, injectPage} from "./campSpotPages.js";
import {buildGearNotFoundResponse} from "./gearPages.js";
import {injectMeta, stripHomeOnly} from "./groupInviteHtml.js";
import {buildTripNotFoundResponse} from "./tripPages.js";

// 자체 도메인 이전(docs/landing/DomainMigrationSpec.md).
// 배포 묶음 밖의 파일이라 테스트에서만 읽는다.
const ROOT = fileURLToPath(new URL("../", import.meta.url));
const readText = (path) => readFileSync(`${ROOT}${path}`, "utf8");

const WEB = "https://nothinguseless.com";
// 이 파일이 옛 주소 검사에 걸리지 않게 나눠 적는다.
const OLD_HOST = ["lessismore-7e070", "web.app"].join(".");
const OLD_WEB = `https://${OLD_HOST}`;

const TRACKED_FILES = execFileSync("git", ["ls-files", "-z"], {cwd: ROOT, encoding: "utf8"})
    .split("\0")
    .filter((path) => path.length > 0 && existsSync(`${ROOT}${path}`));

const STATIC_PAGES = ["index.html", ...TRACKED_FILES.filter((path) =>
  /^public\/.*\/index\.html$/.test(path))];

const HOSTING = JSON.parse(readText("firebase.json")).hosting;

// --- 주소(DOM-1~4, DOM-7) ---

test("대표 주소는 새 도메인, 템플릿을 읽는 곳은 옛 Hosting 주소", () => {
  assert.equal(WEB_BASE_URL, WEB);
  assert.equal(HOSTING_ORIGIN, OLD_WEB);
  // 새 도메인에 문제가 생겨도 옛 공유 링크가 열리도록 템플릿은 옛 주소에서 읽는다(DOM-4b).
  assert.ok(readText("functions/campSpotPages.js")
      .includes("const PROD_TEMPLATE_URL = `${HOSTING_ORIGIN}/index.html`;"));
  assert.ok(readText("functions/groupInviteHtml.js")
      .includes("const TEMPLATE_URL = `${HOSTING_ORIGIN}/index.html`;"));
});

test("git 추적 파일에 옛 주소가 남지 않는다(문서·authDomain·HOSTING_ORIGIN 제외)", () => {
  const allowedLines = {
    "src/firebase/Firebase.ts": `authDomain: '${OLD_HOST}',`,
    "functions/webAddress.js": `export const HOSTING_ORIGIN = "${OLD_WEB}";`,
  };
  const remaining = TRACKED_FILES
      .filter((path) => !path.startsWith("docs/"))
      .flatMap((path) => readText(path).split("\n")
          .filter((line) => line.includes(OLD_HOST) && line.trim() !== allowedLines[path])
          .map((line) => `${path}: ${line.trim()}`));

  assert.deepEqual(remaining, []);
  // 로그인 주소는 바꾸지 않는다.
  assert.ok(readText("src/firebase/Firebase.ts").includes(allowedLines["src/firebase/Firebase.ts"]));
});

const getAll = (html, pattern) => [...html.matchAll(pattern)].map((match) => match[1]);

test("정적 페이지: canonical·og:url 은 자기 자신, hreflang 은 새 주소", () => {
  assert.ok(STATIC_PAGES.length >= 11, String(STATIC_PAGES.length));

  STATIC_PAGES.forEach((path) => {
    const html = readText(path);
    const self = `${WEB}/${path.replace(/^public\//, "").replace(/index\.html$/, "")}`;
    const alternates = getAll(html, /<link rel="alternate" hreflang="[^"]+" href="([^"]+)"/g);

    assert.deepEqual(getAll(html, /<meta property="og:url" content="([^"]+)"/g), [self], path);
    assert.deepEqual(
        getAll(html, /<link rel="canonical" href="([^"]+)"/g),
        // 첫 화면의 canonical 은 firebase.json 의 Link 헤더가 준다.
        path === "index.html" ? [] : [self],
        path,
    );
    alternates.forEach((url) => assert.ok(url.startsWith(`${WEB}/`), `${path} ${url}`));
  });
});

test("첫 화면 Link 헤더: canonical·hreflang 이 새 주소", () => {
  const link = HOSTING.headers.find(({source}) => source === "/").headers
      .find(({key}) => key === "Link").value;

  assert.deepEqual(getAll(link, /<([^>]+)>/g),
      [`${WEB}/`, `${WEB}/`, `${WEB}/en/`, `${WEB}/ja/`, `${WEB}/`]);
  assert.ok(link.startsWith(`<${WEB}/>; rel="canonical"`));
});

test("사이트맵·robots.txt·IndexNow 가 새 주소", () => {
  [buildSitemapXml([], [{path: "/trips/a", lastmod: ""}]), buildSitemapIndexXml(2)]
      .forEach((xml) => {
        const urls = getAll(xml, /<loc>([^<]+)<\/loc>/g);

        assert.ok(urls.length > 0);
        urls.forEach((url) => assert.ok(url.startsWith(`${WEB}/`), url));
      });
  assert.match(readText("public/robots.txt"), /^Sitemap: https:\/\/nothinguseless\.com\/sitemap\.xml$/m);
  assert.match(readText("scripts/submitIndexNow.mjs"), /^const HOST = 'nothinguseless\.com';$/m);
});

// --- 배포 순서(DOM-4b). 함수와 Hosting 중 어느 쪽이 먼저 나가도 메타가 하나씩, 새 주소다 ---

test("옛 템플릿과 새 템플릿 모두에서 주소 메타가 한 번씩만 나온다", () => {
  const newTemplate = stripHomeOnly(readText("index.html"));
  const oldTemplate = newTemplate.replaceAll(WEB, OLD_WEB);
  const meta = {title: "t", description: "d", url: `${WEB}/camp-share/a`, robots: "index, follow"};
  const bag = {name: "b", gears: [], shared: true};

  assert.ok(oldTemplate.includes(`content="${OLD_WEB}/"`));

  [oldTemplate, newTemplate].forEach((template) => {
    const pages = [
      {html: injectPage(template, meta, "<p></p>"), hasCanonical: true},
      {html: injectMeta(template, meta), hasCanonical: false},
      {html: buildGearNotFoundResponse(template, "en").html, hasCanonical: true},
      {html: buildTripNotFoundResponse(template).html, hasCanonical: true},
      {html: buildBagShareResponse({template, id: "a", bag, language: "en"}).html, hasCanonical: true},
    ];

    pages.forEach(({html, hasCanonical}, index) => {
      const ogUrls = getAll(html, /<meta property="og:url" content="([^"]+)"/g);

      assert.equal(ogUrls.length, 1, String(index));
      assert.ok(ogUrls[0].startsWith(WEB), ogUrls[0]);
      assert.deepEqual(getAll(html, /<meta property="twitter:url" content="([^"]+)"/g), ogUrls);
      assert.deepEqual(getAll(html, /<link rel="canonical" href="([^"]+)"/g),
          hasCanonical ? ogUrls : []);
      assert.equal(getAll(html, /<meta property="(og:image)"/g).length, 1);
      assert.equal(getAll(html, /<meta property="(twitter:image)"/g).length, 1);
    });
  });
});

// --- 경로(DOM-5) ---

const SPA_PATHS = ["/manage", "/announcement", "/admin", "/celebrate", "/app-install", "/login",
  "/info", "/info/delete", "/terms-agreement", "/privacy", "/gear-share/abc"];

// firebase.json 에 쓰는 만큼만: `**` 는 모든 글자, `*` 는 한 칸. 끝 슬래시는 Hosting 처럼 무시한다.
const isMatch = (source, path) => {
  const pattern = source.split("**")
      .map((part) => part.split("*")
          .map((text) => text.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join("[^/]*"))
      .join(".*");

  return new RegExp(`^${pattern}/?$`).test(path);
};
const findRewrite = (path) => HOSTING.rewrites.find(({source}) => isMatch(source, path));
const findRedirect = (path) => HOSTING.redirects.find(({source}) => isMatch(source, path));

test("rewrites 가 App.tsx 의 모든 경로를 덮는다", () => {
  const routes = readText("src/App.tsx").split("const ROUTES = [")[1].split("\n];")[0];
  const paths = getAll(routes, /path: '([^']+)'/g)
      .filter((path) => path !== "/" && path !== "*")
      .map((path) => path.replace(/:\w+/g, "abc"));

  assert.ok(paths.length >= 18, String(paths.length));
  SPA_PATHS.forEach((path) => assert.ok(paths.includes(path), path));

  paths.flatMap((path) => [path, `${path}/`]).forEach((path) => {
    const rewrite = findRewrite(path);

    assert.ok(rewrite, path);
    assert.equal(findRedirect(path), undefined, path);

    // 서버가 그리는 경로는 함수로, 나머지는 SPA 로 간다.
    if (SPA_PATHS.includes(path.replace(/\/$/, ""))) {
      assert.equal(rewrite.destination, "/index.html", path);
    } else {
      assert.ok(rewrite.function, path);
    }
  });
});

test("정해지지 않은 경로는 어느 rewrite·redirect 에도 걸리지 않는다", () => {
  assert.ok(HOSTING.rewrites.every(({source}) => source !== "**" && source !== "/**"));
  ["/no-such-page", "/en/no-such", "/ja/faq/none", "/privacy/none", "/info/none", "/bags"]
      .forEach((path) => {
        assert.equal(findRewrite(path), undefined, path);
        assert.equal(findRedirect(path), undefined, path);
      });
});

test("옛 웹앱 경로는 /app-install 로 301, 공유 경로는 그대로", () => {
  ["/warehouse", "/warehouse/detail/a", "/bag", "/bag/a", "/bag/a/edit", "/search", "/custom"]
      .forEach((path) => {
        const {destination, type} = findRedirect(path) || {};

        assert.deepEqual({destination, type}, {destination: "/app-install", type: 301}, path);
      });
  ["/bag-share/a", "/gear-share/a", "/camp-share/a", "/group/a", "/trips/a", "/trips/gear/a"]
      .forEach((path) => {
        assert.equal(findRedirect(path), undefined, path);
        assert.ok(findRewrite(path), path);
      });
});

test("404.html: noindex, 세 언어 안내와 링크, 외부 스크립트 없음", () => {
  const html = readText("public/404.html");

  assert.match(html, /<meta name="robots" content="noindex" \/>/);
  assert.match(html, /<meta name="viewport" content="width=device-width, initial-scale=1\.0" \/>/);
  assert.doesNotMatch(html, /<script/);
  assert.doesNotMatch(html, /rel="canonical"/);
  assert.match(html, /<html lang="ko">/);
  assert.match(html, /<section lang="en">/);
  assert.match(html, /<section lang="ja">/);
  ["/", "/en/", "/ja/", "/app-install"].forEach((path) =>
    assert.ok(html.includes(`<a href="${path}">`), path));
  // /app-install 은 한국어 화면이라 영어·일본어는 스토어로 바로 보낸다.
  const storeUrls = [
    "https://apps.apple.com/app/id6751174681",
    "https://play.google.com/store/apps/details?id=com.doublejbs.useless",
  ];

  ["en", "ja"].forEach((lang) => {
    const section = html.match(new RegExp(`<section lang="${lang}">[\\s\\S]*?</section>`))[0];

    storeUrls.forEach((url) => assert.ok(section.includes(`href="${url}"`), `${lang} ${url}`));
    assert.doesNotMatch(section, /\/app-install/);
  });
  // 없는 하위 경로에서도 열리므로 사이트 안 주소는 모두 절대 경로다.
  getAll(html, /(?:href|src)="([^"]+)"/g)
      .filter((url) => !storeUrls.includes(url))
      .forEach((url) => assert.match(url, /^\//));
});

test("canonical 이 없는 SPA 문서 화면은 Link 헤더로 새 주소를 알린다", () => {
  ["/privacy", "/app-install"].forEach((path) => {
    const link = HOSTING.headers.find(({source}) => source === path)?.headers
        .find(({key}) => key === "Link")?.value;

    assert.equal(link, `<${WEB}${path}>; rel="canonical"`, path);
  });
});
