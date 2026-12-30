# 영어 장비 무게 안내 페이지 (미국)

> 상태: `[제안]` (2026-12-30 구성안 승인, 배포 전). 공용 초안 `GearWeightGuideSpec.md`의 영어 부분을 대체한다. 형식과 규칙은 `JapanGearWeightSpec.md`를 따른다.

## 목적

백패킹 장비 무게를 영어로 찾는 사람에게 미국에서 파는 제품의 무게를 보여 주고, 앱에서 자기 목록을 만들게 한다. 검색 순위와 유입은 보장하지 않는다.

미국 구글 자동완성(2026-12-30): `how much should a backpacking tent weigh`, `how much should a backpacking backpack weigh`, `how much should a backpacking sleeping pad weigh`, `backpacking tent weight 2 person`, `sleeping bag weight for backpacking`, `big 3 backpacking weight`, `backpacking gear weight calculator`, `copper spur ul2 weight`.

## 요구사항

- UW-1 주소는 `/en/gear-weight/`. 정적 HTML, canonical은 자기 자신. 일본어 페이지와 제품이 달라 번역본이 아니므로 hreflang은 넣지 않는다.
- UW-2 무게는 `lb oz`를 먼저, g를 뒤에 쓴다. 합계는 제조사 oz 표기를 더한 값이다.
- UW-3 제조사 공식 페이지에서 확인한 값만 쓴다. g은 제조사가 적은 값을 쓰고, 적지 않은 제품(Kelty Cosmic Down 20)만 환산한다. 접속을 막는 제조사(Osprey)는 싣지 않는다.
- UW-4 텐트는 펙과 주머니를 뺀 무게로 맞춘다. 트레킹 폴이 필요한 텐트는 표시한다.
- UW-5 `average`라고 쓰지 않는다. 추천·순위로 쓰지 않는다. "should weigh" 질문에는 정해진 기준이 없다고 답하고 표의 범위를 보인다.
- UW-6 중앙값은 2인용 텐트·침낭·매트만 쓰고, 한국·일본에서 파는 제품 비중이 높다고 밝힌다.
- UW-7 질문·답은 본문과 같은 문구로 `FAQPage` JSON-LD를 넣는다.
- UW-8 스토어 링크 두 곳, 캠페인 `en_gear_weight`. 화면 이미지는 lb/oz가 보이는 영어 여행 화면 한 장.
- UW-9 `/en/`, `/en/faq/`, `/en/lighterpack-alternative/`, `/en/gear*` 푸터에서 연결하고 사이트맵과 `llms.txt`에 넣는다.
- UW-10 375px 폭에서 가로 스크롤 없이 읽힌다.

## 문안

- title: `Backpacking Gear Weight: Tents, Packs, Sleeping Bags & Pads`
- h1: `How much does backpacking gear weigh?`
- lead: `In the two examples below, a pack, a one-person tent, a sleeping bag and a pad add up to 6 lb 1.3 oz (2.8 kg) and 8 lb 7 oz (3.8 kg). Clothing, cooking gear, food and water are not included.`

- description: `Manufacturer-listed weights for backpacking tents, packs, sleeping bags and pads in pounds, ounces and grams, with two example setups at 6 lb 1.3 oz and 8 lb 7 oz.`

16 oz 미만은 `13 oz`, 그 이상은 `1 lb 10.2 oz` 꼴로 쓴다. 무게 칸은 lb·oz를 굵게, g을 아래 작은 글씨로 쓴다.

### h2 `Two example setups`

표: 열 `Gear / Lighter example / Heavier example`. 값은 아래 "예시 두 벌".
문장: `Both sleeping bags are labeled 20°F by their makers, but brands don't all rate temperature the same way. Tent weights leave out stakes. The X-Mid 1 pitches with trekking poles, which are not included in the total. Totals are added up in ounces.`
이어서 스토어 링크.

### h2 `Backpacking tent weight`

문장: `Weights leave out stakes and stuff sacks where the maker lists them separately. Brands use different terms, such as minimum weight and trail weight, so small differences may come from what is counted.`
h3 `One-person tents`, h3 `Two-person tents`. 표: 열 `Tent / Weight`. 작은 글씨: `Trekking poles required`, `Minimum weight`, `Trail weight`. Duplex는 `Trekking poles required. Blue or olive fabric`, X-Mid Pro 2는 `Trekking poles required. Silnylon floor`.
문장: `The median of the 75 two-person tents in the useless catalog is about 3.9 lb (1.8 kg). Some catalog weights include stakes and stuff sacks.`

