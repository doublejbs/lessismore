import {Buffer} from "node:buffer";
import {readString} from "./groupInviteHtml.js";

// 장비 공개 페이지의 경로·브랜드 키·색인 기준(docs/gear/GearPagesSpec.md GP-1~GP-3).
// 요약을 만드는 쪽(gearCatalogSnapshot)과 읽는 쪽(gearCatalog·gearPages)이 함께 쓴다.

export const GEAR_COLLECTION = "gear";
export const GEAR_PATH_PREFIX = "gear";
export const GEAR_BRAND_PATH_SEGMENT = "brand";

export const GearLanguage = Object.freeze({
  KOREAN: "ko",
  ENGLISH: "en",
  JAPANESE: "ja",
});

export const GEAR_LANGUAGES = Object.values(GearLanguage);

// 제품 하나에서 읽는 변형 수(GP-1). 요약도 같은 수만 보아 페이지와 사이트맵의 색인 판정을 맞춘다.
export const MAX_PRODUCT_VARIANTS = 60;

const MAX_KEY_BYTES = 1500;
const HANGUL_PATTERN = /[\u1100-\u11FF\u3130-\u318F\uAC00-\uD7A3]/;
// eslint-disable-next-line no-control-regex
const CONTROL_PATTERN = /[\u0000-\u001F\u007F]/;

// 별칭 → 정규 키. 구두점이 없는 쪽을 정규 키로 두고, 카탈로그 오타도 여기서 합친다.
const BRAND_ALIASES = new Map([
  ["arc'teryx", "arcteryx"],
  ["snow-peak", "snowpeak"],
  ["therm-a-rest", "thermarest"],
  ["westen-mountaineering", "western-mountaineering"],
]);

// 고정하는 영문 표기 — 별칭으로 합친 브랜드의 철자와, 검색하는 이름이 카탈로그 표기와 다른 브랜드.
export const BRAND_LABELS = new Map([
  ["arcteryx", "Arc'teryx"],
  ["snowpeak", "Snow Peak"],
  ["thermarest", "Therm-a-Rest"],
  ["western-mountaineering", "Western Mountaineering"],
  ["hmg", "Hyperlite Mountain Gear"],
  ["cayl", "CAYL"],
]);

// 정규 키 → 일본어 표기(GP-12). 일본에서 찾는 이름이다. 없는 브랜드는 영문만 쓴다 — 지어내지 않는다.
export const JAPANESE_BRAND_LABELS = new Map([
  ["montbell", "モンベル"],
  ["yamatomichi", "山と道"],
  ["snowpeak", "スノーピーク"],
  ["arcteryx", "アークテリクス"],
  ["helinox", "ヘリノックス"],
  ["evernew", "エバニュー"],
  ["nemo", "ニーモ"],
  ["paago-works", "パーゴワークス"],
  ["soto", "ソト"],
  ["uniflame", "ユニフレーム"],
  ["puromonte", "プロモンテ"],
  ["arai-tent", "アライテント"],
  ["isuka", "イスカ"],
  ["nanga", "ナンガ"],
  ["finetrack", "ファイントラック"],
  ["primus", "プリムス"],
  ["mammut", "マムート"],
  ["thermarest", "サーマレスト"],
  ["sea-to-summit", "シートゥサミット"],
  ["big-agnes", "ビッグアグネス"],
  ["black-diamond", "ブラックダイヤモンド"],
  ["patagonia", "パタゴニア"],
  ["the-north-face", "ザ・ノース・フェイス"],
  ["hilleberg", "ヒルバーグ"],
  ["hmg", "ハイパーライトマウンテンギア"],
  ["gossamer-gear", "ゴッサマーギア"],
  ["osprey", "オスプレー"],
  ["gregory", "グレゴリー"],
  ["deuter", "ドイター"],
  ["exped", "エクスペド"],
  ["mountain-hardwear", "マウンテンハードウェア"],
  ["western-mountaineering", "ウエスタンマウンテニアリング"],
  ["trangia", "トランギア"],
  ["jetboil", "ジェットボイル"],
  ["platypus", "プラティパス"],
  ["petzl", "ペツル"],
  ["zerogram", "ゼログラム"],
  ["nitecore", "ナイトコア"],
  ["naturehike", "ネイチャーハイク"],
  ["mystery-ranch", "ミステリーランチ"],
  ["nalgene", "ナルゲン"],
  ["tarptent", "タープテント"],
  ["cumulus", "キュムラス"],
]);

