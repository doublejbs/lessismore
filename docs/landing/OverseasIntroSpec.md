# 영어·일본어 소개 페이지에 앱 화면 넣기 (`/en/`, `/ja/`)

> 상태: `[구현됨]` (2026-12-30 승인, 2026-12-31 배포). 한국어 소개 페이지(`AppIntroSpec.md`)의 모양을 따른다. 주소·제목·설명·구조화 데이터·언어 연결은 그대로 둔다.

## 목적

지금 두 페이지는 글만 있어 앱이 어떻게 생겼는지 알 수 없다. 기능 설명 옆에 그 언어의 실제 앱 화면을 보여 준다.

## 요구사항

- **OI-1** 새 주소를 만들지 않고 `/en/`과 `/ja/`를 고친다. 자바스크립트 없이 보이는 정적 HTML을 유지한다.
- **OI-2** 순서: 첫 문장과 스토어 버튼 → 화면이 있는 기능 5개 → 글로만 적는 기능 3개 → 알아둘 점 → 관련 페이지 → 스토어 버튼 한 번 더.
- **OI-3** 화면이 있는 기능은 넓은 화면에서 글과 화면을 나란히 두고 좌우를 번갈아 놓는다. 휴대폰에서는 글 아래에 화면을 둔다.
- **OI-4** 화면은 최신 앱에서 새로 찍는다. 영어는 lb/oz, 일본어는 kg/g. 예시 여행과 예시 장비만 쓰고, 다른 사용자의 글·사진·이름과 장비 사진은 넣지 않는다.
- **OI-5** 그룹·커뮤니티는 다른 사용자의 내용이 나오므로 글로만 적는다. 한국어판에만 있는 박지 지도는 넣지 않는다.
- **OI-6** 첫 화면 이미지만 바로 읽고 나머지는 `loading="lazy"`. 크기를 적어 화면이 밀리지 않게 하고, `alt`는 그 언어로 쓴다. 375px에서 가로 스크롤이 없어야 한다.

## 문안

| 화면 | 영어 | 일본어 |
| --- | --- | --- |
| 여행 상세 | **See your pack weight** — Make a gear list for each trip and useless adds up the weight for you: total, base, worn and consumable, with a breakdown by category. | **荷物の重さを自動で合計** — 旅ごとにギアリストを作ると総重量・ベースウェイト・着用・消耗品の重量を自動で計算し、カテゴリ別の重量も表示します。 |
| 창고 | **All your gear in one place** — See the name, brand and weight of everything you own. You can write notes and sort the list. | **持っているギアをまとめて管理** — 名前・ブランド・重量を一覧で確認できます。メモや並べ替えにも対応しています。 |
| 검색 | **Find gear by name or brand** — Search a catalog of more than 50,000 items, or add your own. | **ギアを名前やブランドで検索** — 5万点以上のカタログから追加できます。見つからないものは自分で登録できます。 |
| 패킹 | **Check it off as you pack** — See what’s left, and get a packing reminder the day before you leave. | **パッキングしながらチェック** — 残りを確認でき、出発前日には通知が届きます。 |
| LighterPack 가져오기 | **Bring in a LighterPack list** — Paste a LighterPack share link to import the list. | **LighterPackのリストを読み込み** — LighterPackの共有リンクを貼り付けると、リストを取り込めます。 |

글로만 적는 기능: 날씨 예보, 그룹, 다른 사람의 여행·커뮤니티. 지금 문안을 쓰되 날씨 항목은 패킹 설명을 빼고 제목을 `Check the forecast` / `天気予報を確認`으로 바꾼다. 템플릿 저장은 알아둘 점에 적는다(`You can save a gear list as a template and use it again.` / `リストはテンプレートとして保存し、次の旅でも使えます。`).

## 화면 파일

`public/en/app/`, `public/ja/app/`에 `trip.webp`, `warehouse.webp`, `search.webp`, `packing.webp`, `import.webp`(각 720×1472). iPhone 17 Pro Max 시뮬레이터에서 2026-12-30 최신 코드와 예시 데이터로 찍고 상태 표시줄을 잘라 냈다. 표시 폭은 최대 300px, 모서리 28px, 헤어라인 1px, 그림자 없음.