### h2 `Sleeping bag weight`

문장: `Compare bags with a similar temperature rating. Lighter bags are often less warm.`
표: 열 `Sleeping bag / Temperature / Weight`. 온도는 제조사가 제품에 붙인 표기(`30°F`, `20°F`). 작은 글씨로 길이.
문장: `The median of the 670 sleeping bags in the catalog is about 2.5 lb (1.1 kg).`

### h2 `Backpack weight`

문장: `These are empty pack weights. Some makers count outside pockets in the volume and others don't, so compare volumes with care.`
표: 열 `Pack / Volume / Weight`. 작은 글씨로 사이즈.

### h2 `Sleeping pad weight`

표: 열 `Pad / Type / Weight`. Type은 `Air, R 4.5`, `Foam, R 2` 꼴. Ether Light XR은 R값을 확인하지 않아 `Air`만 쓴다.
문장: `The median of the 333 pads in the catalog is about 1.5 lb (680 g).`

### h2 `Add up your own gear`

문장: `useless is an app that adds up your pack weight as you add gear.`
1. `In Warehouse, the list of gear you own, tap the add button and search for a product. If it's in the catalog, its weight is filled in.`
2. `If it isn't there, enter the name and weight yourself.`
3. `Create a trip and add the gear you're taking to see the total and the weight of each category.`
이미지: `public/en/gear-weight/trip.webp`(780×900), alt `A trip in useless showing the total weight and the weight of each category in pounds and ounces`. 이어서 스토어 링크. `The English version is free and shows ads.`

### h2 `Frequently asked questions`

1. `How much should a backpacking tent weigh?` — `There is no set number. The one-person tents on this page weigh 1 lb 10.2 oz to 2 lb, and the two-person tents weigh 1 lb 1.8 oz to 3 lb 5 oz. The lightest two-person tents here use trekking poles instead of tent poles.`
2. `How much should an empty backpacking pack weigh?` — `The 55 to 68 liter packs on this page weigh 1 lb 5.8 oz to 3 lb 2 oz empty. Check the maker's load limit as well as the weight.`
3. `What are the big three in backpacking?` — `Your pack, your shelter and your sleep system. The sleep system is usually a sleeping bag or quilt plus a pad.`
4. `What is base weight?` — `The weight of your packed gear without consumables such as food, water and fuel, and without what you wear. In useless you can mark gear as worn or consumable to see your base weight separately.`

### h2 `About these weights`

- `Product weights are the values listed on each manufacturer's website on December 30, 2026. useless did not weigh the products. Where a maker lists only pounds and ounces, the metric weight is converted. Makers round pounds and grams separately, so the two may not match exactly.`
- `Actual weight can vary with size, color and production run.`
- `A median is the middle value when catalog products are sorted by weight. The catalog has many products sold in Korea and Japan, so it is not an average of the US market.`

### h2 `Related pages`

`/en/gear` `Gear weights by brand` · `/en/lighterpack-alternative/` `LighterPack alternative and list import` · `/en/` `About useless` · `/en/faq/` `Frequently asked questions`

다른 페이지에서 거는 링크 문구: `Backpacking gear weights`

## 예시 두 벌 (침낭은 둘 다 제조사 표기 20°F)

| | Lighter example | Heavier example |
| --- | --- | --- |
| Pack | Durston Kakwa 55 (M) 31.5 oz | Kelty Asher 55 3 lb 2 oz |
| Tent | Durston X-Mid 1 26.2 oz | Big Agnes Copper Spur UL1 2 lb |
| Bag | Feathered Friends Swallow UL 20 26.6 oz | Kelty Cosmic Down 20 2 lb 7 oz |
| Pad | Therm-a-Rest NeoAir XLite NXT 13 oz | Therm-a-Rest Z Lite Sol 14 oz |
| Total | 97.3 oz = 6 lb 1.3 oz | 135 oz = 8 lb 7 oz |

## 공식 확인 값 (2026-12-30)

