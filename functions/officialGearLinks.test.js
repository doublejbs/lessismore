import {test} from "node:test";
import assert from "node:assert/strict";

import {GearLanguage} from "./gearKeys.js";
import {OFFICIAL_BRANDS, OFFICIAL_BRAND_ALIASES} from "./officialGearBrands.js";
import {selectOfficialLink} from "./officialGearLinks.js";

const {KOREAN, ENGLISH, JAPANESE} = GearLanguage;
const IMAGE = "https://img.example/a.jpg";

const select = (gears, language = ENGLISH) => selectOfficialLink([].concat(gears), language);
const selectUrl = (gears, language) => {
  const link = select(gears, language);

  return link && link.url;
};

const SOTO = {
  us: {url: "https://sotooutdoors.com/p/1"},
  jp: {url: "https://soto.shinfuji.co.jp/p/1"},
};
const EXPED_HQ = "https://www.exped.com/p/1";
const EXPED_US = "https://www.expedusa.com/p/1";

test("GD-5b 브랜드 표: 별칭은 있는 브랜드를 가리키고 홈은 https, 쿠팡은 없다", () => {
  Object.values(OFFICIAL_BRAND_ALIASES).forEach((key) => assert.ok(OFFICIAL_BRANDS[key], key));
  Object.entries(OFFICIAL_BRANDS).forEach(([key, {home, productHosts}]) => {
    assert.match(key, /^[a-z0-9]+$/);
    Object.values(home).forEach((url) => assert.equal(new URL(url).protocol, "https:"));
    [...Object.keys(home), ...Object.values(productHosts)]
        .forEach((region) => assert.ok(["us", "jp", "hq"].includes(region), key));
  });
  assert.doesNotMatch(JSON.stringify(OFFICIAL_BRANDS), /coupa/);
});

test("GD-5b 제품 페이지: 영어는 us → hq → jp, 일본어는 jp → hq → us", () => {
  const all = {us: {url: EXPED_US}, hq: {url: EXPED_HQ}, jp: {url: "https://www.exped.com/ja/p/1"}};
  const without = (region) => ({
    company: "exped",
    officialLinks: Object.fromEntries(Object.entries(all).filter(([key]) => key !== region)),
  });

  assert.equal(selectUrl(without(""), ENGLISH), all.us.url);
  assert.equal(selectUrl(without(""), JAPANESE), all.jp.url);
  assert.equal(selectUrl(without("us"), ENGLISH), all.hq.url);
  assert.equal(selectUrl(without("jp"), JAPANESE), all.hq.url);

  // 다른 나라의 제품 페이지라도 공식 홈보다 먼저다.
  assert.equal(selectUrl({company: "soto", officialLinks: {jp: SOTO.jp}}, ENGLISH), SOTO.jp.url);
  assert.equal(selectUrl({company: "soto", officialLinks: {us: SOTO.us}}, JAPANESE), SOTO.us.url);
});

test("GD-5b 공식 홈: 영어는 us → hq → jp, 일본어는 jp → hq → us", () => {
  assert.deepEqual(select({company: "arcteryx"}, ENGLISH),
      {url: "https://arcteryx.com/us/en", imageUrl: "", isHome: true});
  assert.equal(selectUrl({company: "arcteryx"}, JAPANESE), "https://arcteryx.jp/");
  assert.equal(selectUrl({company: "exped"}, JAPANESE), "https://www.exped.com/");
  assert.equal(selectUrl({company: "vango"}, ENGLISH), "https://www.vango.co.uk/");
  assert.equal(selectUrl({company: "nemo"}, JAPANESE), "https://www.nemoequipment.com/");
  assert.equal(select({company: "kovea"}, ENGLISH), null);
});

