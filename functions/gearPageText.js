import {readString} from "./groupInviteHtml.js";
import {GearLanguage, hasHangul} from "./gearKeys.js";
import {formatWeightRange} from "./gearProductName.js";

// 장비 공개 페이지의 언어별 문구·카테고리·스펙 라벨(docs/gear/GearPagesSpec.md GP-1).

const {KOREAN, ENGLISH, JAPANESE} = GearLanguage;

const MAX_SPEC_VALUE_LENGTH = 200;
const MAX_SPEC_VALUES = 5;

// `Durston Gear` 처럼 Gear 로 끝나는 브랜드에 Gear 를 겹쳐 쓰지 않는다(GP-15).
const endsWithGear = (brand) => /(^|\s)gear$/i.test(brand);

export const GEAR_TEXT = Object.freeze({
  [KOREAN]: {
    languageName: "한국어",
    homePath: "/",
    homeLabel: "useless 홈",
    siteIntro: "useless는 백패킹 장비를 관리하고 여행을 준비하는 앱이에요.",
    lighterPackPath: "/lighterpack-alternative/",
    lighterPackLabel: "LighterPack 목록 가져오기",
    productTitle: (fullName) => `${fullName} 무게·스펙`,
    weightSentence: (fullName, weight) => `${fullName}의 무게는 ${weight}입니다.`,
    // attributes: 값이 갈리는 것의 이름(색상·사이즈). 없으면 범위만 적는다.
    rangeSentence: (fullName, weight, attributes) => attributes.length > 0 ?
      `${fullName}의 무게는 ${attributes.join("·")}에 따라 ${weight}입니다.` :
      `${fullName}의 무게는 ${weight}입니다.`,
    noWeightSentence: (fullName) => `${fullName}의 무게 정보는 아직 없습니다.`,
    noWeight: "무게 정보 없음",
    brand: "브랜드",
    category: "카테고리",
    weight: "무게",
    rating: "별점",
    ratingValue: (average, count) => `${average} / 5 (리뷰 ${count}개)`,
    variants: "색상·사이즈별 무게",
    color: "색상",
    size: "사이즈",
    specs: "스펙",
    productLink: "제품 페이지 보기",
    trips: "이 장비를 챙긴 공개 여행",
    tripFallbackName: "공유된 여행",
    tripNights: (nights) => nights === 0 ? "당일" : `${nights}박`,
    related: (brand, category) => `${brand}의 다른 ${category} 제품`,
    brandLink: (brand) => `${brand} 제품 모두 보기`,
    installTitle: "앱에서 배낭 무게 계산하기",
    installBody: "useless 앱에서 장비를 담으면 배낭 무게를 자동으로 더해 줘요",
    brandTitle: (brand) => `${brand} 장비 무게 목록`,
    brandSentence: (brand, count) =>
      `useless 카탈로그에 있는 ${brand} 제품은 ${count}개입니다.`,
    brandLimited: (count) => `이 페이지에는 ${count}개만 보여요`,
    categorySentence: (counts) =>
      `카테고리별로는 ${counts.map(({label, count}) => `${label} ${count}개`).join(", ")}입니다.`,
    indexTitle: "브랜드별 백패킹 장비 무게",
    indexSentence: (brandCount, productCount) =>
      `useless 카탈로그에 있는 브랜드 ${brandCount}개, 제품 ${productCount}개의 무게와 스펙입니다.`,
    allBrands: "모든 브랜드",
    productCount: (count) => `제품 ${count}개`,
    notFound: "장비 정보를 찾을 수 없어요",
    readError: "장비 정보를 불러오지 못했어요. 잠시 후 다시 시도해 주세요",
    yes: "예",
    no: "아니오",
  },
  [ENGLISH]: {
    languageName: "English",
    homePath: "/en/",
    homeLabel: "useless home",
    siteIntro: "useless is an app for managing backpacking gear and planning trips.",
    lighterPackPath: "/en/lighterpack-alternative/",
    lighterPackLabel: "Import a LighterPack list",
    // 무게 안내 페이지는 영어·일본어에만 있다. 서로 번역본이 아니다.
    gearWeightPath: "/en/gear-weight/",
    gearWeightLabel: "Backpacking gear weights",
    productTitle: (fullName) => `${fullName} Weight & Specs`,
    weightSentence: (fullName, weight) => `The ${fullName} weighs ${weight}.`,
    rangeSentence: (fullName, weight, attributes) => attributes.length > 0 ?
      `The ${fullName} weighs ${weight}, depending on ` +
        `${attributes.join(" and ").toLowerCase()}.` :
      `The ${fullName} weighs ${weight}.`,
    noWeightSentence: (fullName) =>
      `The weight of the ${fullName} is not listed yet.`,
    noWeight: "No weight listed",
    brand: "Brand",
    category: "Category",
    weight: "Weight",
    rating: "Rating",
    ratingValue: (average, count) =>
      `${average} / 5 (${count} ${count === 1 ? "review" : "reviews"})`,
    variants: "Weight by color and size",
    color: "Color",
    size: "Size",
    specs: "Specs",
    productLink: "View product page",
    officialSite: (brand) => `${brand} official site`,
    trips: "Public trips with this gear",
    tripFallbackName: "Shared trip",
    tripNights: (nights) => nights === 0 ?
      "Day trip" :
      `${nights} ${nights === 1 ? "night" : "nights"}`,
    related: (brand, category) => `More from ${brand}: ${category}`,
    brandLink: (brand) => endsWithGear(brand) ?
      `All ${brand} products` :
      `All ${brand} gear`,
    installTitle: "Add up your pack weight in the app",
    installBody: "Add gear to a list in the useless app and it totals your pack weight for you.",
    brandTitle: (brand) => endsWithGear(brand) ?
      `${brand} Weights` :
      `${brand} Gear Weights`,
    brandSentence: (brand, count) =>
      `The useless app's catalog lists ${count} ${brand} ${count === 1 ? "product" : "products"}.`,
    brandLimited: (count) => `This page shows ${count} of them.`,
    categorySentence: (counts) => {
      const list = counts.map(({label, count}) => `${label.toLowerCase()}s: ${count}`).join(", ");

      return `${list.charAt(0).toUpperCase()}${list.slice(1)}.`;
    },
    indexTitle: "Backpacking Gear Weights by Brand",
    indexSentence: (brandCount, productCount) =>
      `Weights and specs for ${productCount} products from ${brandCount} brands in the useless app's catalog.`,
    allBrands: "All brands",
    productCount: (count) => `${count} ${count === 1 ? "product" : "products"}`,
    notFound: "We couldn't find this gear.",
    readError: "We couldn't load this gear. Please try again in a moment.",
    yes: "Yes",
    no: "No",
  },
  [JAPANESE]: {
    languageName: "日本語",
    homePath: "/ja/",
    homeLabel: "useless ホーム",
    siteIntro: "uselessは、バックパッキングのギアを管理して旅の準備ができるアプリです。",
    lighterPackPath: "/ja/lighterpack-alternative/",
    lighterPackLabel: "LighterPackのリストを取り込む",
    // 무게 안내 페이지는 영어·일본어에만 있다. 서로 번역본이 아니다.
    gearWeightPath: "/ja/gear-weight/",
    gearWeightLabel: "テント泊装備の重量一覧",
    productTitle: (fullName) => `${fullName} の重量・スペック`,
    weightSentence: (fullName, weight) => `${fullName}の重量は${weight}です。`,
    rangeSentence: (fullName, weight, attributes) => attributes.length > 0 ?
      `${fullName}の重量は、${attributes.join("・")}により${weight}です。` :
      `${fullName}の重量は${weight}です。`,
    noWeightSentence: (fullName) => `${fullName}の重量情報はまだありません。`,
    noWeight: "重量情報なし",
    brand: "ブランド",
    category: "カテゴリー",
    weight: "重量",
    rating: "評価",
    ratingValue: (average, count) => `${average} / 5（レビュー${count}件）`,
    variants: "カラー・サイズ別の重量",
    color: "カラー",
    size: "サイズ",
    specs: "スペック",
    productLink: "製品ページを見る",
    officialSite: (brand) => `${brand} 公式サイト`,
    trips: "このギアを使った公開トリップ",
    tripFallbackName: "共有された旅",
    tripNights: (nights) => nights === 0 ? "日帰り" : `${nights}泊`,
    related: (brand, category) => `${brand}のほかの${category}`,
    brandLink: (brand) => `${brand}の製品をすべて見る`,
    installTitle: "アプリでザックの重量を計算",
    installBody: "uselessアプリでギアをリストに入れると、ザックの重量を自動で合計します。",
    brandTitle: (brand) => `${brand}のギア重量一覧`,
    brandSentence: (brand, count) =>
      `uselessのカタログには${brand}の製品が${count}件あります。`,
    brandLimited: (count) => `このページには${count}件を表示しています。`,
    categorySentence: (counts) =>
      `カテゴリー別では、${counts.map(({label, count}) => `${label}${count}件`).join("、")}です。`,
    indexTitle: "ブランド別 バックパッキングギアの重量",
    indexSentence: (brandCount, productCount) =>
      `uselessのカタログにある${brandCount}ブランド、${productCount}製品の重量とスペックです。`,
    allBrands: "すべてのブランド",
    productCount: (count) => `${count}製品`,
    notFound: "ギアの情報が見つかりませんでした。",
    readError: "ギアの情報を読み込めませんでした。しばらくしてからもう一度お試しください。",
    yes: "あり",
    no: "なし",
  },
});