// 브랜드 값의 정규 키(소문자, 공백→하이픈). 카탈로그에 `nemo`·`NEMO`,
// `black-diamond`·`Black Diamond` 가 섞여 있어 브랜드 페이지를 이 키로 하나로 모은다(GP-2).
// 구두점까지 다른 표기는 아래 별칭 표로 합친다.
export const getBrandKey = (company) => {
  const key = readString(company).normalize("NFC").toLowerCase().replace(/\s+/g, "-");

  return BRAND_ALIASES.get(key) || key;
};

export const hasHangul = (text) => HANGUL_PATTERN.test(readString(text));

// 제품 키(groupId·문서 id)와 브랜드 값. Firestore 문서 id 제한을 그대로 쓴다.
export const isValidGearKey = (key) => {
  if (typeof key !== "string" || key.trim().length === 0) {
    return false;
  }

  if (Buffer.byteLength(key, "utf8") > MAX_KEY_BYTES) {
    return false;
  }

  if (key === "." || key === ".." || key.includes("/") ||
      CONTROL_PATTERN.test(key)) {
    return false;
  }

  return !/^__.*__$/.test(key);
};

// 카탈로그에 남은 시험용 문서(브랜드·이름이 `test`)는 어디에도 싣지 않는다.
const TEST_VALUE = "test";

const isTestGear = (data) =>
  [data.company, data.name, data.nameKorean]
      .some((value) => getBrandKey(value) === TEST_VALUE);

const getLanguagePrefix = (language) =>
  language === GearLanguage.KOREAN ? "" : `/${language}`;

export const getGearIndexPath = (language) =>
  `${getLanguagePrefix(language)}/${GEAR_PATH_PREFIX}`;

export const getGearPath = (language, key) =>
  `${getGearIndexPath(language)}/${encodeURIComponent(key)}`;

export const getGearBrandPath = (language, company) =>
  `${getGearIndexPath(language)}/${GEAR_BRAND_PATH_SEGMENT}/` +
  encodeURIComponent(getBrandKey(company));

// 변형 문서의 제품 키(GP-1). groupId 를 경로로 쓸 수 없으면 문서 id.
export const getProductKey = ({id, data}) =>
  isValidGearKey(data.groupId) ? data.groupId : id;

// 페이지에 실을 수 있는 변형인지 — 직접 등록·시험용 장비와 이름 없는 문서는 뺀다.
export const isUsableVariant = (data) =>
  Boolean(data) && data.isCustom !== true && !isTestGear(data) &&
  [data.name, data.nameKorean, data.nameJapanese]
      .some((name) => readString(name).length > 0);

// 변형의 무게(g). 숫자만으로 된 1 이상의 값만 받는다 — 단위가 붙은 문자열(`1.2kg`)이나
// 1 미만 값(kg 로 잘못 적은 것)은 그램으로 읽으면 틀리므로 "무게 없음"(0)이다.
export const readGearWeight = (value) => {
  const isNumeric = typeof value === "number" ||
    (typeof value === "string" && /^\s*\d+(\.\d+)?\s*$/.test(value));
  const weight = isNumeric ? Number(value) : 0;

  return Number.isFinite(weight) && weight >= 1 ? weight : 0;
};

// --- 색인 기준(GP-3) ---