test("GD-5b productUrl: 표의 호스트(하위 도메인 포함)만, 긴 호스트가 먼저", () => {
  const scarpa = (productUrl) => ({company: "scarpa", productUrl});
  const us = "https://us.scarpa.com/a";
  const hq = "https://www.scarpa.com/a";

  // 두 변형을 함께 주면 us 를 us 로 읽었는지 드러난다.
  assert.equal(selectUrl([scarpa(hq), scarpa(us)], ENGLISH), us);
  assert.equal(selectUrl([scarpa(us), scarpa(hq)], JAPANESE), hq);
  ["https://thegearshop.co.kr/a", "https://notscarpa.com/a", "https://scarpa.com.evil.example/a",
    "https://scarpa.com@evil.example/a", "https://link.coupang.com/a"].forEach((url) =>
    assert.equal(selectUrl(scarpa(url), ENGLISH), "https://us.scarpa.com/", url));
  assert.equal(selectUrl({company: "kovea", productUrl: "https://kovea.co.kr/a"}, JAPANESE),
      "https://kovea.co.kr/a");
});

test("GD-5b 아크테릭스·피엘라벤 일본은 공식 사이트의 제품 페이지로 간다", () => {
  const arcteryx = {
    company: "arcteryx",
    productUrl: "https://thegearshop.co.kr/products/view/1",
    officialLinks: {
      us: {url: "https://arcteryx.com/us/en/shop/mantis-26-backpack"},
      jp: {url: "https://arcteryx.jp/products/mantis-26-backpack"},
    },
  };
  const fjallraven = {
    company: "fjallraven",
    officialLinks: {jp: {url: "https://www.fjallraven.jp/products/kanken"}},
  };

  assert.equal(selectUrl(arcteryx, ENGLISH), arcteryx.officialLinks.us.url);
  assert.equal(selectUrl(arcteryx, JAPANESE), arcteryx.officialLinks.jp.url);
  assert.equal(selectUrl(fjallraven, JAPANESE), fjallraven.officialLinks.jp.url);
});

test("GD-5b 같은 나라에서는 officialLinks 가 productUrl 보다 먼저다", () => {
  const productUrl = "https://www.expedusa.com/old";
  const official = {company: "exped", officialLinks: {us: {url: EXPED_US}}};

  assert.equal(selectUrl({...official, productUrl}, ENGLISH), EXPED_US);
  assert.equal(selectUrl([{company: "exped", productUrl}, official], ENGLISH), EXPED_US);
  // 앞 나라의 productUrl 은 뒤 나라의 officialLinks 보다 먼저다.
  assert.equal(selectUrl({company: "exped", productUrl, officialLinks: {hq: {url: EXPED_HQ}}},
      ENGLISH), productUrl);
});

test("GD-5b officialLinks: https 이고 그 브랜드 표의 호스트일 때만", () => {
  ["http://www.expedusa.com/p/1", "https://evil.example/p", "https://www.nemoequipment.com/p",
    "https://link.coupang.com/a", "javascript:alert(1)", "", null, 3].forEach((url) =>
    assert.equal(selectUrl({company: "exped", officialLinks: {us: {url}}}, ENGLISH),
        "https://www.expedusa.com/", String(url)));
});

test("GD-5b Rab 의 한국어 경로는 어느 필드에 있어도 쓰지 않는다", () => {
  ["https://rab.equipment/kr/a", "https://www.rab.equipment/KR/a", "https://rab.equipment/kr",
    "https://rab.equipment./kr/a"].forEach((url) => {
    assert.equal(select({company: "rab", productUrl: url}).isHome, true, url);
    assert.equal(select({company: "rab", officialLinks: {us: {url}}}).isHome, true, url);
  });
  assert.equal(selectUrl({company: "rab", productUrl: "https://rab.equipment/krypton"}),
      "https://rab.equipment/krypton");
});

