# 박지 공개 페이지 검색 노출 스펙 (`/camp-share/:id`, `/camp-spots`)

| 항목 | 내용 |
| --- | --- |
| 상태 | 구현 (2026-12-04) — 운영 배포·서치 콘솔 제출 전 |
| 원 스펙 | 앱 레포 `lessismore-app` `specs/CampSite.md` CS-7(공유 웹 랜딩)·CS-10(사진 크레딧), `specs/DataModel.md` DM-17(`camp-spot`) |
| 코드 | 함수 `functions/campSpotPages.js`, 색인 설정 `functions/campSpotIndexing.json`, 리라이트 `firebase.json`, 웹 랜딩 `src/camp-share/`, 목록 라우트 `src/camp-spots/`, GA 헬퍼 `src/utils/Analytics.ts` |

> 목적: 광고 없이 검색 유입이 생기는지 4~8주 시험한다. 박지 페이지를 검색엔진이 **JS 없이** 읽을 수 있게 하고,
> **어떤 박지를 색인에 내보낼지는 사용자가 설정 파일로 정한다**(기본값: 아무것도 색인하지 않음).

## 1. 방식 — 함수가 HTML을 만든다

- 그룹 초대(`/group/**` → `groupInviteHtml`, [GroupInviteLandingSpec.md](../group/GroupInviteLandingSpec.md) §7)와 같은 방식이다. 빌드 시 사전 렌더링은 쓰지 않는다 — 박지가 Firestore에 추가될 때마다 웹을 다시 빌드·배포해야 하기 때문이다.
- 함수 `campSpotPages`(asia-northeast3) 하나가 아래 경로를 받는다(`firebase.json`에서 `**` 리라이트보다 앞).

| 경로 | 내용 |
| --- | --- |
| `/camp-share/{id}` | 박지 상세 |
| `/camp-spots` | 지역 목록(색인 대상 박지가 있는 지역만) |
| `/camp-spots/{region}` | 지역별 박지 목록 |
| `/sitemap.xml` | 사이트맵 색인(§7) |
| `/sitemap-pages.xml` | 박지·여행·정적 페이지 사이트맵(§7) |

- `public/sitemap.xml`은 **지운다** — Hosting은 정적 파일을 리라이트보다 먼저 서빙하므로 남아 있으면 함수가 호출되지 않는다. `robots.txt`는 그대로 둔다(`Sitemap:` 줄이 같은 URL을 가리킨다).
- HTML 페이지는 배포된 `index.html`을 템플릿으로 가져와(5분 캐시, `groupInviteHtml`과 같은 규칙) `<head>` 태그를 바꾸고, `<div id="root"></div>` **앞에** 서버가 만든 본문 `<main id="camp-spot-static">`을 넣는다. SPA 번들·GA 태그는 템플릿에 있는 그대로 로드된다.
  - 템플릿을 못 가져오면 같은 본문을 담은 최소 HTML(GA 태그 포함, SPA 없음)을 돌려준다. 이때 상세의 `앱에서 보기`는 스토어 링크로 떨어진다.
  - 템플릿도 못 가져오고 본문을 그릴 수 없는 경우(SPA가 대신 안내할 수 없음): 404(문서 없음·모르는 지역·모르는 경로)는 최소 HTML + `noindex` + `박지 정보를 찾을 수 없어요.`, Firestore 읽기 실패는 최소 HTML + `noindex` + `잠시 후 다시 시도해 주세요`.
  - 에뮬레이터(`FUNCTIONS_EMULATOR=true`)에서는 템플릿을 `CAMP_SPOT_TEMPLATE_URL` 환경 변수(기본 `http://127.0.0.1:5000/index.html`)에서 가져온다.
- 모든 Firestore 접근은 **읽기 전용**이다(`camp-spot`, `status == 'active'`). 전체 목록은 인스턴스 메모리에 10분 캐시한다(532건 규모 — 캐시 미스마다 1회 전량 읽기). 템플릿·목록 모두 진행 중인 읽기를 동시 요청이 공유하고, 실패하면 공유를 비운다.
  - 색인 설정이 `enabled !== true`이고 `includeIds`가 비어 있으면 색인 대상이 0건임이 확정이므로 **목록을 읽지 않는다**(색인 대상 = `[]`).
  - 목록 읽기 타임아웃: 목록·사이트맵 경로 10초, 상세의 관련 링크용 3초.
