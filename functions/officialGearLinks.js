import {readString} from "./groupInviteHtml.js";
import {GearLanguage} from "./gearKeys.js";
import {OFFICIAL_BRANDS, OFFICIAL_BRAND_ALIASES} from "./officialGearBrands.js";

// 영어·일본어 장비 페이지의 나라별 공식 링크(앱 스펙 GearDetail.md GD-5b, docs/gear/GearPagesSpec.md GP-11).

const REGION_ORDERS = new Map([
  [GearLanguage.ENGLISH, ["us", "hq", "jp"]],
  [GearLanguage.JAPANESE, ["jp", "hq", "us"]],
]);

// Map 으로 찾아야 `constructor` 같은 브랜드 값이 객체의 기본 속성에 걸리지 않는다.
const BRANDS = new Map(Object.entries(OFFICIAL_BRANDS));
const ALIASES = new Map(Object.entries(OFFICIAL_BRAND_ALIASES));

const MONTBELL_HOST = "montbell.com";
const MONTBELL_PRODUCT_PATTERN = /\/products\/detail\/(\d+)\/?$/;
const MONTBELL_SHOP_URL = "https://webshop.montbell.jp/goods/disp.php?product_id=";
const RAB_HOST = "rab.equipment";
const RAB_KOREAN_PATTERN = /^\/kr(\/|$)/i;

const findBrand = (company) => {
  const slug = readString(company).toLowerCase().replace(/[^a-z0-9]/g, "");

  return BRANDS.get(ALIASES.get(slug) || slug) || null;
};

const parseWebUrl = (value) => {
  try {
    const url = new URL(readString(value));

    const isWeb = url.protocol === "https:" || url.protocol === "http:";

    // 계정 정보가 붙은 주소는 진짜 호스트를 가리는 데 쓰인다.
    return isWeb && !url.username && !url.password ? url : null;
  } catch {
    return null;
  }
};

const isHostWithin = (url, host) => {
  // `rab.equipment.` 처럼 끝에 점을 붙여도 같은 호스트다.
  const hostname = url.hostname.replace(/\.+$/, "");

  return hostname === host || hostname.endsWith(`.${host}`);
};

// 표에 있는 호스트의 나라. 판매처이거나 한국어 페이지면 null.
const findRegion = (brand, url) => {
  if (isHostWithin(url, RAB_HOST) && RAB_KOREAN_PATTERN.test(url.pathname)) {
    return null;
  }

  // `us.scarpa.com` 이 `scarpa.com` 보다 먼저 맞게 긴 호스트부터 본다.
  const match = Object.entries(brand.productHosts)
      .sort(([first], [second]) => second.length - first.length)
      .find(([host]) => isHostWithin(url, host));

  return match ? match[1] : null;
};

// montbell.com 은 닫혀 있어 같은 품번의 일본 공식몰로 바꾼다. 2로 시작하는 해외 전용 품번은 공식몰에 없다.
const toMontbellShopUrl = (url) => {
  const match = MONTBELL_PRODUCT_PATTERN.exec(url.pathname);

  return match && !match[1].startsWith("2") ?
    new URL(`${MONTBELL_SHOP_URL}${match[1]}`) : null;
};

const readOfficialCandidates = (brand, gear) =>
  Object.entries(gear.officialLinks || {}).flatMap(([region, entry]) => {
    const url = parseWebUrl(entry && entry.url);

    return url && url.protocol === "https:" && findRegion(brand, url) ?
      [{region, url: url.href, imageUrl: readString(entry.imageUrl)}] : [];
  });

const readProductCandidates = (brand, gear) => {
  const original = parseWebUrl(gear.productUrl);

  if (!original) {
    return [];
  }

  const isMontbell = isHostWithin(original, MONTBELL_HOST);
  const url = isMontbell ? toMontbellShopUrl(original) : original;
  const region = url && findRegion(brand, url);

  // 저장된 이미지는 원래 productUrl 의 것이라 바꾼 주소에는 붙이지 않는다.
  return region ? [{
    region,
    url: url.href,
    imageUrl: isMontbell ? "" : readString(gear.productImageUrl),
  }] : [];
};

// 변형들에서 고른 링크 하나 {url, imageUrl, isHome}. 보일 것이 없으면 null.
// 어느 변형이든 제품 페이지가 있으면 공식 홈보다 먼저다.
export const selectOfficialLink = (variants, language) => {
  const regions = REGION_ORDERS.get(language);
  const brand = variants.length > 0 ? findBrand(variants[0].company) : null;

  if (!regions || !brand) {
    return null;
  }

  // 같은 나라에서는 officialLinks 가 productUrl 보다 먼저다.
  const candidates = [
    ...variants.flatMap((gear) => readOfficialCandidates(brand, gear)),
    ...variants.flatMap((gear) => readProductCandidates(brand, gear)),
  ];

  for (const region of regions) {
    const candidate = candidates.find((entry) => entry.region === region);

    if (candidate) {
      return {url: candidate.url, imageUrl: candidate.imageUrl, isHome: false};
    }
  }

  const homeRegion = regions.find((region) => brand.home[region]);

  return homeRegion ?
    {url: brand.home[homeRegion], imageUrl: "", isHome: true} : null;
};