test("GD-5b 몽벨 품번은 일본 공식몰로 바꾸고 이미지는 옮기지 않는다", () => {
  const shop = "https://webshop.montbell.jp/goods/disp.php?product_id=1122648";
  const montbell = (productUrl) => ({company: "montbell", productUrl, productImageUrl: IMAGE});

  [ENGLISH, JAPANESE].forEach((language) => {
    ["https://www.montbell.com/jp/en/products/detail/1122648",
      "https://montbell.com/products/detail/1122648/?color=a"].forEach((url) =>
      assert.deepEqual(select(montbell(url), language),
          {url: shop, imageUrl: "", isHome: false}));
    ["https://www.montbell.com/jp/en/products/detail/2122648",
      "https://www.montbell.com/jp/en/products/detail/abc",
      "https://www.montbell.com/jp/en/"].forEach((url) =>
      assert.deepEqual(select(montbell(url), language),
          {url: "https://www.montbell.jp/", imageUrl: "", isHome: true}, url));
  });
  assert.equal(select({company: "nemo",
    productUrl: "https://www.montbell.com/jp/en/products/detail/1122648"}).isHome, true);
});

test("GD-5b 변형: 어느 변형이든 제품 페이지가 있으면 공식 홈보다 먼저다", () => {
  assert.deepEqual(select([
    {company: "exped", productUrl: "https://shop.example.kr/a", productImageUrl: "https://img.example/kr.jpg"},
    {company: "exped", productUrl: EXPED_HQ, productImageUrl: IMAGE},
  ], ENGLISH), {url: EXPED_HQ, imageUrl: IMAGE, isHome: false});
});

test("GD-5b 이미지는 고른 링크의 것만 따라온다", () => {
  const gear = {
    company: "soto",
    productUrl: SOTO.us.url,
    productImageUrl: IMAGE,
    officialLinks: {jp: {...SOTO.jp, imageUrl: "https://img.example/jp.jpg"}},
  };

  assert.equal(select(gear, ENGLISH).imageUrl, IMAGE);
  assert.equal(select(gear, JAPANESE).imageUrl, "https://img.example/jp.jpg");
  assert.equal(select({...gear, officialLinks: {jp: SOTO.jp}}, JAPANESE).imageUrl, "");
});

test("GD-5b 브랜드 값은 소문자 영숫자로 맞추고 별칭을 푼다", () => {
  ["Arc'teryx", "ARCTERYX"].forEach((company) =>
    assert.equal(selectUrl({company}), "https://arcteryx.com/us/en"));
  assert.equal(selectUrl({company: "black-diamond"}), "https://blackdiamondequipment.com/");
  assert.equal(selectUrl({company: "hyperlite-mountain-gear"}),
      "https://hyperlitemountaingear.com/");
});

test("GD-5b 모르는 브랜드·한국어·깨진 값은 링크 없이 지나간다", () => {
  ["unknown", "constructor", "__proto__", "아크테릭스", "", null, undefined, 3, {}]
      .forEach((company) => assert.equal(
          select({company, productUrl: "https://thegearshop.co.kr/a"}), null, String(company)));
  assert.equal(select({company: "nemo"}, KOREAN), null);
  assert.equal(select([], ENGLISH), null);

  [null, "x", 3, [], [null], {us: null}, {us: "x"}, {us: {url: {}}}, {us: {}}]
      .forEach((officialLinks) => assert.equal(
          select({company: "exped", officialLinks, productUrl: {}, productImageUrl: 1}).isHome,
          true));
  assert.deepEqual(
      select({company: "exped", officialLinks: {us: {url: EXPED_US, imageUrl: {}}}}),
      {url: EXPED_US, imageUrl: "", isHome: false});
});
test("GD-5b 계정 정보나 역슬래시로 호스트를 가린 주소로는 다른 사이트에 가지 않는다", () => {
  const withLink = (url) => select({company: "exped", officialLinks: {us: {url}}});

  assert.equal(withLink("https://www.expedusa.com@evil.example/a").isHome, true);
  assert.equal(withLink("https://us:pw@www.expedusa.com/a").isHome, true);
  assert.equal(withLink("https://www.expedusa.com\\@evil.example/a").url,
      "https://www.expedusa.com/@evil.example/a");
});