// --- 카테고리 ---

// 앱 locales `category`(그룹)와 같은 값(영어 `Etc` 만 `Other` 로 쓴다). 키는 tripPages CATEGORY_GROUPS 의 key.
const GROUP_LABELS = {
  tent: ["텐트", "Tent", "テント"],
  sleeping_bag: ["침낭", "Sleeping bag", "寝袋"],
  mat: ["매트", "Sleeping pad", "マット"],
  backpack: ["배낭", "Backpack", "バックパック"],
  clothing: ["의류", "Clothing", "ウェア"],
  furniture: ["가구", "Furniture", "ファニチャー"],
  lantern: ["랜턴", "Lantern", "ランタン"],
  cooking: ["조리", "Cookware", "調理"],
  electronic: ["전자기기", "Electronics", "電子機器"],
  food: ["음식", "Food", "食料"],
  etc: ["기타", "Other", "その他"],
};

// 앱 locales `category.fine` 와 같은 값. 앱에서 그룹 아래에만 뜻이 통하는 라벨
// (의류 `일반`, `그 외 기타`)은 페이지에 홀로 쓰이므로 그룹 라벨로 둔다.
const FINE_LABELS = {
  backpack: ["배낭", "Backpack", "バックパック"],
  vest_pack: ["베스트 배낭", "Vest pack", "ベストパック"],
  backpack_cover: ["배낭 커버", "Backpack cover", "バックパックカバー"],
  tent: ["텐트", "Tent", "テント"],
  tarp: ["타프", "Tarp", "タープ"],
  shelter: ["쉘터", "Shelter", "シェルター"],
  tent_acc: ["텐트 액세서리", "Tent accessories", "テントアクセサリー"],
  sleeping_bag: ["침낭", "Sleeping bag", "寝袋"],
  mat: ["매트", "Sleeping pad", "マット"],
  pillow: ["필로우", "Pillow", "ピロー"],
  cup: ["컵", "Cup", "カップ"],
  bowl: ["그릇", "Bowl", "ボウル"],
  cutlery: ["수저", "Cutlery", "カトラリー"],
  stove: ["버너", "Stove", "バーナー"],
  torch: ["토치", "Torch", "トーチ"],
  bottle: ["물통", "Water bottle", "ボトル"],
  cookware: ["코펠·쿡웨어", "Cookware", "クッカー"],
  cookware_etc: ["식기류 기타", "Other cookware", "その他の食器"],
  chair: ["체어", "Chair", "チェア"],
  table: ["테이블", "Table", "テーブル"],
  sunglasses: ["선글라스", "Sunglasses", "サングラス"],
  gaiter: ["스패츠", "Gaiters", "ゲイター"],
  gloves: ["장갑", "Gloves", "グローブ"],
  lighting: ["조명", "Lighting", "照明"],
  headlamp: ["헤드랜턴", "Headlamp", "ヘッドランプ"],
  food: ["식품", "Food", "食品"],
  towel: ["수건", "Towel", "タオル"],
  pouch: ["파우치/수납가방", "Pouch / storage bag", "ポーチ／収納バッグ"],
  hand_warmer: ["핫팩", "Hand warmer", "カイロ"],
  shovel: ["삽", "Shovel", "シャベル"],
  hammer: ["망치", "Hammer", "ハンマー"],
  microspikes: ["아이젠", "Microspikes", "アイゼン"],
  trekking_pole: ["트레킹폴", "Trekking pole", "トレッキングポール"],
};

