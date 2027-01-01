import admin from "firebase-admin";
import {onRequest} from "firebase-functions/v2/https";
import {logger} from "firebase-functions";
import {
  escapeHtml,
  insertBeforeHeadEnd,
  readString,
  safeDecode,
} from "./groupInviteHtml.js";
import {
  buildMinimalTemplate,
  getTemplate,
  injectPage,
  truncateDescription,
} from "./campSpotPages.js";
import {withTimeout} from "./asyncLoader.js";
import {
  GEAR_COLLECTION,
  GEAR_LANGUAGES,
  GearLanguage,
  hasHangul,
  isValidGearKey,
} from "./gearKeys.js";
import {GEAR_TEXT, getGroupLabel} from "./gearPageText.js";
import {prepareTemplate} from "./gearPages.js";
import {getDisplayBrand, getDisplayName} from "./gearProductName.js";
import {
  formatQuantity,
  formatUnitQuantity,
  hasMultiple,
  multiplyWeight,
  readGearQuantity,
  readQuantity,
  toQuantityField,
} from "./gearQuantity.js";
import {getCategoryGroup, isValidTripId} from "./tripPages.js";
import {
  BAG_SHARE_TEXT,
  WeightUnit,
  formatCategoryWeight,
  formatDateRange,
  formatGrams,
  formatKilograms,
  formatOunces,
  formatPoundOunces,
  formatPreviewTotal,
  formatPreviewWeight,
  readOptionalWeight,
  resolveLanguage,
  resolveUnit,
} from "./bagSharePageText.js";
import {WEB_BASE_URL} from "./webAddress.js";

// 배낭 공유 페이지(docs/bag-share/BagShareSpec.md). /bag-share/{id} 를 서버에서 그린다.
// 배낭·장비 이름은 사용자가 쓴 글이다. HTML 에 넣는 값은 모두 escapeHtml 을 거친다.

const REGION = "asia-northeast3";
const MAX_INSTANCES = 10;
const READ_TIMEOUT_MS = 5000;
const CATALOG_READ_TIMEOUT_MS = 1500;
const GEAR_READ_CHUNK_SIZE = 100;

// 언어가 헤더로 갈리고 공유를 끄면 바로 닫혀야 한다(BS-1).
export const BAG_SHARE_CACHE_CONTROL = "private, no-store";
const ROBOTS = "noindex, follow";

const PATH_PREFIX = "bag-share";
const STATIC_ROOT_ID = "bag-share-static";
const UNIT_STORAGE_KEY = "bag-share-unit";
const SITE_IMAGE_URL = `${WEB_BASE_URL}/og-image.png`;
const NUMBER_FONT_URL =
  "https://cdn.jsdelivr.net/npm/@fontsource/archivo-narrow/latin-700.css";

const BAG_FIELDS = ["shared", "userId", "name", "weight", "startDate", "endDate", "gears",
  "gearRoles", "gearQuantities"];
const GEAR_FIELDS = ["name", "nameKorean", "nameJapanese", "company", "companyKorean",
  "weight", "category", "color", "colorKorean"];
const CATALOG_FIELDS = ["name", "nameKorean", "nameJapanese", "color", "colorKorean"];

// 스토어 링크(docs/landing/StoreCampaignLinks.md 형식, 캠페인 bag_share).
const APP_STORE_URL =
  "https://apps.apple.com/app/apple-store/id6751174681?pt=129546318&ct=bag_share&mt=8";
const getPlayStoreUrl = (medium) =>
  "https://play.google.com/store/apps/details?id=com.doublejbs.useless" +
  `&referrer=utm_source%3Dlessismore_web%26utm_medium%3D${medium}` +
  "%26utm_campaign%3Dbag_share";
const PLAY_STORE_URL = getPlayStoreUrl("server_page");
const BANNER_PLAY_STORE_URL = getPlayStoreUrl("banner");

// 웹 배너(src/components/AndroidAppBannerView.tsx)와 같은 저장 값·기간.
const BANNER_STORAGE_KEY = "app-banner-dismissed";
const BANNER_DISMISS_MS = 7 * 24 * 60 * 60 * 1000;

// 앱 BagDetailFilterManager 의 칩 순서.
const GROUP_ORDER = ["backpack", "tent", "sleeping_bag", "mat", "lantern", "cooking",
  "clothing", "furniture", "electronic", "food", "etc"];

// 앱 BagDetailSummaryView 의 묶음과 색.
const BASE_KEY = "base";
const BASE_GROUPS = ["backpack", "tent", "sleeping_bag", "mat"];
const PALETTE = ["#4A90E2", "#50C878", "#FFD700", "#FF6B6B",
  "#9B59B6", "#FF8C00", "#20B2AA", "#FF69B4"];

const FOOD_KEY = "food";

const PREVIEW_GROUP_LIMIT = 3;

// 여행마다 정하는 장비 구분. 앱 GearRole 과 같은 값이다(BS-9).
const GearRole = Object.freeze({
  CARRIED: "carried",
  WORN: "worn",
  CONSUMABLE: "consumable",
});

export const BagSharePageState = Object.freeze({
  OK: "ok",
  NOT_FOUND: "not-found",
  ERROR: "error",
});