- 응답 캐시: 정상 HTML(404 포함) `public, max-age=300, s-maxage=600`, 사이트맵·사이트맵 색인 `public, max-age=600, s-maxage=3600`. **에러·폴백 응답**(Firestore 읽기 실패 `noindex` 페이지, 템플릿을 못 가져와 만든 최소 HTML, 읽기 실패 시 박지를 뺀 사이트맵, 장비 요약이 없을 때의 사이트맵 색인)은 `public, max-age=60, s-maxage=60` — 일시 장애가 CDN에 오래 남지 않게 한다.
- `GET`·`HEAD` 외 메서드는 405(`Allow: GET, HEAD`).

**알려진 제약**

- 배포 직후 최대 5분(템플릿 캐시) + CDN 10분 동안 함수가 옛 템플릿을 쓸 수 있다. 옛 템플릿은 옛 SPA 번들을 가리키므로 그동안 상세의 `앱에서 보기`(포털 CTA)가 뜨지 않을 수 있다.

## 2. 색인 대상 — 허용 목록 (`functions/campSpotIndexing.json`)

```json
{
  "enabled": false,
  "sources": ["curated"],
  "excludeKeywords": [],
  "includeIds": ["g1vAXSt5e0pQ8UYSBaZu", "…"],  // 53개 — 아래 결정 기록
  "excludeIds": []
}
```

판정 `isIndexable(id, spot, config)` — 아래 순서로 처음 걸리는 규칙이 결정한다.

1. `status !== 'active'` → 제외
2. `excludeIds`에 있음 → 제외
3. `includeIds`에 있음 → **색인** (`enabled`와 무관 — 손으로 고른 몇 곳만 켤 때)
4. `enabled === false` → 제외
5. `source`가 `sources`에 없음 → 제외 (기본 `["curated"]` — gocamping은 기본 제외)
6. `name`·`description`·`warnings` 중 하나가 `excludeKeywords`의 낱말을 포함 → 제외 (예: `["금지","통제","사유지","단속","불법"]`)
7. 그 밖 → 색인

- 설정을 바꾸려면 파일을 고쳐 함수를 다시 배포한다. 출발 기본값은 **색인 0건**(`includeIds` 빈 배열)이다.
- **결정 기록 (2026-12-04, 사용자)**: `굴업도 개머리언덕`(`g1vAXSt5e0pQ8UYSBaZu`, 인천·노지)과 `비양도`(`L61F6BGdM4JkaehpJqmM`, 제주·노지)를 `includeIds`로 색인한다. 둘 다 주의사항에 각각 `사유지`·`통제`가 있어 키워드 제외 대상이지만 손으로 넣기로 했다. 나머지 curated 공개 범위(`enabled`)는 미정이라 `false`를 유지한다.
  - 같은 날 `선자령`(`eCwfMtOW0Had75GJRQUt`)을 `includeIds`에 추가했다(사용자 결정).
  - 같은 날 큐레이션 **50곳을 추가**해 `includeIds`는 53곳이 됐다(사용자 결정, 전부 노지). 선정: 키워드 필터를 통과한 curated 84곳을 하나씩 웹 검색해 금지·제한 정보가 나온 30곳을 뺐다 — 국립공원 대피소 10곳, 국립공원 구역 8곳(사량도·소매물도·그림산·거문도·청산도·관매도·운여해변·파도리해변), 금지 명시 6곳(가평 용추계곡·덕풍계곡·빙계계곡·수주팔봉·물한계곡·선자령 — 선자령은 사용자 결정으로 예외 포함), 약한 제한 정보 6곳(삼포해변·아야진해변·하조대해변·연하계곡·적대봉·압록유원지). 보호구역 안일 가능성이 있는 4곳(동강 어라연·여차몽돌해변·증도·보길도)은 보류해 넣지 않았다. 색인 대상은 `includeIds`에 적은 곳뿐이다(`enabled: false`, `excludeKeywords: []` 유지).