const LABEL_INDEX = {[KOREAN]: 0, [ENGLISH]: 1, [JAPANESE]: 2};

const pickLabel = (labels, language) =>
  (labels && labels[LABEL_INDEX[language]]) || "";

export const getGroupLabel = (groupKey, language) =>
  pickLabel(GROUP_LABELS[groupKey] || GROUP_LABELS.etc, language);

export const getFineCategoryLabel = (category, groupKey, language) =>
  pickLabel(FINE_LABELS[category], language) || getGroupLabel(groupKey, language);

// --- 스펙 ---

const LITER = "L";
const MILLILITER = "ml";

// 라벨은 [ko, en, ja]. en·ja 가 비어 있으면 그 언어에서는 표시하지 않는다(GP-1).
// ko 라벨·단위는 .claude/skills/crawl-gear/specs-schema.js 와 같다(배포에 안 들어가 옮겨 적었다).
// isWeight: 그램 값 — 영어에서는 온스를 함께 쓴다(GP-15).
// allowsZero: 0 이 "정보 없음"이 아니라 실제 값인 키(온도).
const SPEC_DEFINITIONS = [
  {key: "type", labels: ["종류"]},
  {key: "capacity", labels: ["수용 인원", "Capacity", "収容人数"],
    units: ["인", " person", "人"], groups: ["tent"]},
  {key: "capacity", labels: ["용량", "Capacity", "容量"],
    unit: MILLILITER, groups: ["cooking"]},
  {key: "capacity", labels: ["용량", "Capacity", "容量"],
    unit: LITER, categories: ["pouch", "backpack_cover"]},
  {key: "volume", labels: ["용량", "Volume", "容量"], unit: LITER},
  {key: "wallStructure", labels: ["월 구조"]},
  {key: "pitchType", labels: ["설치 유형"]},
  {key: "shape", labels: ["형태", "Shape", "形状"]},
  {key: "fillMaterial", labels: ["충전재", "Fill", "中綿"]},
  {key: "fillPower", labels: ["필파워", "Fill power", "フィルパワー"], unit: "FP"},
  {key: "fillWeight", labels: ["충전량", "Fill weight", "中綿量"], unit: "g",
    isWeight: true},
  {key: "comfortTemp", labels: ["편안 온도", "Comfort temperature", "快適温度"],
    unit: "°C", allowsZero: true},
  {key: "limitTemp", labels: ["한계 온도", "Limit temperature", "下限温度"],
    unit: "°C", allowsZero: true},
  {key: "rValue", labels: ["R값", "R-value", "R値"]},
  {key: "thickness", labels: ["두께", "Thickness", "厚さ"], unit: "mm"},
  {key: "openSize", labels: ["펼쳤을 때 크기", "Open size", "使用時サイズ"]},
  {key: "waterproofRating", labels: ["방수 등급", "Water resistance", "防水等級"],
    groups: ["lantern"]},
  {key: "waterproofRating",
    labels: ["내수압", "Waterproof rating", "耐水圧"], unit: "mm"},
  {key: "vestibuleArea", labels: ["전실 면적", "Vestibule area", "前室面積"],
    unit: "m²"},
  {key: "material", labels: ["소재", "Material", "素材"]},
  {key: "flyMaterial",
    labels: ["플라이 소재", "Fly material", "フライ素材"]},
  {key: "innerMaterial",
    labels: ["이너 소재", "Inner material", "インナー素材"]},
  {key: "poleMaterial", labels: ["폴 소재", "Pole material", "ポール素材"]},
  {key: "topMaterial", labels: ["상판 소재", "Top material", "天板素材"]},
  {key: "frameMaterial",
    labels: ["프레임 소재", "Frame material", "フレーム素材"]},
  {key: "lensMaterial", labels: ["렌즈 소재", "Lens material", "レンズ素材"]},
  {key: "frameType", labels: ["프레임 타입"]},
  {key: "backSystem", labels: ["등판 시스템"]},
  {key: "maxLoad", labels: ["최대 하중", "Max load", "耐荷重"], unit: "kg"},
  {key: "packedSize", labels: ["팩 사이즈", "Packed size", "収納サイズ"]},
  {key: "size", labels: ["크기", "Dimensions", "サイズ"]},
  {key: "height", labels: ["높이", "Height", "高さ"], unit: "cm"},
  {key: "minLength", labels: ["최소 길이", "Min length", "最小長さ"], unit: "cm"},
  {key: "maxLength", labels: ["최대 길이", "Max length", "最大長さ"], unit: "cm"},
  {key: "foldType", labels: ["접이 방식"]},
  {key: "lockType", labels: ["잠금 방식"]},
  {key: "fuelType", labels: ["연료", "Fuel", "燃料"]},
  {key: "output", labels: ["화력", "Output", "火力"], unit: "W"},
  {key: "ignition", labels: ["점화 방식"]},
  {key: "maxBrightness",
    labels: ["최대 밝기", "Max brightness", "最大光量"], unit: "lm"},
  {key: "maxRuntime", labels: ["최대 사용시간", "Max runtime", "最大点灯時間"],
    units: ["시간", " h", "時間"]},
  {key: "batteryType", labels: ["배터리 타입", "Battery", "電池"]},
  {key: "uvProtection", labels: ["UV 차단 등급", "UV protection", "UVカット"]},
  {key: "mouthType", labels: ["입구 타입"]},
  {key: "zipperSide", labels: ["지퍼 방향"]},
  {key: "gender", labels: ["성별", "Gender", "性別"]},
  {key: "isWaterproof", labels: ["방수", "Waterproof", "防水"]},
  {key: "hasHood", labels: ["후드", "Hood", "フード"]},
  {key: "hasHipBelt", labels: ["허리벨트", "Hip belt", "ヒップベルト"]},
  {key: "hasRainCover", labels: ["레인커버", "Rain cover", "レインカバー"]},
  {key: "hasShoulderBottlePocket", labels: ["숄더 물통 주머니"]},
  {key: "hasWindscreen", labels: ["윈드스크린 내장"]},
  {key: "isInsulated", labels: ["보온보냉", "Insulated", "保温・保冷"]},
  {key: "isPolarized", labels: ["편광", "Polarized", "偏光"]},
  {key: "isSet", labels: ["세트 구성"]},
  {key: "hasRedMode", labels: ["적색광 모드", "Red light mode", "赤色灯モード"]},
  {key: "isHeightAdjustable",
    labels: ["높이 조절", "Adjustable height", "高さ調節"]},
];

