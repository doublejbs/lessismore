# 자체 도메인 이전 스펙 (2026-12-31 승인)

대표 주소를 `https://lessismore-7e070.web.app`에서 `https://nothinguseless.com`으로 바꾼다.
목적은 구글이 사이트맵과 페이지를 읽게 하는 것이다(12/31 실측: 색인 4쪽, 사이트맵 4개 모두 "가져올 수 없음").
무료 하위 도메인이 원인이라는 것은 추정이며, 이전이 색인을 보장하지 않는다.

## 바꾸는 것
- **DOM-1** 대표 주소는 `nothinguseless.com`(www 없음). `www`는 대표 주소로 넘긴다.
- **DOM-2** 검색용 페이지의 canonical·hreflang·og:url·구조화 데이터를 새 주소로 바꾼다.
  대상: 소개, FAQ, LighterPack, 무게 페이지(ko·en·ja), 장비·브랜드, 박지, 여행 페이지.
- **DOM-3** 사이트맵, robots.txt, llms.txt, IndexNow 주소를 새 주소로 바꾼다.
- **DOM-4** 서버 함수의 주소 상수는 `functions/webAddress.js` 한 곳으로 모은다(`WEB_BASE_URL` 새 주소, `HOSTING_ORIGIN` 옛 주소). 순환 import를 피하려고 별도 파일로 둔다.
- **DOM-4b** 함수가 배포된 `index.html`을 읽어 오는 주소(템플릿)는 옛 주소로 둔다. 새 도메인의 인증서·DNS 문제가 옛 공유 링크까지 막지 않게 한다.
- **DOM-5** 정해진 경로가 아닌 주소는 404로 답한다. 지금은 200으로 첫 화면이 나온다.
  `firebase.json`의 `**` rewrite를 SPA 경로별 rewrite로 바꾸고, `public/404.html`(한·영·일 안내, 첫 화면·앱 설치 링크, noindex)을 둔다.
  옛 웹앱 경로(`/bag`, `/warehouse`, `/search`, `/custom`)는 `/app-install`로 301 한다.
  `src/App.tsx`의 경로(공유, 로그인, 관리, 약관, 개인정보 등)는 그대로 열려야 한다.

## 그대로 두는 것
- **DOM-6** 옛 주소는 계속 열린다. 이미 공유된 배낭·장비·그룹 링크, 스토어에 등록된 주소, `app-ads.txt`가 쓴다.
  같은 Hosting 사이트라 주소별 301을 걸 수 없으므로 canonical로 새 주소를 알린다.
- **DOM-7** 로그인용 `authDomain`과 앱의 지도 스타일 주소는 바꾸지 않는다.
- **DOM-8** `noindex` 공유 페이지의 검색 제외는 유지한다.

## 앱 (2단계)
- **DOM-9** 새 주소가 안정된 뒤 `constants/WebLinks.ts`의 `WEB_BASE_URL`을 바꾼다. OTA로 가능하고 배포는 따로 승인받는다.
  앱이 공유하는 링크가 도메인 갱신에 묶이므로 자동 연장을 켠 뒤에 한다(`useless.my`는 2026-07 폐기한 전례가 있다).

## 순서
1. 사용자가 도메인 구매, 자동 연장 설정
2. Firebase Hosting에 커스텀 도메인 등록 → 표시된 DNS 값을 가비아에 입력 → 인증서 확인
3. Firebase Auth 허용 도메인에 새 주소 추가(웹 로그인용)
4. 코드 변경, 테스트, 리뷰 → 승인 뒤 배포. **새 주소가 HTTPS 200인 것을 확인한 뒤에만**, 함수 먼저 → Hosting 나중(장비 페이지 캐시 24시간에 옛 canonical이 남지 않게). 배포 전에는 새 도메인으로 장비 페이지를 열지 않고, 배포 뒤 표본의 canonical을 확인한 다음 사이트맵을 제출한다
5. Search Console·Bing·네이버 등록, 사이트맵 제출, IndexNow
6. 1주 뒤 사이트맵 읽힘과 색인 수 확인

## 확인 항목
- [ ] 새 주소에서 소개·장비·박지·FAQ가 200, canonical이 자기 자신(새 주소)
- [ ] 사이트맵의 모든 주소가 새 주소, 표본 40개가 200
- [ ] 없는 경로는 404, 기존 SPA 경로는 200
- [ ] 옛 주소의 공유 링크·지도 파일·`app-ads.txt`가 200
- [ ] 새 주소에서 웹 로그인 동작(사용자 확인)
