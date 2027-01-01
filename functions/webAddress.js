// 웹 주소 상수(docs/landing/DomainMigrationSpec.md). 다른 모듈을 import 하지 않아
// groupInviteHtml.js 와 campSpotPages.js 가 순환 없이 함께 쓴다.

// 대표 주소. canonical·og:url·사이트맵에 쓴다(DOM-1).
export const WEB_BASE_URL = "https://nothinguseless.com";

// Hosting 기본 주소. 배포된 index.html(템플릿)은 여기서 읽는다. 새 도메인의 DNS·인증서에
// 문제가 생겨도 공유 링크가 열리게 한다(DOM-4b).
export const HOSTING_ORIGIN = "https://lessismore-7e070.web.app";