// 한글 이름을 글자 단위로 옮긴 로마자(국어의 로마자 표기법 자모표). 카탈로그의 자동 변환 이름이 이 꼴이다.
const ROMAN_INITIALS = ["g", "kk", "n", "d", "tt", "r", "m", "b", "pp", "s",
  "ss", "", "j", "jj", "ch", "k", "t", "p", "h"];
const ROMAN_VOWELS = ["a", "ae", "ya", "yae", "eo", "e", "yeo", "ye", "o", "wa",
  "wae", "oe", "yo", "u", "wo", "we", "wi", "yu", "eu", "ui", "i"];
const ROMAN_FINALS = ["", "k", "k", "k", "n", "n", "n", "t", "l", "l", "l", "l",
  "l", "l", "l", "l", "m", "p", "p", "t", "t", "ng", "t", "t", "k", "t", "p", "t"];

const romanizeHangul = (text) =>
  [...text.normalize("NFC")].map((letter) => {
    const index = letter.charCodeAt(0) - 0xAC00;

    if (index < 0 || index >= 11172) {
      return "";
    }

    return ROMAN_INITIALS[Math.floor(index / 588)] +
      ROMAN_VOWELS[Math.floor((index % 588) / 28)] +
      ROMAN_FINALS[index % 28];
  }).join("");

// ㄹ 표기 차이(lr·ll·r·l)를 하나로 모은다.
const foldRoman = (text) =>
  text.toLowerCase().replace(/[^a-z]/g, "").replace(/r/g, "l").replace(/l+/g, "l");

const countRomanMarks = (text) => (text.match(/eu|eo/gi) || []).length;

// 영문 이름이 한글 이름의 발음을 옮긴 것인지(`Yeoseong Hudeu Jaekit` = 여성 후드 재킷).
// 단어가 같은 문서의 한글 이름을 로마자로 옮긴 것과 일치할 때만 세므로 진짜 영어 이름은 걸리지 않는다.
// 산 이름 하나(`SEORAK`)·짧은 외래어(`Neo`)는 `eu`·`eo` 가 한 번뿐이라 남는다.
export const isRomanizedKoreanName = (data) => {
  const name = readString(data.name);

  if (countRomanMarks(name) < 2) {
    return false;
  }

  const korean = foldRoman(romanizeHangul(readString(data.nameKorean)));
  // ` / 사이즈` 꼬리는 이름이 아니다.
  const words = name.replace(/ \/ [^/]*$/, "").match(/[A-Za-z]{2,}/g) || [];
  const matched = words.filter((word) =>
    word.length >= 3 && korean.includes(foldRoman(word)));
  const ratio = matched.join("").length / Math.max(words.join("").length, 1);
  const marks = countRomanMarks(matched.join(" "));

  return (ratio >= 0.8 && marks >= 2) || (ratio >= 0.5 && marks >= 3);
};

const createIndexState = () => ({
  hasWeight: false,
  isEnglishNamed: true,
  hasJapaneseName: false,
});

const foldIndexState = (state, data) => {
  const name = readString(data.name);

  return {
    hasWeight: state.hasWeight || readGearWeight(data.weight) > 0,
    isEnglishNamed: state.isEnglishNamed && name.length > 0 &&
      !hasHangul(name) && !isRomanizedKoreanName(data),
    hasJapaneseName: state.hasJapaneseName ||
      readString(data.nameJapanese).length > 0,
  };
};

const listIndexableLanguages = (state) => {
  if (!state.hasWeight) {
    return [];
  }

  return GEAR_LANGUAGES.filter((language) => {
    if (language === GearLanguage.ENGLISH) {
      return state.isEnglishNamed;
    }

    if (language === GearLanguage.JAPANESE) {
      return state.hasJapaneseName;
    }

    return true;
  });
};

// 변형 데이터 배열(쓸 수 있는 변형만) → 색인 대상 언어. 무게를 하나도 모르면 [].
export const getIndexableLanguages = (variants) =>
  listIndexableLanguages(variants.reduce(foldIndexState, createIndexState()));
