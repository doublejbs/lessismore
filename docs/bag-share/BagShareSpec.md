# 배낭 공유 페이지 스펙 (`/bag-share/:id`)

| 항목 | 내용 |
|---|---|
| 목적 | 앱의 `공유` 링크를 받은 사람이 앱 없이 배낭을 본다. 앱 배낭 상세와 같은 디자인, 보는 사람의 언어·단위로 보여 준다 (2026-12-29 사용자 요청) |
| 코드 | `functions/bagSharePages.js`(처리기·HTML), `functions/bagSharePageText.js`(문구), `src/bag-share/component/BagShareRouteView.tsx`(SPA 자리) |
| 기준 | 앱 레포 `components/bag-detail/*`, `constants/DesignTokens.ts`, `specs/BagDetail.md` BD-7, `specs/DataModel.md` §1 |

## BS-1 서버 렌더링

- Hosting `/bag-share/**` → 함수 `bagSharePages`(asia-northeast3). 여행·장비 공개 페이지와 같은 방식으로 `<head>`와 본문을 서버가 그린다. 앱 번들은 싣지 않는다(`gearPages.prepareTemplate`).
- GET·HEAD 외 405. 주소가 `/bag-share/{id}` 형식이 아니거나 id가 잘못되면 404.
- 언어가 요청 헤더로 갈리고 공유를 끄면 바로 닫혀야 하므로 캐시하지 않는다: `Cache-Control: private, no-store`, `Vary: Accept-Language`.
- 템플릿을 못 받으면 최소 HTML로 그린다.
- SPA에 `/bag-share/:id` 라우트는 남긴다. 서버 본문이 없을 때(로컬 개발)만 다시 시도를 안내한다. 옛 SPA 공유 화면 코드와 그 화면만 쓰던 훅은 지운다.

## BS-2 공개 범위

- `bag/{id}`의 `shared === true`일 때만 보여 준다. 없는 배낭과 공유하지 않은 배낭은 **같은 404 안내**다(존재 여부를 알리지 않는다). `reviewShared`만 켜진 배낭은 웹에 열지 않는다(기존과 같다).
- 장비는 `users/{userId}/gears`에서 배낭에 담긴 id만, 표시에 쓰는 필드만 읽는다: `name, nameKorean, nameJapanese, company, companyKorean, weight, category, color, colorKorean`. 문서가 없는 id는 건너뛴다.
- 응답 HTML에 `userId`·장비 id·사용률·메모·사진 주소를 넣지 않는다.
- **장비 사진은 보여 주지 않는다**(앱 DataModel §1 비공개 원칙 — 올린 본인 화면에만). 옛 웹 화면은 주인이 올린 사진을 보여 줬다.
- 읽기 실패는 503 + 다시 시도 안내. 404로 보이지 않게 한다.
- 모든 응답은 `noindex, follow`.

## BS-3 언어

- 한국어·영어·일본어. 순서: `?lang=ko|en|ja` → `Accept-Language`(q값 순) → 헤더가 없으면 한국어. 셋 다 아닌 언어는 영어.
- 머리 오른쪽에 `한국어 · English · 日本語` 링크(`?lang=`). 현재 언어는 `aria-current`. `unit` 값은 유지한다.
- 장비 이름·브랜드는 `gearProductName.js`의 `getDisplayName`·`getDisplayBrand`, 카테고리는 `gearPageText.js`의 `getGroupLabel`. 배낭 이름은 주인이 쓴 그대로.
- 색상: 한국어는 `colorKorean || color`, 그 밖은 `color`. 영어·일본어에서 한글이 든 색상은 빼고 무게만 둔다.
- 날짜는 앱과 같다: `2026.09.12 ~ 2026.09.13` / `Sep 12, 2026 – Sep 13, 2026` / `2026/09/12～2026/09/13`. 하루면 하나만. 날짜가 없거나 읽을 수 없으면 줄을 그리지 않는다(오늘 날짜를 지어내지 않는다).
  - 앱은 만든 사람의 현지 시각을 ISO(UTC)로 저장하고 시간대는 남기지 않는다. 분·초·밀리초가 모두 0이면 달력에서 고른 현지 자정으로 보고 12시간을 더한 UTC 날짜를 쓴다(UTC-11~+12에서 맞다). 그 밖(기본값인 현재 시각)은 서울 날짜로 읽는다 — 해외에서 만든 배낭은 하루 다를 수 있다.
  - 보는 사람의 시간대로 바꾸지 않는다. 서울 자정으로 저장된 배낭이 미국에서 하루 이르게 보인다.