| 종류 | 제품 | 무게 | 조건 | 출처 |
| --- | --- | --- | --- | --- |
| 1P | Durston X-Mid 1 | 26.2 oz / 745 g | 플라이+이너, 트레킹 폴 필요 | durstongear.com |
| 1P | NEMO Hornet OSMO 1P | 1 lb 13 oz / 822 g | minimum | nemoequipment.com |
| 1P | Big Agnes Copper Spur UL1 | 2 lb / 911 g | trail | bigagnes.com |
| 2P | Zpacks Duplex Classic | 17.8 oz / 504 g | 올리브·블루 원단, 트레킹 폴 필요 | zpacks.com |
| 2P | Durston X-Mid Pro 2 | 19.9 oz / 565 g | 실나일론 바닥, 트레킹 폴 필요 | durstongear.com |
| 2P | Gossamer Gear The Two | 28.15 oz / 798 g | 본체, 트레킹 폴 필요 | gossamergear.com |
| 2P | Durston X-Mid 2 | 31.3 oz / 890 g | 플라이+이너, 트레킹 폴 필요 | durstongear.com |
| 2P | NEMO Hornet OSMO 2P | 2 lb 1 oz / 948 g | minimum | nemoequipment.com |
| 2P | Big Agnes Copper Spur UL2 | 2 lb 10 oz / 1.18 kg | trail | bigagnes.com |
| 2P | MSR Hubba Hubba LT 2 | 3 lb / 1.36 kg | minimum | cascadedesigns.com |
| 2P | NEMO Dagger OSMO 2P | 3 lb 5 oz / 1.51 kg | minimum | nemoequipment.com |
| 침낭 | Sea to Summit Spark 30°F | 17.4 oz / 493 g | Regular, 표의 열 순서 확인 | seatosummit.com |
| 침낭 | Feathered Friends Swallow UL 20 | 26.6 oz / 754 g | Regular (공식 표기 1 lb 10.6 oz) | featheredfriends.com |
| 침낭 | Western Mountaineering UltraLite 20°F | 1 lb 13 oz / 820 g | 6'0" | westernmountaineering.com |
| 침낭 | NEMO Disco 30°F | 1 lb 15 oz / 880 g | 남성용 Regular, minimum | nemoequipment.com |
| 침낭 | Kelty Cosmic Down 20 | 2 lb 7 oz / 1.11 kg | Regular, kg은 환산 | kelty.com |
| 배낭 | Zpacks Arc Haul Ultra 60L | 21.8 oz / 619 g | Short 등판, S 벨트 | zpacks.com |
| 배낭 | HMG Southwest 55 | 30.8 oz / 874 g | 흰색, M | hyperlitemountaingear.com |
| 배낭 | Durston Kakwa 55 | 31.5 oz / 895 g | Ultra 200X, M | durstongear.com |
| 배낭 | Gossamer Gear Mariposa 60 | 34.7 oz / 983 g | M, S/M 곡선 벨트 | gossamergear.com |
| 배낭 | ULA Circuit | 38.5 oz / 1,092 g | 68L | ula-equipment.com |
| 배낭 | Kelty Asher 55 | 3 lb 2 oz / 1.42 kg | 55L | kelty.com |
| 매트 | NEMO Tensor Trail Regular Mummy | 13 oz / 369 g | 에어, R 2.8, minimum weight | nemoequipment.com |
| 매트 | Therm-a-Rest NeoAir XLite NXT Regular | 13 oz / 370 g | 에어, R 4.5 | cascadedesigns.com |
| 매트 | Therm-a-Rest Z Lite Sol Regular | 14 oz / 410 g | 폼, R 2.0 | cascadedesigns.com |
| 매트 | NEMO Tensor All-Season Regular Mummy | 14.1 oz / 400 g | 에어, R 5.4, minimum weight | nemoequipment.com |
| 매트 | NEMO Switchback Regular | 14.5 oz / 415 g | 폼, R 2.0 | nemoequipment.com |
| 매트 | Sea to Summit Ether Light XR Regular | 16.6 oz / 470 g | 에어 | seatosummit.com |
| 매트 | Big Agnes Rapide SL 20×72 | 18 oz / 510 g | 에어, R 4.8 | bigagnes.com |

구현 전에 다시 확인한 결과: Feathered Friends Swallow UL 30은 공식 페이지의 oz(1 lb 7.4 oz)와 g(633 g)이 서로 달라 뺐다. NEMO Disco 30은 Regular 값인 1 lb 15 oz로 고쳤다.

중앙값(`JapanGearWeightSpec.md` 집계): 2인용 텐트 75개 약 3.9 lb, 침낭 670개 약 2.5 lb, 매트 333개 약 1.5 lb.
