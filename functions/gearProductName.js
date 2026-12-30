import {formatOunces} from "./bagSharePageText.js";
import {readString} from "./groupInviteHtml.js";
import {
  BRAND_LABELS,
  GearLanguage,
  JAPANESE_BRAND_LABELS,
  getBrandKey,
  hasHangul,
  readGearWeight,
} from "./gearKeys.js";

// 장비 제품의 이름·브랜드·무게 표기(앱 L10N-13, docs/gear/GearPagesSpec.md GP-1).
// 카탈로그 요약(gearCatalogSnapshot)과 페이지(gearPages)가 같은 이름을 쓰게 함께 쓴다.

export const pickFirst = (values) =>
  values.map(readString).find((value) => value.length > 0) || "";

export const getDisplayName = (gear, language) => {
  if (language === GearLanguage.KOREAN) {
    return pickFirst([gear.nameKorean, gear.name, gear.nameJapanese]);
  }

  if (language === GearLanguage.JAPANESE) {
    return pickFirst([gear.nameJapanese, gear.name, gear.nameKorean]);
  }

  return pickFirst([gear.name, gear.nameKorean, gear.nameJapanese]);
};

// 앱 model/gear-import/CatalogBrandName.ts 와 같은 규칙 — 슬러그만 읽기 좋게 바꾼다.
const BRAND_ACRONYMS = new Set(["msr", "hmg", "ula", "gsi", "nemo", "ul"]);
const BRAND_SMALL_WORDS = new Set(["a", "and", "of", "to"]);
const BRAND_SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

const toBrandWord = (word, index) => {
  if (BRAND_ACRONYMS.has(word)) {
    return word.toUpperCase();
  }

  if (index > 0 && BRAND_SMALL_WORDS.has(word)) {
    return word;
  }

  return word.replace(/[a-z]/, (letter) => letter.toUpperCase());
};

export const formatBrandName = (company) => {
  const label = BRAND_LABELS.get(getBrandKey(company));

  if (label) {
    return label;
  }

  return BRAND_SLUG_PATTERN.test(company) ?
    company.split("-").map(toBrandWord).join(" ") :
    company;
};

export const getDisplayBrand = (gear, language) => {
  const company = formatBrandName(readString(gear.company));
  const companyKorean = readString(gear.companyKorean);

  return language === GearLanguage.KOREAN ?
    companyKorean || company :
    company || companyKorean;
};

const getJapaneseBrand = (gear, language) =>
  (language === GearLanguage.JAPANESE &&
    JAPANESE_BRAND_LABELS.get(getBrandKey(gear.company))) || "";

// 장비 페이지의 브랜드 표기 — 일본어는 표에 있으면 일본어 표기를 쓴다(GP-12).
// getDisplayBrand 는 공유 배낭 화면(bagSharePages)도 쓰므로 그대로 둔다.
export const getPageBrand = (gear, language) =>
  getJapaneseBrand(gear, language) || getDisplayBrand(gear, language);

export const getColorCandidates = (gear, language) =>
  language === GearLanguage.KOREAN ?
    [gear.colorKorean, gear.color] :
    [gear.color, gear.colorKorean];

export const getSizeCandidates = (gear, language) =>
  language === GearLanguage.KOREAN ?
    [gear.sizeKorean, gear.size] :
    [gear.size, gear.sizeKorean];

const stripSuffix = (name, values, isLoose) => {
  for (const value of values.map(readString)) {
    if (value.length === 0) {
      continue;
    }

    const suffixes = isLoose ?
      [` / ${value}`, ` (${value})`, ` ${value}`] :
      [` / ${value}`];
    const suffix = suffixes.find((candidate) =>
      name.toLowerCase().endsWith(candidate.toLowerCase()));

    if (suffix && name.length > suffix.length) {
      return name.slice(0, name.length - suffix.length).trim();
    }
  }

  return name;
};

// 대소문자만 다른 값은 같게, 빈 값은 세지 않는다.
export const countDistinct = (values) =>
  new Set(values.map((value) => value.toLowerCase())
      .filter((value) => value.length > 0)).size;

// 제품 이름 — 카탈로그 이름에는 변형의 사이즈·색상이 붙어 있어(`… / M`, `… (Khaki)`) 떼어 낸다.
// ` / 사이즈` 꼴은 늘, 그냥 붙은 꼴은 변형 값이 둘 이상일 때만 뗀다(모델명의 일부일 수 있다).
// 떼고도 이름이 여러 가지면 가장 많은 것(같으면 먼저 나온 것).
export const getProductName = (variants, language) => {
  const japaneseNamed = variants.filter((gear) =>
    readString(gear.nameJapanese).length > 0);
  const sources = language === GearLanguage.JAPANESE && japaneseNamed.length > 0 ?
    japaneseNamed :
    variants;
  const hasSizes = countDistinct(variants.map((gear) =>
    pickFirst(getSizeCandidates(gear, language)))) > 1;
  const hasColors = countDistinct(variants.map((gear) =>
    pickFirst(getColorCandidates(gear, language)))) > 1;
  const counts = new Map();

  sources.forEach((gear) => {
    const sizes = getSizeCandidates(gear, language);
    const colors = getColorCandidates(gear, language);
    let name = getDisplayName(gear, language);

    name = stripSuffix(name, sizes, hasSizes);
    name = stripSuffix(name, colors, hasColors);
    name = stripSuffix(name, sizes, hasSizes);

    counts.set(name, (counts.get(name) || 0) + 1);
  });

  return [...counts.entries()]
      .reduce((best, entry) => (entry[1] > best[1] ? entry : best), ["", 0])[0];
};