## BS-4 단위

- `kg·g` ↔ `lb·oz` 전환. 총 무게는 kg/lb 소수 둘째 자리까지(끝의 0은 지운다, 앱과 같다), 장비는 g(저장값) / oz 소수 첫째 자리.
- 처음 값: `?unit=g|oz` → 이전에 고른 값(localStorage) → 브라우저 언어가 `en-US`면 oz → g.
- 서버는 두 값을 모두 그리고 스크립트가 보이는 쪽을 고른다. 스크립트가 꺼져 있으면 g가 보인다. localStorage를 못 써도 동작한다.
- 전환 버튼은 `aria-pressed`를 갖는다.

## BS-5 화면 (앱 배낭 상세와 같은 순서)

1. 머리: `useless` 워드마크(홈 링크) + 언어 링크.
2. 배낭 이름 22/28 semibold, 날짜 14/20 회색 `#767676`.
3. `총 무게` 라벨 13/18 회색 + 값 30/34 Archivo Narrow 700. 오른쪽에 단위 전환.
4. 구성 막대(높이 10, 모서리 5, 간격 2)와 범례(점 8, 13/18 회색, `베이스 62%`). 배낭·텐트·침낭·매트는 `베이스`로 묶는다. 색은 앱 `BagDetailSummaryView`의 PALETTE, 무거운 순.
5. `장비 N개`와 카테고리 칩(모서리 10, 비선택 `#F2F2F2`+잉크, 선택 잉크+흰 글자, 간격 6). 스크롤해도 위에 붙는다. 누르면 그 묶음으로 가고, 스크롤하면 보이는 묶음의 칩이 선택된다. 순서는 앱 `BagDetailFilterManager`.
6. 카테고리 묶음: 라벨 14/20 bold 회색. 행은 브랜드 13/18 회색 → 이름 16/22 medium → `652g · 색상` 14/20 잉크(숫자는 Archivo Narrow). 행 사이 헤어라인 `#EDEDED`, 첫 행은 없음, 위아래 패딩 14. 묶음 안은 이름순.
7. 꼬리: `useless로 만든 배낭이에요` + 앱 소개 한 줄 + App Store·Google Play 링크(캠페인 `bag_share`, 위치 `server_page`). 작게 두고 라임 버튼은 쓰지 않는다.

- 지면 순백, 그림자 없음, 좌우 24, 본문 최대 폭 560. 잉크 `#1A1A1A`.
- 누르는 것은 높이 44 이상, 키보드 포커스 표시. `prefers-reduced-motion`이면 부드러운 스크롤을 쓰지 않는다.
- 장비가 없으면 막대·칩 없이 `담긴 장비가 없어요`.
- 무게가 없거나 숫자가 아닌 장비는 무게 조각을 뺀다(합계에는 0).
- 총 무게는 `bag.weight`, 읽을 수 없으면 장비 합.

## BS-6 링크 미리보기

- 제목: `영알 · 4.35kg`. 영어는 `영알 · 4.35 kg (9.59 lb)`. 이름이 없으면 `배낭`/`Pack`/`バックパック`.
- 설명: 장비 수 + 무거운 카테고리 3개. `장비 11개 · 텐트 1.2kg · 침낭 0.8kg · 배낭 0.7kg`. 영어도 kg로 쓴다. 100g 미만은 g로 쓴다(`0kg`가 되지 않게).
- 이미지는 사이트 기본(`og-image.png`). 주소는 `lang`·`unit`을 뺀 원래 주소.
- 404·503의 미리보기에는 배낭 이름을 넣지 않는다.

## BS-7 지표

- 배낭 이름은 주인이 쓴 글이라 GA로 보내지 않는다. `<title>`에 이름이 있으므로 이 페이지는 `page_title`을 고정값 `bag-share`로 보낸다.

## 검증 체크리스트

- [ ] 공유 배낭: ko·en·ja 각각 문구·이름·날짜가 맞는다, `?lang`이 헤더를 이긴다
- [ ] 단위 전환이 총 무게·모든 행에 적용되고 새로고침해도 유지된다
- [ ] 비공유·없는 id·잘못된 id가 같은 404 본문, 읽기 실패는 503
- [ ] HTML에 userId·장비 id·사진 주소가 없다, 이름의 `<script>`가 이스케이프된다
- [ ] 장비 30개 초과, 장비 0개, 무게 없는 장비, 날짜 없는 배낭
- [ ] 390px·1280px에서 가로 넘침이 없다