- 색인 대상이 아닌 박지도 상세 페이지는 그대로 열린다(공유 링크·미리보기는 동작해야 한다). 다만 `robots`가 `noindex, follow`이고 사이트맵·목록·관련 링크에 나오지 않는다.

## 3. 박지 상세 `/camp-share/{id}`

- id: 경로의 두 번째 조각을 `decodeURIComponent`(앱이 `%3A` 등으로 인코딩해 보낸다, CS-7). 문서 id로 쓸 수 없으면 잘못된 링크.
- 문서 1건을 직접 읽는다(캐시 아님 — 공유 직후 보이는 값이 최신이어야 한다). 관련 링크(본문 6)는 목록(§1 캐시)에서 고르며, **목록 읽기만 실패하면 관련 섹션 전체를 생략**하고 나머지는 정상으로 낸다.

**`<head>`**

| 태그 | 값 |
| --- | --- |
| `<title>`·`og:title`·`twitter:title` | `{name} - {지역 라벨} {유형 라벨} \| USELESS` |
| `meta description`·`og:description`·`twitter:description` | `{지역 라벨} {city} {유형 라벨}. {description}` — 공백 정리 후 150자(코드포인트 기준)에서 자르고 `…` |
| `link rel=canonical`·`og:url`·`twitter:url` | `https://nothinguseless.com/camp-share/{encodeURIComponent(id)}` |
| `meta robots` | 색인 대상 `index, follow` / 아니면 `noindex, follow` |
| `og:image`·`twitter:image` | **템플릿 기본값(사이트 로고) 유지** — §6 |

- 유형 라벨: `campground` 야영장 · `shelter` 대피소 · `wild` 노지(웹 랜딩 `CampShare.ts`와 같은 표). 지역 라벨: `전남광주` → `전남·광주`, 그 밖은 원문.

**본문 (`<main id="camp-spot-static">`, JS 없이 읽힘)**

1. 사진(있을 때만) + 바로 아래 크레딧 한 줄(§6)
2. `<h1>` 이름 + 유형 배지(유형 라벨이 없으면 배지 생략), 지역(`{지역 라벨} {city}`), 태그(`#산` 등 — `CampShare.ts` 태그 표)
3. 주의사항 `warnings`(있으면 강조 박스) — 노지(`wild`)는 고정 문구 `노지 야영은 국립공원·상수원보호구역 등에서 금지될 수 있어요. 현장 안내와 관할 기관 공지를 꼭 확인하세요.`를 함께 낸다
4. 설명 `description`
5. CTA 자리 `<div id="camp-spot-cta"></div>` — SPA가 `앱에서 보기` 버튼을 채운다(§5)
6. 내부 링크: `{지역 라벨}의 다른 박지` — 같은 지역의 **색인 대상** 박지 최대 8개(자기 자신 제외, 이름순) → `/camp-share/{id}`, 그리고 `{지역 라벨} 박지 전체 보기` → `/camp-spots/{region}`, `지역별 박지` → `/camp-spots`. 지역 비교는 앞뒤 공백을 뺀 값으로 하며, 자기 지역이 비어 있으면 같은 지역 박지는 없는 것으로 본다. 같은 지역 색인 대상(자기 제외)이 없으면 이 섹션의 박지 목록·지역 링크는 생략하고 `지역별 박지` 링크만 둔다(색인 0건이면 그것도 생략)
7. 하단: useless 소개 한 줄 + 홈(`/`) 링크

**상태**

| 상태 | HTTP | 처리 |
| --- | --- | --- |
| 정상(active) | 200 | 위와 같음 |
| 문서 없음·비활성·잘못된 id | 404 | 템플릿 그대로 + `robots noindex`(SPA가 `박지 정보를 찾을 수 없어요`를 보여준다) |
| Firestore 읽기 실패 | 200 | 템플릿 그대로(+ `noindex`) — SPA가 클라이언트에서 다시 읽는다. 캐시 60초(§1) |

## 4. 목록 `/camp-spots`, `/camp-spots/{region}`