// 스키마 enum 값만 번역한다. 그 밖의 문자열은 원문 그대로.
const SPEC_VALUE_LABELS = {
  fillMaterial: {
    down: ["다운", "Down", "ダウン"],
    synthetic: ["합성 충전재", "Synthetic", "化繊"],
  },
  gender: {
    male: ["남성", "Men", "メンズ"],
    female: ["여성", "Women", "レディース"],
    unisex: ["남녀공용", "Unisex", "ユニセックス"],
  },
  fuelType: {
    gas: ["가스", "Gas", "ガス"],
    alcohol: ["알코올", "Alcohol", "アルコール"],
    wood: ["나무", "Wood", "薪"],
    liquid: ["액체 연료", "Liquid fuel", "液体燃料"],
    multi: ["멀티 연료", "Multi-fuel", "マルチ燃料"],
  },
  zipperSide: {
    left: ["왼쪽"],
    right: ["오른쪽"],
    center: ["가운데"],
  },
};

const isDefinitionFor = (definition, category, groupKey) => {
  if (!definition.groups && !definition.categories) {
    return true;
  }

  return (definition.groups || []).includes(groupKey) ||
    (definition.categories || []).includes(category);
};

const truncateValue = (text) => {
  const codePoints = Array.from(text);

  return codePoints.length <= MAX_SPEC_VALUE_LENGTH ?
    text :
    `${codePoints.slice(0, MAX_SPEC_VALUE_LENGTH).join("")}…`;
};

