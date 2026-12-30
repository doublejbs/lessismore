import {GEAR_LANGUAGES, GearLanguage} from "./gearKeys.js";
import {readString} from "./groupInviteHtml.js";
import {readWeight} from "./tripExchangeSnapshot.js";

// 배낭 공유 페이지의 문구와 언어·날짜·무게 표기(docs/bag-share/BagShareSpec.md BS-3·BS-4).

const {KOREAN, ENGLISH, JAPANESE} = GearLanguage;

export const BAG_SHARE_TEXT = Object.freeze({
  [KOREAN]: {
    languageLabel: "언어",
    fallbackName: "배낭",
    totalWeight: "총 무게",
    unitLabel: "무게 단위",
    baseWeight: "기본 무게",
    worn: "착용",
    wornOne: "착용 1개",
    consumable: "소모품",
    consumables: "소모품",
    base: "핵심 장비",
    breakdownLabel: "카테고리별 무게",
    categories: "카테고리",
    gearCount: (count) => `장비 ${count}개`,
    unnamedGear: "이름 없는 장비",
    empty: "담긴 장비가 없어요",
    footer: "useless로 만든 배낭이에요",
    notFoundTitle: "배낭을 찾을 수 없어요",
    notFoundBody: "링크가 잘못됐거나 공유가 끝난 배낭이에요.",
    errorTitle: "배낭을 불러오지 못했어요",
    errorBody: "잠시 뒤에 다시 시도해 주세요.",
    retry: "다시 시도",
    bannerBody: "배낭 무게를 재는 백패킹 앱",
    bannerInstall: "설치",
    bannerClose: "배너 닫기",
  },
  [ENGLISH]: {
    languageLabel: "Language",
    fallbackName: "Pack",
    totalWeight: "Total weight",
    unitLabel: "Weight unit",
    baseWeight: "Base weight",
    worn: "Worn",
    wornOne: "1 worn",
    consumable: "Consumable",
    consumables: "Consumables",
    base: "Big 3",
    breakdownLabel: "Weight by category",
    categories: "Categories",
    gearCount: (count) => `${count} ${count === 1 ? "item" : "items"}`,
    unnamedGear: "Unnamed gear",
    empty: "Nothing packed yet",
    footer: "Packed with useless",
    notFoundTitle: "We couldn't find this pack",
    notFoundBody: "The link may be wrong, or the pack is no longer shared.",
    errorTitle: "We couldn't load this pack",
    errorBody: "Please try again in a moment.",
    retry: "Try again",
    bannerBody: "Pack weight app for backpackers",
    bannerInstall: "Get app",
    bannerClose: "Close banner",
  },
  [JAPANESE]: {
    languageLabel: "言語",
    fallbackName: "バックパック",
    totalWeight: "総重量",
    unitLabel: "重量の単位",
    baseWeight: "ベースウェイト",
    worn: "着用",
    wornOne: "着用1個",
    consumable: "消耗品",
    consumables: "消耗品",
    base: "主要装備",
    breakdownLabel: "カテゴリー別の重量",
    categories: "カテゴリー",
    gearCount: (count) => `ギア${count}個`,
    unnamedGear: "名前のないギア",
    empty: "ギアはまだ入っていません",
    footer: "uselessで作ったパッキングリストです",
    notFoundTitle: "バックパックが見つかりませんでした",
    notFoundBody: "リンクが間違っているか、共有が終了しています。",
    errorTitle: "バックパックを読み込めませんでした",
    errorBody: "しばらくしてからもう一度お試しください。",
    retry: "再読み込み",
    bannerBody: "ザックの重量がわかる登山アプリ",
    bannerInstall: "入手",
    bannerClose: "バナーを閉じる",
  },
});

// --- 언어 ---

const readQuality = (parameters) => {
  const parameter = parameters.map((entry) => entry.trim())
      .find((entry) => /^q\s*=/i.test(entry));

  if (!parameter) {
    return 1;
  }

  const quality = Number(parameter.split("=")[1]);

  return Number.isFinite(quality) ? quality : 0;
};