- 둘 다 **색인 대상 박지만** 보여준다.
- `/camp-spots`: 색인 대상이 있는 지역을 박지 수와 함께(`강원 (12)`), 지역명 가나다순. title `지역별 백패킹 박지 | USELESS`, description `지역별 백패킹 박지 — 노지·대피소·야영장 위치와 주의사항`. 색인 대상이 0건이면 200 + `noindex, follow` + `아직 공개된 박지가 없어요`.
- `/camp-spots/{region}`(`region`은 `camp-spot.region` 원문, 인코딩): 박지 이름순, 항목 = 이름 링크 + 유형 라벨 + `city`. 아래에 다른 지역 링크와 `지역별 박지`(→ `/camp-spots`) 링크. 지역 비교는 앞뒤 공백을 뺀 값으로 하고, 지역이 빈 박지는 어느 지역 목록에도 나오지 않는다. title `{지역 라벨} 백패킹 박지 {n}곳 | USELESS`, description `{지역 라벨}의 백패킹 박지 {n}곳 — 노지·대피소·야영장 위치와 주의사항`. 색인 대상 0건이거나 모르는 지역이면 404 + `noindex`.
- canonical: `/camp-spots`, `/camp-spots/{encodeURIComponent(region)}`. 끝 슬래시·쿼리는 무시하고 canonical은 슬래시 없는 형태.
- 목록 경로의 Firestore 읽기 실패는 상세와 같게 200 + 템플릿 그대로 + `noindex`(캐시 60초).
- 스토어 캠페인: `getCampaignByPathname`(`src/utils/StoreLinks.ts`)은 `/camp-spots`로 시작하는 경로를 `camp_share` 캠페인으로 본다(상단 앱 설치 배너 등).
- SPA: 두 경로를 라우트로 등록해 `*` → `/app-install` 리다이렉트를 막는다. 서버 본문이 있으면 아무것도 그리지 않고, 없으면(로컬 개발 등) `박지 목록을 불러올 수 없어요` + 홈 링크.

## 5. 웹 랜딩(SPA) — `앱에서 보기` 유지

- `CampShareView`는 서버 본문(`#camp-spot-cta`)이 있으면 **CTA만** 그 자리에 포털로 그린다(버튼 + `useless 앱이 없으면 앱스토어로 이동해요`). 같은 박지를 두 번 그리지 않는다. 서버 본문이 없으면 지금처럼 카드 전체를 그린다.
- 버튼 동작은 지금과 같다: `openAppScheme('lessismoreapp://camp-site/{id}', StoreCampaignType.CampShare)`.
- SPA 카드 경로도 사진 아래에 같은 크레딧 줄을 낸다(§6).
- 서버 본문(`#camp-spot-static`)이 있으면 `CampShareWrapper`는 박지 문서를 클라이언트에서 다시 읽지 않는다(`initialize` 생략) — 포털 CTA는 id만 있으면 된다.
- 초기화 동안 SPA의 `LoadingView`(100vh)가 서버 본문 **아래**에 잠깐 보일 수 있다 — 본문이 먼저 보이므로 허용한다.

**알려진 제약**

- Android 상단 앱 설치 배너(`AndroidAppBannerView`, fixed top)가 서버 본문 윗부분을 가릴 수 있다. 기존 SPA 카드도 같은 상황이라 이번 범위에서는 고치지 않는다.

## 6. 사진과 크레딧

- 사진 소스는 `camp-spot.imageUrl`(gocamping, 한국관광공사 고캠핑) 하나뿐이고, 공공누리 유형을 모른다(CS-10 §8 미해결). curated에는 사진이 없다.
- 본문에 사진을 낼 때는 **사진 바로 아래** `사진: 한국관광공사 고캠핑` 한 줄을 붙인다. 사진 위에 겹치지 않고 링크를 걸지 않는다(CS-10).
- **OG/트위터 이미지는 사이트 기본값을 쓴다.** 미리보기 카드는 크롭(변경)이 일어나 유형 확인 전엔 쓸 수 없다.

## 7. 사이트맵

- `/sitemap.xml`은 **사이트맵 색인**이다(2026-12-24, [GearPagesSpec.md](../gear/GearPagesSpec.md) GP-4): `/sitemap-pages.xml` + 장비 파일 `/sitemap-gear-{n}.xml`. 장비 파일은 `gearPages`가 그린다.
  - 장비 파일 수는 하루 한 번 만드는 장비 카탈로그 요약(GP-8)에서 센다. 요약을 2초까지만 기다리고, 없으면 `/sitemap-pages.xml`만 담아 `public, max-age=60, s-maxage=60`으로 돌려준다.