const readSpecText = (value) =>
  typeof value === "number" && Number.isFinite(value) ?
    String(value) :
    readString(value).replace(/\s+/g, " ");

const isNumericText = (text) => /^-?\d+(\.\d+)?$/.test(text);

const showsOunces = (definition, language) =>
  Boolean(definition.isWeight) && language === ENGLISH;

const formatSpecValue = (definition, value, language) => {
  if (typeof value === "boolean") {
    return value ? GEAR_TEXT[language].yes : GEAR_TEXT[language].no;
  }

  const text = readSpecText(value);

  if (text.length === 0) {
    return "";
  }

  if (isNumericText(text)) {
    if (Number(text) === 0 && !definition.allowsZero) {
      return "";
    }

    if (showsOunces(definition, language) && Number(text) > 0) {
      return formatWeightRange({min: Number(text), max: Number(text)}, language);
    }

    return `${text}${pickLabel(definition.units, language) || definition.unit || ""}`;
  }

  const enumLabels = SPEC_VALUE_LABELS[definition.key];
  const enumLabel = enumLabels &&
    Object.prototype.hasOwnProperty.call(enumLabels, text.toLowerCase()) ?
    pickLabel(enumLabels[text.toLowerCase()], language) :
    "";

  if (enumLabel) {
    return enumLabel;
  }

  // 한국어 원문 값은 다른 언어 페이지에 싣지 않는다.
  if (language !== KOREAN && hasHangul(text)) {
    return "";
  }

  return truncateValue(text);
};