// `ko-KR,ko;q=0.9,en;q=0.8` → 선호 순 기본 언어 코드. q=0(거절)과 `*`(아무거나)는 뺀다.
const listAcceptedLanguages = (header) =>
  readString(header).split(",")
      .map((entry) => {
        const [tag, ...parameters] = entry.split(";");

        return {
          language: tag.trim().toLowerCase().split("-")[0],
          quality: readQuality(parameters),
        };
      })
      .filter(({language, quality}) =>
        language.length > 0 && language !== "*" && quality > 0)
      .sort((left, right) => right.quality - left.quality)
      .map(({language}) => language);

// ?lang → Accept-Language → 한국어. 헤더에 지원하는 언어가 없으면 영어.
export const resolveLanguage = (queryLanguage, acceptLanguage) => {
  const requested = readString(queryLanguage).toLowerCase();

  if (GEAR_LANGUAGES.includes(requested)) {
    return requested;
  }

  const accepted = listAcceptedLanguages(acceptLanguage);

  if (accepted.length === 0) {
    return KOREAN;
  }

  return accepted.find((language) => GEAR_LANGUAGES.includes(language)) || ENGLISH;
};

// --- 날짜 ---

const HOUR_MS = 60 * 60 * 1000;
const SEOUL_OFFSET_MS = 9 * HOUR_MS;
const HALF_DAY_MS = 12 * HOUR_MS;
const DATE_ONLY_PATTERN = /^(\d{4})[-./](\d{1,2})[-./](\d{1,2})$/;
const DATE_TIME_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/i;
const ENGLISH_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun",
  "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const toValidDay = (year, month, day) => {
  const date = new Date(Date.UTC(year, month - 1, day));
  const isSame = date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 && date.getUTCDate() === day;

  return isSame ? {year, month, day} : null;
};

// 앱은 만든 사람의 현지 시각을 UTC 로 저장하고 시간대는 남기지 않는다(BS-3).
// 정시면 달력에서 고른 현지 자정으로 보고, 12시간 뒤의 UTC 날짜를 그날로 읽는다(UTC-11~+12).
// 그 밖은 기본값인 현재 시각이라 서울 날짜로 읽는다. 해외에서 만들었으면 하루 다를 수 있다.
const toStoredDay = (milliseconds) => {
  const isLocalMidnight = milliseconds % HOUR_MS === 0;
  const date = new Date(milliseconds + (isLocalMidnight ? HALF_DAY_MS : SEOUL_OFFSET_MS));

  if (Number.isNaN(date.getTime())) {
    return null;
  }

  return {
    year: date.getUTCFullYear(),
    month: date.getUTCMonth() + 1,
    day: date.getUTCDate(),
  };
};

const parseDayText = (text) => {
  const dateOnly = DATE_ONLY_PATTERN.exec(text);

  if (dateOnly) {
    return toValidDay(...dateOnly.slice(1, 4).map(Number));
  }

  const dateTime = DATE_TIME_PATTERN.exec(text);

  if (!dateTime) {
    return null;
  }

  // 시간대가 없으면 적힌 날짜가 곧 그날이다.
  return dateTime[4] ?
    toStoredDay(Date.parse(text)) :
    toValidDay(...dateTime.slice(1, 4).map(Number));
};

// 저장된 날짜 → 그날. ISO 문자열이 보통이고 날짜만 있는 문자열·Timestamp·Date·밀리초도 받는다. 못 읽으면 null.
export const readDay = (value) => {
  if (typeof value === "string") {
    return parseDayText(value.trim());
  }

  if (typeof value === "number") {
    return toStoredDay(value);
  }

  if (value instanceof Date) {
    return toStoredDay(value.getTime());
  }

  if (value && typeof value.toMillis === "function") {
    return toStoredDay(value.toMillis());
  }

  return null;
};

const formatDay = (day, language) => {
  if (!day) {
    return "";
  }

  const month = String(day.month).padStart(2, "0");
  const date = String(day.day).padStart(2, "0");

  if (language === ENGLISH) {
    return `${ENGLISH_MONTHS[day.month - 1]} ${day.day}, ${day.year}`;
  }

  return [day.year, month, date].join(language === JAPANESE ? "/" : ".");
};

const DATE_SEPARATORS = {[KOREAN]: " ~ ", [ENGLISH]: " – ", [JAPANESE]: "～"};

// 하루면 하나만, 한쪽만 읽히면 그쪽만, 둘 다 못 읽으면 "".
export const formatDateRange = (startDate, endDate, language) => {
  const start = formatDay(readDay(startDate), language);
  const end = formatDay(readDay(endDate), language);

  if (start === end) {
    return start;
  }

  return [start, end].filter((text) => text.length > 0)
      .join(DATE_SEPARATORS[language]);
};