- `/sitemap-pages.xml` 항목: `/`와 정적 페이지(소개 `/en/`·`/ja/`, 질문 `/faq/`·`/en/faq/`·`/ja/faq/`, LighterPack 소개 `/lighterpack-alternative/`·`/en/lighterpack-alternative/`·`/ja/lighterpack-alternative/`, 장비 무게 안내 `/en/gear-weight/`·`/ja/gear-weight/`, 항상), 그리고 색인 대상이 1건 이상이면 `/camp-spots`, 색인 대상이 있는 각 `/camp-spots/{region}`(앞뒤 공백을 뺀 지역, 빈 지역 제외), 각 색인 대상 `/camp-share/{id}`(`lastmod` = `updatedAt` 날짜, 없으면 생략), 공유 여행 페이지(앱 레포 TripExchange TX-11).
- 박지가 추가·변경되면 다음 캐시 만료(최대 10분 + CDN 1시간) 뒤 반영된다. 재빌드가 필요 없다.
- Firestore 읽기에 실패하면 그 몫을 뺀 사이트맵을 돌려준다(빈 응답·5xx로 크롤러가 사이트맵을 버리지 않게). 이 응답은 `public, max-age=60, s-maxage=60`(§1).

## 8. 측정 (GA4 `G-NC0J0766BX`)

- 페이지 조회: 템플릿의 `gtag('config', …)`가 각 페이지 로드에서 `page_view`를 보낸다. 목록↔상세 링크는 일반 `<a>`(전체 페이지 로드)라 매번 `page_view`가 남는다. GA에서 `page_location`/`page_path` 접두사(`/camp-share/`, `/camp-spots`)로 구분한다.
- `앱에서 보기` 클릭: 이벤트 `click_camp_share_open_app`, 파라미터 `camp_spot_id`. `src/utils/Analytics.ts`의 `logEvent`(`window.gtag`가 없으면 아무것도 안 함)로 보낸다.

## 9. 검증 체크리스트

- [ ] 에뮬레이터에서 `curl /camp-share/{curated id}` → `<title>`, `meta description`, `og:*`, `canonical`, 본문(이름·유형·지역·설명·주의사항)이 HTML에 있다
- [ ] 기본 설정에서 모든 상세가 `noindex`, `/sitemap-pages.xml`은 `/`와 정적 페이지(+ 공유 여행)만
- [ ] 설정을 `enabled: true`로 바꾸면 curated만 `/sitemap-pages.xml`·목록에 나오고 gocamping은 안 나온다
- [ ] `excludeKeywords`·`includeIds`·`excludeIds`가 §2 순서대로 동작한다
- [ ] 없는 id → 404 + noindex, 모르는 지역 → 404
- [ ] 사진이 있는 박지는 크레딧 줄이 붙고, `og:image`는 기본값이다
- [ ] 이름·설명의 `<`, `&`, `"`가 이스케이프된다
- [ ] 브라우저에서 `앱에서 보기`가 한 번만 보이고 스킴 이동·스토어 폴백이 그대로다
- [ ] `functions` `npm test`·`npm run lint`, 루트 `npm run lint`·`npm run build` 통과

## 10. 사용자 결정 사항 (배포 전)

- 어떤 박지를 색인할지(`campSpotIndexing.json`) — curated 전체 / 키워드 제외 / 손으로 고른 목록. 현재는 손으로 고른 53곳(§2 결정 기록)만 색인한다.
- gocamping 사진 크레딧 문구와 공공누리 유형 확인.
- canonical 도메인 — `nothinguseless.com`(2026-12-31 이전, [DomainMigrationSpec](../landing/DomainMigrationSpec.md)). 주소는 `functions/webAddress.js`·`robots.txt`·`index.html`을 함께 바꾼다.
- 운영 배포(`firebase deploy --only functions:campSpotPages,hosting`)와 서치 콘솔·네이버 서치어드바이저 사이트맵 제출.