// `15.9 oz` 와 `1 lb 1.6 oz` 는 글자로 견주면 차례가 뒤집힌다. 숫자가 아닌 값은 뒤에 둔다.
const compareGrams = (a, b) => {
  const textA = readSpecText(a);
  const textB = readSpecText(b);

  if (isNumericText(textA) && isNumericText(textB)) {
    return Number(textA) - Number(textB);
  }

  return Number(isNumericText(textB)) - Number(isNumericText(textA)) ||
    textA.localeCompare(textB, "en", {numeric: true});
};

// 변형들의 specs 를 합쳐 [{label, value}]. 변형마다 다르면 값을 나란히 적는다.
export const buildSpecRows = (specsList, {category, groupKey, language}) => {
  const usedKeys = new Set();
  const rows = [];

  SPEC_DEFINITIONS.forEach((definition) => {
    const label = pickLabel(definition.labels, language);

    if (usedKeys.has(definition.key) ||
        !isDefinitionFor(definition, category, groupKey)) {
      return;
    }

    usedKeys.add(definition.key);

    if (!label) {
      return;
    }

    const rawValues = specsList
        .filter((specs) => specs && typeof specs === "object")
        .map((specs) => specs[definition.key]);
    const isGramOrder = showsOunces(definition, language);
    const values = [...new Set((isGramOrder ? rawValues.sort(compareGrams) : rawValues)
        .map((value) => formatSpecValue(definition, value, language))
        .filter((value) => value.length > 0))];

    if (!isGramOrder) {
      values.sort((a, b) => a.localeCompare(b, "en", {numeric: true}));
    }

    if (values.length > 0) {
      rows.push({label, value: values.slice(0, MAX_SPEC_VALUES).join(" / ")});
    }
  });

  return rows;
};