// 값은 앱 constants/DesignTokens.ts. 칩과 단위 버튼은 보이는 높이 36, 누르는 높이 44.
const BAG_SHARE_STYLE = `<style id="bag-share-style">
      body { margin: 0; background: #FFFFFF; }
      #${STATIC_ROOT_ID} { max-width: 608px; margin: 0 auto; padding: 0 24px; box-sizing: border-box; background: #FFFFFF; color: #1A1A1A; font-family: 'Pretendard', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif; font-size: 14px; line-height: 20px; overflow-wrap: anywhere; }
      #${STATIC_ROOT_ID}:lang(ko) { word-break: keep-all; }
      #${STATIC_ROOT_ID} * { box-sizing: border-box; }
      #${STATIC_ROOT_ID} [hidden] { display: none; }
      #${STATIC_ROOT_ID} a { color: #1A1A1A; }
      #${STATIC_ROOT_ID} a:focus-visible { outline: 2px solid #1A1A1A; outline-offset: 2px; }
      #${STATIC_ROOT_ID} h1, #${STATIC_ROOT_ID} h2, #${STATIC_ROOT_ID} h3, #${STATIC_ROOT_ID} p, #${STATIC_ROOT_ID} ul { margin: 0; padding: 0; }
      #${STATIC_ROOT_ID} ul { list-style: none; }
      .bs-num { font-family: 'Archivo Narrow', 'Pretendard', sans-serif; font-weight: 700; font-variant-numeric: tabular-nums; white-space: nowrap; }
      #${STATIC_ROOT_ID}[data-unit="g"] .bs-oz, #${STATIC_ROOT_ID}[data-unit="oz"] .bs-g { display: none; }
      .bs-banner { margin: 0 calc(50% - 50vw); background: #F2F2F2; }
      .bs-banner-inner { display: flex; flex-wrap: wrap; align-items: center; max-width: 608px; margin: 0 auto; padding: 8px 24px 8px 8px; }
      #${STATIC_ROOT_ID} .bs-banner button { display: flex; flex: none; align-items: center; justify-content: center; width: 44px; height: 44px; margin: 0; padding: 0; border: 0; background: none; color: #1A1A1A; cursor: pointer; }
      #${STATIC_ROOT_ID} .bs-banner button:focus-visible { outline: 2px solid #1A1A1A; outline-offset: -4px; }
      .bs-banner img { flex: none; width: 40px; height: 40px; margin-right: 12px; border-radius: 8px; }
      .bs-banner-text { flex: 1 1 6em; min-width: 0; margin-right: 12px; }
      #${STATIC_ROOT_ID} .bs-banner-name { font-size: 14px; line-height: 20px; font-weight: 600; }
      #${STATIC_ROOT_ID} .bs-banner-body { font-size: 13px; line-height: 18px; color: #555555; }
      .bs-install { display: inline-flex; flex: none; margin-left: auto; align-items: center; justify-content: center; min-height: 44px; padding: 8px 16px; border-radius: 999px; white-space: nowrap; }
      #${STATIC_ROOT_ID} .bs-install { background: #C8F244; color: #1A1A1A; font-weight: 600; text-decoration: none; }
      .bs-header { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 0 16px; padding: 8px 0; }
      .bs-wordmark { display: flex; align-items: center; min-height: 44px; margin-left: -8px; }
      .bs-languages { display: flex; gap: 4px; margin-right: -6px; }
      #${STATIC_ROOT_ID} .bs-languages a { display: inline-flex; align-items: center; justify-content: center; min-width: 44px; min-height: 44px; padding: 0 6px; font-size: 13px; line-height: 18px; color: #767676; text-decoration: none; white-space: nowrap; }
      #${STATIC_ROOT_ID} .bs-languages a[aria-current] { color: #1A1A1A; font-weight: 600; }
      #${STATIC_ROOT_ID} .bs-title { margin-top: 12px; font-size: 22px; line-height: 28px; letter-spacing: -0.4px; font-weight: 600; }
      #${STATIC_ROOT_ID} .bs-date { margin-top: 6px; color: #767676; }
      .bs-summary { display: flex; flex-wrap: wrap; align-items: flex-end; justify-content: space-between; gap: 8px 16px; margin-top: 20px; }
      .bs-label { font-size: 13px; line-height: 18px; letter-spacing: 0.1px; color: #767676; }
      #${STATIC_ROOT_ID} .bs-total { margin-top: 2px; font-size: 30px; line-height: 34px; }
      #${STATIC_ROOT_ID} .bs-roles { margin-top: 8px; }
      .bs-roles > span { display: inline-block; }
      .bs-role { white-space: nowrap; }
      .bs-units { display: flex; margin-bottom: -4px; }
      #${STATIC_ROOT_ID} .bs-units button { display: flex; align-items: center; min-width: 44px; min-height: 44px; margin: 0; padding: 0; border: 0; background: none; color: #1A1A1A; font: inherit; cursor: pointer; }
      .bs-units span { display: flex; align-items: center; min-height: 36px; padding: 6px 12px; background: #F2F2F2; font-weight: 600; white-space: nowrap; }
      .bs-units button:first-child span { border-radius: 10px 0 0 10px; }
      .bs-units button:last-child span { border-radius: 0 10px 10px 0; }
      .bs-units button[aria-pressed="true"] span { background: #1A1A1A; color: #FFFFFF; }
      #${STATIC_ROOT_ID} .bs-units button:focus-visible { outline: none; }
      .bs-units button:focus-visible span { position: relative; outline: 2px solid #1A1A1A; outline-offset: 2px; }
      .bs-bar { display: flex; gap: 2px; height: 10px; margin-top: 12px; border-radius: 5px; overflow: hidden; }
      .bs-bar span { flex-basis: 0; min-width: 0; }
      #${STATIC_ROOT_ID} .bs-legend { display: flex; flex-direction: column; gap: 8px; margin-top: 16px; }
      .bs-legend li { display: flex; align-items: baseline; gap: 8px; }
      .bs-dot { position: relative; top: -0.1em; flex: none; width: 8px; height: 8px; border-radius: 4px; }
      .bs-entry { flex: 1; min-width: 0; }
      .bs-entry-line { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: 0 12px; }
      .bs-entry-values { display: flex; align-items: baseline; margin-left: auto; white-space: nowrap; }
      .bs-percent { min-width: 3.6em; color: #767676; font-variant-numeric: tabular-nums; text-align: right; }
      #${STATIC_ROOT_ID} .bs-parts { display: flex; flex-wrap: wrap; margin: 4px -0.75em 0 0; font-size: 13px; line-height: 18px; color: #767676; }
      .bs-parts > span { position: relative; padding-right: 0.75em; }
      .bs-separator { position: absolute; margin-left: 0.25em; }
      .bs-parts .bs-num { color: #1A1A1A; }
      .bs-bar span, .bs-dot { forced-color-adjust: none; print-color-adjust: exact; }
      .bs-sticky { position: sticky; top: 0; z-index: 1; margin: 8px -24px 0; padding-top: 16px; background: #FFFFFF; }
      #${STATIC_ROOT_ID} .bs-count { padding: 0 24px; font-size: 18px; line-height: 24px; letter-spacing: -0.2px; font-weight: 600; }
      .bs-chips { position: relative; display: flex; gap: 6px; padding: 6px 24px 10px; overflow-x: auto; scrollbar-width: none; }
      .bs-chips::-webkit-scrollbar { display: none; }
      #${STATIC_ROOT_ID} .bs-chips a { display: flex; flex: none; align-items: center; justify-content: center; min-width: 44px; min-height: 44px; text-decoration: none; }
      .bs-chips span { display: flex; align-items: center; min-height: 36px; padding: 6px 12px; border-radius: 10px; background: #F2F2F2; font-weight: 600; white-space: nowrap; }
      #${STATIC_ROOT_ID} .bs-chips a:focus-visible { outline: none; }
      .bs-chips a:focus-visible span { outline: 2px solid #1A1A1A; outline-offset: 2px; }
      .bs-chips a[aria-current] span { background: #1A1A1A; color: #FFFFFF; }
      .bs-group { margin-bottom: 28px; scroll-margin-top: 100px; }
      #${STATIC_ROOT_ID} .bs-group-title { display: flex; flex-wrap: wrap; align-items: baseline; gap: 0 8px; font-size: 14px; line-height: 20px; font-weight: 700; color: #767676; }
      .bs-group-title .bs-num { color: #1A1A1A; }
      .bs-group li { padding: 14px 0; border-top: 1px solid #EDEDED; }
      .bs-group li:first-child { border-top: none; }
      #${STATIC_ROOT_ID} .bs-name { margin-top: 2px; font-size: 16px; line-height: 22px; font-weight: 500; }
      #${STATIC_ROOT_ID} .bs-meta { margin-top: 2px; }
      #${STATIC_ROOT_ID} .bs-message { margin-top: 12px; color: #767676; }
      #${STATIC_ROOT_ID} .bs-action { display: inline-flex; align-items: center; min-height: 44px; margin-top: 8px; font-weight: 600; text-decoration: underline; text-underline-offset: 3px; }
      .bs-footer { margin-top: 48px; padding: 16px 0 32px; border-top: 1px solid #EDEDED; font-size: 13px; line-height: 18px; color: #767676; }
      #${STATIC_ROOT_ID} .bs-footer p + p { margin-top: 2px; }
      .bs-stores { display: flex; flex-wrap: wrap; gap: 0 16px; }
      #${STATIC_ROOT_ID} .bs-stores a { display: inline-flex; align-items: center; min-height: 44px; color: #555555; text-decoration: underline; text-underline-offset: 3px; }
    </style>`;