const JAPANESE_LABELS = new Set(JAPANESE_BRAND_LABELS.values());

// `{브랜드} {이름}`. 이름이 이미 브랜드로 시작하면 이름만.
// 일본어 표기는 띄어 쓰지 않은 이름(`スノーピークコット`)도 브랜드로 시작하는 것으로 본다.
export const joinBrandName = (brand, name) => {
  if (!brand || !name) {
    return brand || name;
  }

  const lowerName = name.toLowerCase();
  const lowerBrand = brand.toLowerCase();

  if (JAPANESE_LABELS.has(brand) && name.startsWith(brand)) {
    return name;
  }

  return lowerName === lowerBrand || lowerName.startsWith(`${lowerBrand} `) ?
    name :
    `${brand} ${name}`;
};

// 대소문자·공백은 무시하되 라틴 단어의 일부(`Onyx` 안의 `On`)는 브랜드로 보지 않는다.
const buildBrandPattern = (brand, prefix) => {
  const letters = [...brand.replace(/\s+/g, "")]
      .map((letter) => letter.replace(/[\\^$.*+?()[\]{}|/]/, "\\$&"));

  return new RegExp(`${prefix}${letters.join("\\s*")}(?![\\p{Script=Latin}\\d])`, "iu");
};

const includesBrand = (text, brand) =>
  buildBrandPattern(brand, "(?<![\\p{Script=Latin}\\d])").test(text);

// 일본어 페이지의 제품 이름 — 앞에 붙은 영문 브랜드를 일본어 표기로 바꾼다(GP-12).
export const getPageProductName = (gear, name, language) => {
  const japanese = getJapaneseBrand(gear, language);

  return japanese ?
    name.replace(buildBrandPattern(formatBrandName(readString(gear.company)), "^"), japanese) :
    name;
};

// 한국어 페이지의 브랜드 표기 `씰슨(SEALSON)` — 한국에서도 브랜드를 영어로 검색한다(GP-1).
// 일본어 페이지는 표에 있는 브랜드만 `モンベル（Montbell）`(GP-12). 병기할 것이 없으면 getPageBrand 와 같다.
export const getBrandLabel = (gear, language) => {
  const brand = getPageBrand(gear, language);
  const english = formatBrandName(readString(gear.company));

  if (getJapaneseBrand(gear, language)) {
    return `${brand}（${english}）`;
  }

  if (language !== GearLanguage.KOREAN || !hasHangul(brand) ||
      !english || hasHangul(english) || includesBrand(brand, english)) {
    return brand;
  }

  return `${brand}(${english})`;
};

// 제품 페이지 제목의 이름 — joinBrandName 결과에서 맨 앞 브랜드만 병기 표기로 바꾼다.
export const getLabeledProductName = (gear, name, language) => {
  const brand = getPageBrand(gear, language);
  const pageName = getPageProductName(gear, name, language);
  const fullName = joinBrandName(brand, pageName);
  const english = formatBrandName(readString(gear.company));

  if (!english || includesBrand(pageName, english)) {
    return fullName;
  }

  const label = getBrandLabel(gear, language);
  const rest = fullName.slice(brand.length);

  // 전각 괄호는 자체 여백이 있어 빈칸을 더하지 않는다(GP-12).
  return label.endsWith("）") ? `${label}${rest.trimStart()}` : `${label}${rest}`;
};

// --- 무게 ---

export const formatNumber = (value) => {
  const [integer, decimal] = String(Math.round(value * 10) / 10).split(".");
  const grouped = integer.replace(/\B(?=(\d{3})+(?!\d))/g, ",");

  return decimal ? `${grouped}.${decimal}` : grouped;
};

// 아는 무게만의 범위. 하나도 모르면 null.
export const getWeightRange = (variants) => {
  const weights = variants.map((gear) => readGearWeight(gear.weight))
      .filter((weight) => weight > 0);

  if (weights.length === 0) {
    return null;
  }

  return {min: Math.min(...weights), max: Math.max(...weights)};
};

// `15.2–15.9 oz` · 한쪽이라도 1 lb 이상이면 `15.2 oz – 1 lb 1.8 oz` · 반올림해 같으면 하나만.
const formatOunceRange = ({min, max}) => {
  const minOunces = formatOunces(min);
  const maxOunces = formatOunces(max);

  if (minOunces === maxOunces) {
    return minOunces;
  }

  return maxOunces.includes("lb") ?
    `${minOunces} – ${maxOunces}` :
    `${minOunces.replace(/ oz$/, "")}–${maxOunces}`;
};

// `1,180g` · `420–460g` · 모르면 "". 영어는 `15.2–15.9 oz (431–450 g)`(GP-15).
// "–" 는 그램 값이 갈릴 때만 들어간다 — 첫 문장이 이것으로 범위를 가린다.
export const formatWeightRange = (range, language) => {
  if (!range) {
    return "";
  }

  const min = formatNumber(range.min);
  const max = formatNumber(range.max);

  const grams = min === max ? min : `${min}–${max}`;

  if (language !== GearLanguage.ENGLISH) {
    return `${grams}g`;
  }

  const ounces = min === max ? formatOunces(range.min) : formatOunceRange(range);

  return `${ounces} (${grams} g)`;
};