// --- 무게 ---

export const WeightUnit = Object.freeze({GRAM: "g", OUNCE: "oz"});

const GRAMS_PER_POUND = 453.59237;
const GRAMS_PER_OUNCE = GRAMS_PER_POUND / 16;

const round = (value, digits) => {
  const scale = 10 ** digits;

  return Math.round(value * scale) / scale;
};

export const resolveUnit = (value) => {
  const unit = readString(value);

  return Object.values(WeightUnit).includes(unit) ? unit : null;
};

// 저장된 무게(그램). 없거나 숫자가 아니면 null — 0 과 구분한다. 읽는 규칙은 앱 parseGearWeight 와 같다.
export const readOptionalWeight = (value) => {
  const isReadable = typeof value === "number" ?
    Number.isFinite(value) && value >= 0 :
    typeof value === "string" && /^[\s,]*\.?\d/.test(value);

  return isReadable ? readWeight(value) : null;
};

const OUNCES_PER_POUND = 16;
const TENTHS_PER_POUND = OUNCES_PER_POUND * 10;

export const formatKilograms = (grams) => `${round(grams / 1000, 2)}kg`;
export const formatGrams = (grams) => `${round(grams, 2)}g`;

// 카테고리 무게(BS-4). 반올림한 값으로 갈라 `1000g` 이 나오지 않는다.
export const formatCategoryWeight = (grams) =>
  round(grams, 2) >= 1000 ? formatKilograms(grams) : formatGrams(grams);

// 총 무게(BS-4): 온스를 정수로 한 번 반올림한 뒤 파운드로 나눈다. 0 이 아니면서 1 oz 미만이면 `<1 oz`.
// 반환값은 HTML 이스케이프 전 문자열이다. `<` 는 그리는 자리에서 한 번만 이스케이프한다.
export const formatPoundOunces = (grams) => {
  const ounces = Math.round(grams / GRAMS_PER_OUNCE);

  if (grams > 0 && ounces === 0) {
    return "<1 oz";
  }

  const pounds = Math.floor(ounces / OUNCES_PER_POUND);
  const restOunces = ounces % OUNCES_PER_POUND;
  const parts = [
    ...(pounds > 0 ? [`${pounds} lb`] : []),
    ...(restOunces > 0 ? [`${restOunces} oz`] : []),
  ];

  return parts.length > 0 ? parts.join(" ") : "0 oz";
};

// 장비 무게(BS-4): 온스를 소수 첫째 자리로 한 번 반올림한 뒤 1 lb 로 나눈다. `16 oz` 는 나오지 않는다.
// 0 이 아니면서 0.1 oz 미만이면 `<0.1 oz`. 반환값은 이스케이프 전 문자열이다.
export const formatOunces = (grams) => {
  const tenths = Math.round(grams / GRAMS_PER_OUNCE * 10);

  if (grams > 0 && tenths === 0) {
    return "<0.1 oz";
  }

  const pounds = Math.floor(tenths / TENTHS_PER_POUND);
  const restTenths = tenths % TENTHS_PER_POUND;
  const wholeOunces = Math.floor(restTenths / 10);
  const tenth = restTenths % 10;
  const ounceText = tenth === 0 ? `${wholeOunces}` : `${wholeOunces}.${tenth}`;
  const parts = [
    ...(pounds > 0 ? [`${pounds} lb`] : []),
    ...(restTenths > 0 ? [`${ounceText} oz`] : []),
  ];

  return parts.length > 0 ? parts.join(" ") : "0 oz";
};

// 미리보기는 단위를 고를 수 없어 kg 로 쓴다. 영어만 lb·oz 를 괄호로 함께 적고 단위 앞을 띄운다(BS-6).
export const formatPreviewTotal = (grams, language) =>
  language === ENGLISH ?
    `${round(grams / 1000, 2)} kg (${formatPoundOunces(grams)})` :
    formatKilograms(grams);

// 0.1kg 이 안 되면 0kg 으로 보이지 않게 g 으로 쓴다.
export const formatPreviewWeight = (grams, language) => {
  const space = language === ENGLISH ? " " : "";

  return grams < 100 ?
    `${round(grams, 0)}${space}g` :
    `${round(grams / 1000, 1)}${space}kg`;
};