// 배너 바로 뒤에서 실행한다 — 휴대폰이고 7일 안에 닫지 않았으면 본문을 그리기 전에 보인다(BS-8).
// iPadOS 는 Macintosh 로 알리므로 터치로 가른다.
const BANNER_SCRIPT = `<script>
      (function () {
        var banner = document.currentScript.previousElementSibling;
        var agent = navigator.userAgent || '';
        var isApple = /iPhone|iPad|iPod/i.test(agent) ||
          (/Macintosh/i.test(agent) && navigator.maxTouchPoints > 1);
        var platform = /Android/i.test(agent) ? 'android' : isApple ? 'ios' : null;
        if (!platform) { return; }
        var elapsed = -1;
        try { elapsed = Date.now() - Number(window.localStorage.getItem('${BANNER_STORAGE_KEY}')); } catch (error) { elapsed = -1; }
        if (elapsed >= 0 && elapsed < ${BANNER_DISMISS_MS}) { return; }
        banner.querySelector('[data-platform="' + platform + '"]').hidden = false;
        banner.querySelector('button').addEventListener('click', function () {
          banner.hidden = true;
          try { window.localStorage.setItem('${BANNER_STORAGE_KEY}', String(Date.now())); } catch (error) { /* 이번 화면에서만 닫는다 */ }
        });
        banner.hidden = false;
      })();
    </script>`;

// 본문보다 먼저 단위를 정한다 — 그린 뒤에 고르면 g 이 잠깐 보인다.
// 순서: ?unit → 이전에 고른 값 → en-US 면 oz → g(BS-4).
const UNIT_SCRIPT = `<script>
      (function () {
        var root = document.currentScript.parentNode;
        var isUnit = function (value) { return value === 'g' || value === 'oz'; };
        var unit = null;
        try { unit = new URLSearchParams(window.location.search).get('unit'); } catch (error) { unit = null; }
        if (!isUnit(unit)) {
          try { unit = window.localStorage.getItem('${UNIT_STORAGE_KEY}'); } catch (error) { unit = null; }
        }
        if (!isUnit(unit)) { unit = /^en-us$/i.test(navigator.language || '') ? 'oz' : 'g'; }
        root.setAttribute('data-unit', unit);
      })();
    </script>`;

const PAGE_SCRIPT = `<script>
      (function () {
        var root = document.getElementById('${STATIC_ROOT_ID}');
        var each = function (selector, callback) {
          Array.prototype.forEach.call(root.querySelectorAll(selector), callback);
        };

        var units = root.querySelector('.bs-units');
        var renderUnit = function (unit) {
          root.setAttribute('data-unit', unit);
          each('[data-unit-value]', function (button) {
            button.setAttribute('aria-pressed', String(button.getAttribute('data-unit-value') === unit));
          });
        };
        // 저장소를 못 쓰거나 주소에 unit 이 있어도 고른 값이 이어지게 주소와 언어 링크를 맞춘다.
        var keepUnit = function (unit) {
          try { window.localStorage.setItem('${UNIT_STORAGE_KEY}', unit); } catch (error) { /* 이번 화면에만 쓴다 */ }
          each('.bs-languages a', function (link) {
            link.setAttribute('href', '?lang=' + link.getAttribute('hreflang') + '&unit=' + unit);
          });
          try {
            var url = new URL(window.location.href);
            if (url.searchParams.has('unit')) {
              url.searchParams.set('unit', unit);
              window.history.replaceState(window.history.state, '', url.toString());
            }
          } catch (error) { /* 주소는 그대로 둔다 */ }
        };
        if (units) {
          units.hidden = false;
          renderUnit(root.getAttribute('data-unit'));
          each('[data-unit-value]', function (button) {
            button.addEventListener('click', function () {
              var unit = button.getAttribute('data-unit-value');
              renderUnit(unit);
              keepUnit(unit);
            });
          });
        }

        var bar = root.querySelector('.bs-sticky');
        var scroller = root.querySelector('.bs-chips');
        if (!bar || !scroller) { return; }
        var chips = Array.prototype.slice.call(scroller.querySelectorAll('a'));
        var groups = chips.map(function (chip) {
          return document.getElementById(chip.getAttribute('href').slice(1));
        });
        var selected = -1;
        var isJumping = false;
        var idleTimer = null;
        var frame = null;
        var getBehavior = function () {
          var isReduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
          return isReduced ? 'auto' : 'smooth';
        };
        var select = function (index) {
          if (index === selected) { return; }
          if (selected >= 0) { chips[selected].removeAttribute('aria-current'); }
          var chip = chips[index];
          var isFirst = selected < 0;
          selected = index;
          chip.setAttribute('aria-current', 'true');
          // 칩 줄만 가로로 민다. scrollIntoView 는 화면을 세로로도 움직인다.
          var left = Math.max(0, chip.offsetLeft - (scroller.clientWidth - chip.offsetWidth) / 2);
          if (scroller.scrollTo) {
            scroller.scrollTo({left: left, behavior: isFirst ? 'auto' : getBehavior()});
          } else {
            scroller.scrollLeft = left;
          }
        };
        var findVisible = function () {
          // 짧은 마지막 묶음은 위까지 올라오지 못한다 — 끝까지 내리면 마지막 칩을 고른다.
          var page = document.documentElement;
          var isAtEnd = window.pageYOffset > 0 &&
            window.pageYOffset + window.innerHeight >= page.scrollHeight - 2;
          if (isAtEnd) { return groups.length - 1; }
          var line = bar.getBoundingClientRect().bottom + 16;
          var index = 0;
          groups.forEach(function (group, position) {
            if (group.getBoundingClientRect().top <= line) { index = position; }
          });
          return index;
        };
        // 칩을 눌러 이동하는 동안과 멈춘 뒤에는 누른 칩을 유지한다. 다음 스크롤부터 다시 따라간다.
        var endJump = function () { isJumping = false; };
        var waitForIdle = function () {
          clearTimeout(idleTimer);
          idleTimer = setTimeout(endJump, 200);
        };
        window.addEventListener('scroll', function () {
          if (isJumping) { waitForIdle(); return; }
          if (frame !== null) { return; }
          frame = requestAnimationFrame(function () {
            frame = null;
            if (!isJumping) { select(findVisible()); }
          });
        }, {passive: true});
        chips.forEach(function (chip, index) {
          chip.addEventListener('click', function (event) {
            if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) { return; }
            event.preventDefault();
            isJumping = true;
            waitForIdle();
            select(index);
            var top = groups[index].getBoundingClientRect().top + window.pageYOffset - bar.offsetHeight;
            if ('scrollBehavior' in document.documentElement.style) {
              window.scrollTo({top: top, behavior: getBehavior()});
            } else {
              window.scrollTo(0, top);
            }
          });
        });
        select(findVisible());
      })();
    </script>`;

if (admin.apps.length === 0) {
  admin.initializeApp();
}

const readArray = (value) => (Array.isArray(value) ? value : []);

// /bag-share/{id} 의 id. 형식이 다르거나 id 로 쓸 수 없으면 null.
export const parseBagShareId = (path) => {
  const pathOnly = String(path || "").split(/[?#]/)[0];
  const segments = pathOnly.split("/").filter((segment) => segment.length > 0);

  if (segments.length !== 2 || segments[0] !== PATH_PREFIX) {
    return null;
  }

  const id = safeDecode(segments[1]);

  return isValidTripId(id) ? id : null;
};

const getBagShareUrl = (id) =>
  `${WEB_BASE_URL}/${PATH_PREFIX}/${encodeURIComponent(id)}`;

// --- 표시 값 ---

// 영어·일본어에서는 한글이 든 색상을 빼고 무게만 둔다(BS-3).
const getDisplayColor = (gear, language) => {
  const color = readString(gear.color);

  if (language === GearLanguage.KOREAN) {
    return readString(gear.colorKorean) || color;
  }

  return hasHangul(color) ? "" : color;
};

const isGearRole = (value) => Object.values(GearRole).includes(value);

// 정한 값이 없거나 모르는 값이면 음식만 소모품이다.
const getGearRole = (role, groupKey) => {
  if (isGearRole(role)) {
    return role;
  }

  return groupKey === FOOD_KEY ? GearRole.CONSUMABLE : GearRole.CARRIED;
};

const toGearRow = (gear, language) => {
  const groupKey = getCategoryGroup(readString(gear.category)).key;
  const unitWeight = readOptionalWeight(gear.weight);
  const quantity = readQuantity(gear.quantity);

  return {
    name: getDisplayName(gear, language) || BAG_SHARE_TEXT[language].unnamedGear,
    brand: getDisplayBrand(gear, language),
    color: getDisplayColor(gear, language),
    // weight 는 수량을 곱한 무게다(BS-10). 모르면 둘 다 null.
    weight: unitWeight === null ? null : multiplyWeight(unitWeight, quantity),
    unitWeight,
    quantity,
    groupKey,
    role: getGearRole(gear.role, groupKey),
  };
};

const sumWeight = (rows) => rows.reduce((total, row) => total + (row.weight || 0), 0);

// 장비가 있는 카테고리만 앱 칩 순서로. 묶음 안은 보이는 이름순.
export const buildGearGroups = (gears, language) => {
  const collator = new Intl.Collator(language, {numeric: true});
  const rows = readArray(gears).map((gear) => toGearRow(gear, language))
      .sort((left, right) => collator.compare(left.name, right.name));

  return GROUP_ORDER
      .map((key) => ({
        key,
        label: getGroupLabel(key, language),
        rows: rows.filter((row) => row.groupKey === key),
      }))
      .filter((group) => group.rows.length > 0)
      .map((group) => ({...group, weight: sumWeight(group.rows)}));
};

// 핵심 장비 구성에 적을 수량. 여러 종류가 섞인 묶음은 어느 장비의 수량인지 알 수 없어 적지 않는다.
const getPartQuantity = (rows) => (rows.length === 1 ? rows[0].quantity : 1);

// 구성 막대와 표: 배낭·텐트·침낭·매트는 `핵심 장비` 하나로 묶고 구성(parts)을 남긴다. 무거운 순. 무게를 하나도 모르면 빈 목록.
export const buildBreakdown = (groups, language) => {
  const total = groups.reduce((sum, group) => sum + group.weight, 0);

  if (total <= 0) {
    return [];
  }

  const baseGroups = groups.filter((group) => BASE_GROUPS.includes(group.key));
  const entries = groups.filter((group) => !BASE_GROUPS.includes(group.key));

  if (baseGroups.length > 0) {
    entries.unshift({
      key: BASE_KEY,
      label: BAG_SHARE_TEXT[language].base,
      weight: baseGroups.reduce((sum, group) => sum + group.weight, 0),
      parts: baseGroups.map(({key, label, weight, rows}) =>
        ({key, label, weight, quantity: getPartQuantity(rows)})),
    });
  }

  return entries
      .sort((left, right) => right.weight - left.weight)
      .map(({key, label, weight, parts = []}, index) => ({
        key,
        label,
        weight,
        parts,
        percentage: weight / total * 100,
        color: PALETTE[index % PALETTE.length],
      }));
};

// 총 무게에서 착용·소모품을 뺀 기본 무게. 저장된 총 무게가 더 작으면 0.
// 소수 무게를 빼고 남는 오차가 `<1 oz` 로 보이지 않게 0.01g 에서 반올림한다.
const buildRoleWeights = (groups, totalWeight) => {
  const filterRole = (role) => groups.reduce((rows, group) =>
    rows.concat(group.rows.filter((row) => row.role === role)), []);
  // 착용은 한 개만 착용이고 나머지는 배낭에 넣은 것이다. 소모품은 수량 전부다(BS-10).
  const wornWeight = filterRole(GearRole.WORN)
      .reduce((total, row) => total + (row.unitWeight || 0), 0);
  const consumableWeight = sumWeight(filterRole(GearRole.CONSUMABLE));
  const restWeight = Math.round((totalWeight - wornWeight - consumableWeight) * 100) / 100;

  return {baseWeight: Math.max(0, restWeight), wornWeight, consumableWeight};
};

// 읽은 배낭 → 화면이 쓰는 값. 총 무게는 저장값이 먼저고, 읽을 수 없으면 장비 합이다.
export const buildBagView = (bag, language) => {
  const groups = buildGearGroups(bag.gears, language);
  const storedWeight = readOptionalWeight(bag.weight);
  const totalWeight = storedWeight === null ? sumWeight(groups) : storedWeight;

  return {
    name: readString(bag.name) || BAG_SHARE_TEXT[language].fallbackName,
    period: formatDateRange(bag.startDate, bag.endDate, language),
    totalWeight,
    ...buildRoleWeights(groups, totalWeight),
    gearCount: groups.reduce((count, group) => count + group.rows.length, 0),
    groups,
    breakdown: buildBreakdown(groups, language),
  };
};

export const buildBagShareMeta = (id, view, language) => {
  const heaviest = view.groups
      .filter((group) => group.weight > 0)
      .sort((left, right) => right.weight - left.weight)
      .slice(0, PREVIEW_GROUP_LIMIT)
      .map((group) => `${group.label} ${formatPreviewWeight(group.weight, language)}`);

  return {
    title: `${view.name} · ${formatPreviewTotal(view.totalWeight, language)}`,
    description: truncateDescription(
        [BAG_SHARE_TEXT[language].gearCount(view.gearCount), ...heaviest].join(" · ")),
    url: getBagShareUrl(id),
    robots: ROBOTS,
  };
};

// --- 본문 ---

const renderHeader = (language, unit) => {
  const links = GEAR_LANGUAGES.map((entry) => {
    const href = `?lang=${entry}${unit ? `&unit=${unit}` : ""}`;

    return `<a href="${escapeHtml(href)}" hreflang="${entry}" lang="${entry}"` +
      `${entry === language ? ` aria-current="page"` : ""}>` +
      `${escapeHtml(GEAR_TEXT[entry].languageName)}</a>`;
  }).join("");

  return `<header class="bs-header">` +
    `<a class="bs-wordmark" href="${escapeHtml(GEAR_TEXT[language].homePath)}">` +
    `<img src="/logo.png" alt="useless" width="102" height="20" /></a>` +
    `<nav class="bs-languages" aria-label="${escapeHtml(BAG_SHARE_TEXT[language].languageLabel)}">` +
    `${links}</nav></header>`;
};

const renderFooter = (language) =>
  `<footer class="bs-footer"><p>${escapeHtml(BAG_SHARE_TEXT[language].footer)}</p>` +
  `<p>${escapeHtml(GEAR_TEXT[language].siteIntro)}</p>` +
  `<div class="bs-stores"><a href="${escapeHtml(APP_STORE_URL)}">App Store</a>` +
  `<a href="${escapeHtml(PLAY_STORE_URL)}">Google Play</a></div></footer>`;

const renderBannerLink = (platform, url, label) =>
  `<a class="bs-install" data-platform="${platform}" href="${escapeHtml(url)}" hidden>` +
  `${escapeHtml(label)}</a>`;

// 휴대폰 앱 설치 배너. 숨긴 채로 그리고 스크립트가 기기에 맞는 버튼과 함께 보인다.
const renderBanner = (language) => {
  const text = BAG_SHARE_TEXT[language];

  return `<aside class="bs-banner" aria-label="useless" hidden><div class="bs-banner-inner">` +
    `<button type="button" aria-label="${escapeHtml(text.bannerClose)}">` +
    `<svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" ` +
    `stroke-width="1.75" stroke-linecap="round" aria-hidden="true">` +
    `<path d="M1.5 1.5l11 11M12.5 1.5l-11 11" /></svg></button>` +
    `<img src="/icon.png" alt="" width="40" height="40" />` +
    `<div class="bs-banner-text"><p class="bs-banner-name">useless</p>` +
    `<p class="bs-banner-body">${escapeHtml(text.bannerBody)}</p></div>` +
    renderBannerLink("android", BANNER_PLAY_STORE_URL, text.bannerInstall) +
    renderBannerLink("ios", APP_STORE_URL, text.bannerInstall) +
    `</div></aside>${BANNER_SCRIPT}`;
};

// data-bag-share-state: ok·not-found·error. SPA 라우트(BagShareRouteView)는 이 본문이 있으면 그리지 않는다.
const wrapPage = ({
  language, unit, state, mainHtml, bannerHtml = "", footerHtml = "", scriptHtml = "",
}) =>
  `<div id="${STATIC_ROOT_ID}" data-bag-share-state="${state}" ` +
  `data-unit="${unit || WeightUnit.GRAM}">` +
  `${bannerHtml}${scriptHtml ? UNIT_SCRIPT : ""}${renderHeader(language, unit)}` +
  `<main>${mainHtml}</main>${footerHtml}${scriptHtml}</div>`;

const renderWeight = (gramText, ounceText) =>
  `<span class="bs-num bs-g">${escapeHtml(gramText)}</span>` +
  `<span class="bs-num bs-oz">${escapeHtml(ounceText)}</span>`;

// 스크립트가 없으면 누를 수 없으므로 숨겨 두고 스크립트가 보인다.
const renderUnitToggle = (language) => {
  const buttons = [[WeightUnit.GRAM, "kg·g"], [WeightUnit.OUNCE, "lb·oz"]]
      .map(([value, label]) =>
        `<button type="button" data-unit-value="${value}" aria-pressed="false">` +
        `<span>${label}</span></button>`).join("");

  return `<div class="bs-units" role="group" ` +
    `aria-label="${escapeHtml(BAG_SHARE_TEXT[language].unitLabel)}" hidden>${buttons}</div>`;
};

const renderTotalWeight = (grams) =>
  renderWeight(formatKilograms(grams), formatPoundOunces(grams));

// 총 무게 아래 한 줄(BS-9). 착용·소모품이 모두 0 이면 총 무게와 같아 그리지 않는다.
const renderRoleWeights = (view, language) => {
  const text = BAG_SHARE_TEXT[language];
  const parts = [[text.worn, view.wornWeight], [text.consumables, view.consumableWeight]]
      .filter(([, weight]) => weight > 0);

  if (parts.length === 0) {
    return "";
  }

  const piecesHtml = [[text.baseWeight, view.baseWeight], ...parts].map(([label, weight]) =>
    `<span>${escapeHtml(label)} ${renderTotalWeight(weight)}</span>`).join(" · ");

  return `<p class="bs-roles">${piecesHtml}</p>`;
};

const renderCategoryWeight = (grams) =>
  renderWeight(formatCategoryWeight(grams), formatPoundOunces(grams));

// `820g`, `×2 820g`. 2개 이상인데 무게를 모르거나 0 이면 `×2` 만.
const renderPartWeight = ({weight, quantity}) => {
  if (!hasMultiple(quantity)) {
    return renderCategoryWeight(weight);
  }

  return formatQuantity(quantity) + (weight > 0 ? ` ${renderCategoryWeight(weight)}` : "");
};

// 핵심 장비의 구성. 구분점은 앞 조각의 오른쪽 여백에 두어 줄이 점으로 시작하거나 점만 남지 않는다.
const renderBreakdownParts = (parts) => {
  if (parts.length === 0) {
    return "";
  }

  const piecesHtml = parts.map((part, index) =>
    `<span>${escapeHtml(part.label)} ${renderPartWeight(part)}` +
    `${index < parts.length - 1 ? ` <span class="bs-separator">·</span>` : ""}</span>`).join(" ");

  return `<p class="bs-parts">${piecesHtml}</p>`;
};

const renderBreakdownRow = (entry) =>
  `<li><span class="bs-dot" style="background:${entry.color}"></span>` +
  `<div class="bs-entry"><div class="bs-entry-line">` +
  `<span class="bs-entry-name">${escapeHtml(entry.label)}</span> ` +
  `<span class="bs-entry-values">${renderCategoryWeight(entry.weight)} ` +
  `<span class="bs-percent">${Math.round(entry.percentage)}%</span></span></div>` +
  `${renderBreakdownParts(entry.parts)}</div></li>`;

const renderBreakdown = (breakdown, language) => {
  if (breakdown.length === 0) {
    return "";
  }

  // 무게가 0 인 묶음은 막대에 자리(간격)를 만들지 않고 표에만 둔다.
  const segments = breakdown.filter((entry) => entry.weight > 0).map((entry) =>
    `<span style="flex-grow:${entry.percentage.toFixed(3)};` +
    `background:${entry.color}"></span>`).join("");

  // list-style 을 끄면 Safari 가 목록으로 읽지 않아 role 을 적는다.
  return `<div class="bs-bar" aria-hidden="true">${segments}</div>` +
    `<ul class="bs-legend" role="list" ` +
    `aria-label="${escapeHtml(BAG_SHARE_TEXT[language].breakdownLabel)}">` +
    `${breakdown.map(renderBreakdownRow).join("")}</ul>`;
};

const getRoleLabel = ({role, quantity}, language) => {
  const text = BAG_SHARE_TEXT[language];
  const labels = {
    [GearRole.WORN]: hasMultiple(quantity) ? text.wornOne : text.worn,
    [GearRole.CONSUMABLE]: text.consumable,
  };

  return labels[role] || "";
};

// 큰 글자에서 `착용 1개` 가 중간에 끊기지 않게 라벨을 묶는다.
const renderRoleLabel = (row, language) => {
  const label = getRoleLabel(row, language);

  return label ? `<span class="bs-role">${escapeHtml(label)}</span>` : "";
};

// 장비 행의 무게 조각: `180g`, `60g × 3`. 2개 이상인데 무게를 모르거나 0 이면 `×3` 만.
const renderRowWeights = ({weight, unitWeight, quantity}) => {
  if (!hasMultiple(quantity)) {
    return weight === null ? [] : [renderWeight(formatGrams(weight), formatOunces(weight))];
  }

  if (!unitWeight) {
    return [`<span class="bs-num">${formatQuantity(quantity)}</span>`];
  }

  return [
    renderWeight(formatGrams(weight), formatOunces(weight)),
    renderWeight(
        formatUnitQuantity(formatGrams(unitWeight), quantity),
        formatUnitQuantity(formatOunces(unitWeight), quantity)),
  ];
};

const renderGearRow = (row, language) => {
  const pieces = [
    ...renderRowWeights(row),
    escapeHtml(row.color),
    renderRoleLabel(row, language),
  ].filter((piece) => piece.length > 0);

  return `<li>${row.brand ? `<p class="bs-label">${escapeHtml(row.brand)}</p>` : ""}` +
    `<p class="bs-name">${escapeHtml(row.name)}</p>` +
    `${pieces.length > 0 ? `<p class="bs-meta">${pieces.join(" · ")}</p>` : ""}</li>`;
};

const getGroupAnchor = (group) => `gear-${group.key}`;

// 소계를 모르거나 0 이면 이름만 둔다.
const renderGroupTitle = (group) =>
  `<h3 class="bs-group-title"><span>${escapeHtml(group.label)}</span>` +
  `${group.weight > 0 ? ` <span>${renderCategoryWeight(group.weight)}</span>` : ""}</h3>`;

const renderGears = (view, language) => {
  const text = BAG_SHARE_TEXT[language];
  const countHtml = `<h2 class="bs-count">${escapeHtml(text.gearCount(view.gearCount))}</h2>`;

  if (view.gearCount === 0) {
    return `<div class="bs-sticky">${countHtml}</div>` +
      `<p class="bs-message">${escapeHtml(text.empty)}</p>`;
  }

  const chips = view.groups.map((group) =>
    `<a href="#${getGroupAnchor(group)}"><span>${escapeHtml(group.label)}</span></a>`).join("");
  const sections = view.groups.map((group) =>
    `<section class="bs-group" id="${getGroupAnchor(group)}">` +
    renderGroupTitle(group) +
    `<ul>${group.rows.map((row) => renderGearRow(row, language)).join("")}</ul></section>`).join("");

  return `<div class="bs-sticky">${countHtml}` +
    `<nav class="bs-chips" aria-label="${escapeHtml(text.categories)}">${chips}</nav></div>` +
    sections;
};

export const renderBagBody = (view, language, unit = null) => wrapPage({
  language,
  unit,
  state: BagSharePageState.OK,
  mainHtml: `<h1 class="bs-title">${escapeHtml(view.name)}</h1>` +
    `${view.period ? `<p class="bs-date">${escapeHtml(view.period)}</p>` : ""}` +
    `<div class="bs-summary"><div>` +
    `<p class="bs-label">${escapeHtml(BAG_SHARE_TEXT[language].totalWeight)}</p>` +
    `<p class="bs-total">${renderTotalWeight(view.totalWeight)}</p></div>` +
    `${renderUnitToggle(language)}</div>${renderRoleWeights(view, language)}` +
    `${renderBreakdown(view.breakdown, language)}${renderGears(view, language)}`,
  bannerHtml: renderBanner(language),
  footerHtml: renderFooter(language),
  scriptHtml: PAGE_SCRIPT,
});

// --- 지표(BS-7) ---

const GA_PAGE_TITLE = "bag-share";
const GA_CONFIG_PATTERN = /gtag\s*\(\s*(["'])config\1/g;
const GA_PLAIN_CONFIG_PATTERN = /gtag\s*\(\s*(["'])config\1\s*,\s*(["'])([\w-]+)\2\s*\)/g;
const SCRIPT_PATTERN = /<script\b[^>]*>[\s\S]*?<\/script\s*>/gi;

const countMatches = (text, pattern) => (text.match(pattern) || []).length;

// <title> 에 배낭 이름이 있어 GA 가 그대로 가져간다. 고정 제목을 config 앞의 set 으로 두어
// 첫 page_view 와 뒤따르는 자동 이벤트에 모두 쓰게 한다.
// 아는 꼴이 아닌 config 가 하나라도 있으면 이름이 새지 않게 GA 스크립트를 뺀다.
export const fixAnalyticsTitle = (template) => {
  const configCount = countMatches(template, GA_CONFIG_PATTERN);

  if (configCount > 0 && configCount === countMatches(template, GA_PLAIN_CONFIG_PATTERN)) {
    return template.replace(GA_PLAIN_CONFIG_PATTERN, (_match, _quote, _idQuote, id) =>
      `gtag('set', {page_title: '${GA_PAGE_TITLE}'}); ` +
      `gtag('config', '${id}', {page_title: '${GA_PAGE_TITLE}'})`);
  }

  return template.replace(SCRIPT_PATTERN, (script) =>
    (/googletagmanager\.com|google-analytics\.com|\bgtag\b|\bdataLayer\b/.test(script) ? "" : script));
};

// --- 응답(순수 함수). {status, html} ---

const renderPage = ({template, language, meta, bodyHtml}) => {
  const base = template ||
    buildMinimalTemplate().split(`${WEB_BASE_URL}/logo.JPG`).join(SITE_IMAGE_URL);
  const page = injectPage(prepareTemplate(fixAnalyticsTitle(base), language), meta, bodyHtml);

  return insertBeforeHeadEnd(
      page, `<link rel="stylesheet" href="${NUMBER_FONT_URL}" />\n    ${BAG_SHARE_STYLE}`);
};

export const buildBagShareResponse = ({template, id, bag, language, unit = null}) => {
  const view = buildBagView(bag, language);

  return {
    status: 200,
    html: renderPage({
      template,
      language,
      meta: buildBagShareMeta(id, view, language),
      bodyHtml: renderBagBody(view, language, unit),
    }),
  };
};

const buildNoticeHtml = ({template, language, unit, state, title, message, actionHtml}) =>
  renderPage({
    template,
    language,
    meta: {title: `${title} | useless`, description: message, url: `${WEB_BASE_URL}/`, robots: ROBOTS},
    bodyHtml: wrapPage({
      language,
      unit,
      state,
      mainHtml: `<h1 class="bs-title">${escapeHtml(title)}</h1>` +
        `<p class="bs-message">${escapeHtml(message)}</p>${actionHtml}`,
    }),
  });

// 없는 배낭·공유하지 않은 배낭·잘못된 주소가 모두 같은 본문이다(BS-2). 주소를 본문에 넣지 않는다.
export const buildBagShareNotFoundResponse = (template, language, unit = null) => ({
  status: 404,
  html: buildNoticeHtml({
    template,
    language,
    unit,
    state: BagSharePageState.NOT_FOUND,
    title: BAG_SHARE_TEXT[language].notFoundTitle,
    message: BAG_SHARE_TEXT[language].notFoundBody,
    actionHtml: `<a class="bs-action" href="${escapeHtml(GEAR_TEXT[language].homePath)}">` +
      `${escapeHtml(GEAR_TEXT[language].homeLabel)}</a>`,
  }),
});

export const buildBagShareErrorResponse = (template, language, unit = null) => ({
  status: 503,
  html: buildNoticeHtml({
    template,
    language,
    unit,
    state: BagSharePageState.ERROR,
    title: BAG_SHARE_TEXT[language].errorTitle,
    message: BAG_SHARE_TEXT[language].errorBody,
    // 빈 주소는 지금 주소(쿼리 포함)를 다시 연다.
    actionHtml: `<a class="bs-action" href="">${escapeHtml(BAG_SHARE_TEXT[language].retry)}</a>`,
  }),
});

// --- 읽기 ---

const chunk = (values, size) =>
  Array.from({length: Math.ceil(values.length / size)}, (_, index) =>
    values.slice(index * size, (index + 1) * size));

// 있는 문서만 [{id, data}] 로.
const readDocuments = async (firestore, collection, ids, fieldMask) => {
  const chunks = await Promise.all(chunk(ids, GEAR_READ_CHUNK_SIZE).map(async (chunkIds) => {
    const snapshots = await firestore.getAll(
        ...chunkIds.map((id) => collection.doc(id)), {fieldMask});

    return chunkIds
        .map((id, index) => ({id, snapshot: snapshots[index]}))
        .filter(({snapshot}) => snapshot.exists)
        .map(({id, snapshot}) => ({id, data: snapshot.data()}));
  }));

  return chunks.reduce((all, documents) => all.concat(documents), []);
};

const readBagDocuments = async (firestore, id) => {
  const [snapshot] = await firestore.getAll(
      firestore.collection("bag").doc(id), {fieldMask: BAG_FIELDS});
  const bag = snapshot.exists ? snapshot.data() : null;

  // 공유하지 않은 배낭이면 장비를 읽지 않고 멈춘다.
  if (!bag || bag.shared !== true) {
    return null;
  }

  const gearIds = [...new Set(readArray(bag.gears).filter(isValidGearKey))];

  if (gearIds.length > 0 && !isValidGearKey(bag.userId)) {
    throw new Error("shared bag has no owner");
  }

  const documents = gearIds.length > 0 ?
    await readDocuments(firestore,
        firestore.collection("users").doc(bag.userId).collection("gears"),
        gearIds, GEAR_FIELDS) :
    [];

  return {bag, documents};
};

// --- 카탈로그 이름 보충(BS-3). 영어·일본어에서 한글 이름·색상만 바꾼다 ---

const hasHangulName = (gear, language) => hasHangul(getDisplayName(gear, language));

const getColorText = (gear) => readString(gear.color) || readString(gear.colorKorean);

// 주인이 고친 이름·색상은 카탈로그의 한글 값과 달라서 그대로 남는다.
export const fillFromCatalog = (gear, catalog, language) => {
  const getKoreanName = (source) => readString(source.nameKorean) || readString(source.name);
  const catalogName = getDisplayName(catalog, language);
  const catalogColor = readString(catalog.color);
  const isNameFilled = hasHangulName(gear, language) &&
    getKoreanName(gear) === getKoreanName(catalog) &&
    catalogName.length > 0 && !hasHangul(catalogName);
  const isColorFilled = hasHangul(getColorText(gear)) &&
    getColorText(gear) === readString(catalog.colorKorean) &&
    catalogColor.length > 0 && !hasHangul(catalogColor);

  return {
    ...gear,
    ...(isNameFilled ? {name: catalogName, nameJapanese: catalogName} : {}),
    ...(isColorFilled ? {color: catalogColor} : {}),
  };
};

// 읽지 못하면 원래 이름으로 그린다. 던지지 않는다.
const fillCatalogNames = async (firestore, documents, language, timeoutMs) => {
  const ids = language === GearLanguage.KOREAN ? [] : documents
      .filter(({data}) => hasHangulName(data, language) || hasHangul(getColorText(data)))
      .map(({id}) => id);

  if (ids.length === 0) {
    return documents;
  }

  try {
    const entries = await withTimeout(
        readDocuments(firestore, firestore.collection(GEAR_COLLECTION), ids, CATALOG_FIELDS),
        timeoutMs, "gear catalog read");
    const catalogById = new Map(entries.map(({id, data}) => [id, data]));

    return documents.map(({id, data}) => ({
      id,
      data: catalogById.has(id) ? fillFromCatalog(data, catalogById.get(id), language) : data,
    }));
  } catch (error) {
    logger.warn("bagSharePages catalog read failed", {error: error.message});

    return documents;
  }
};

// 배낭에 저장된 장비 구분. 없거나 모르는 값이면 null(기본값은 화면 값을 만들 때 정한다).
const readStoredRole = (gearRoles, gearId) => {
  const isReadable = gearRoles !== null && typeof gearRoles === "object" &&
    Object.hasOwn(gearRoles, gearId);

  return isReadable && isGearRole(gearRoles[gearId]) ? gearRoles[gearId] : null;
};

// 장비 문서에 이 여행에서 정한 구분과 수량을 붙인다.
const attachTripFields = ({id, data}, {gearRoles, gearQuantities}) => {
  const role = readStoredRole(gearRoles, id);

  return {
    ...data,
    ...(role === null ? {} : {role}),
    ...toQuantityField(readGearQuantity(gearQuantities, id)),
  };
};

// 공유한 배낭과 장비의 표시 필드만. 없거나 공유하지 않았으면 null, 읽기 실패는 던진다.
export const createSharedBagReader = ({
  getFirestore = () => admin.firestore(),
  timeoutMs = READ_TIMEOUT_MS,
  catalogTimeoutMs = CATALOG_READ_TIMEOUT_MS,
} = {}) =>
  async (id, language = GearLanguage.KOREAN) => {
    const firestore = getFirestore();
    const result = await withTimeout(
        readBagDocuments(firestore, id), timeoutMs, "shared bag read");

    if (!result) {
      return null;
    }

    // 보충은 위 제한 시간 밖에서 따로 잰다. 늦어도 배낭 읽기 실패(503)가 되지 않는다.
    const documents = await fillCatalogNames(
        firestore, result.documents, language, catalogTimeoutMs);
    const {name, weight, startDate, endDate} = result.bag;

    return {
      name, weight, startDate, endDate,
      gears: documents.map((document) => attachTripFields(document, result.bag)),
    };
  };

// --- 처리기 ---

export const createBagShareHandler = ({readTemplate, readSharedBag}) => {
  const readBag = async (id, language) => {
    if (!id) {
      return {bag: null, isFailed: false};
    }

    try {
      return {bag: await readSharedBag(id, language), isFailed: false};
    } catch (error) {
      // 배낭 이름·주소는 남기지 않는다.
      logger.error("bagSharePages read failed", {error: error.message});

      return {bag: null, isFailed: true};
    }
  };

  return async (req, res) => {
    res.set("Cache-Control", BAG_SHARE_CACHE_CONTROL);
    res.set("Vary", "Accept-Language");
    res.set("X-Robots-Tag", ROBOTS);

    if (req.method !== "GET" && req.method !== "HEAD") {
      res.set("Allow", "GET, HEAD");
      res.status(405).send("Method Not Allowed");

      return;
    }

    const query = req.query || {};
    const language = resolveLanguage(query.lang, (req.headers || {})["accept-language"]);
    const unit = resolveUnit(query.unit);
    const id = parseBagShareId(req.path);
    const [template, {bag, isFailed}] = await Promise.all([readTemplate(), readBag(id, language)]);

    const getResponse = () => {
      if (isFailed) {
        return buildBagShareErrorResponse(template, language, unit);
      }

      if (!bag) {
        return buildBagShareNotFoundResponse(template, language, unit);
      }

      return buildBagShareResponse({template, id, bag, language, unit});
    };

    const {status, html} = getResponse();

    res.set("Content-Type", "text/html; charset=utf-8");
    res.status(status).send(html);
  };
};

// 배낭 공유 페이지. GET·HEAD 외 405.
export const bagSharePages = onRequest({
  region: REGION,
  maxInstances: MAX_INSTANCES,
}, createBagShareHandler({
  readTemplate: getTemplate,
  readSharedBag: createSharedBagReader(),
}));
