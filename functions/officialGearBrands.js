// 브랜드별 공식 사이트(앱 스펙 GearDetail.md GD-5b). 2026-12-31에 열리는 것을 확인한 주소만 있다 — 짐작으로 더하지 않는다.
// 키는 company를 소문자 [a-z0-9]만 남긴 값이다.

// 다른 표기 → 키.
export const OFFICIAL_BRAND_ALIASES = {
  westenmountaineering: "westernmountaineering",
  hyperlitemountaingear: "hmg",
  durston: "durstongear",
};

// home: 나라별 공식 홈. productHosts: 제품 페이지 호스트(하위 도메인 포함) → 나라.
export const OFFICIAL_BRANDS = {
  "arcteryx": {
    home: {
      us: "https://arcteryx.com/us/en",
      jp: "https://arcteryx.jp/",
    },
    productHosts: {
      "arcteryx.com": "us",
      "arcteryx.jp": "jp",
    },
  },
  "veilance": {
    home: {
      us: "https://arcteryx.com/us/en/c/veilance",
      jp: "https://arcteryx.jp/",
    },
    productHosts: {},
  },
  "montbell": {
    home: {
      jp: "https://www.montbell.jp/",
      hq: "https://www.montbell.jp/",
    },
    productHosts: {
      "webshop.montbell.jp": "jp",
    },
  },
  "blackdiamond": {
    home: {
      us: "https://blackdiamondequipment.com/",
    },
    productHosts: {
      "blackdiamondequipment.com": "us",
    },
  },
  "snowpeak": {
    home: {
      us: "https://www.snowpeak.com/",
      jp: "https://www.snowpeak.co.jp/",
    },
    productHosts: {
      "snowpeak.com": "us",
      "snowpeak.co.jp": "jp",
    },
  },
  "fjallraven": {
    home: {
      us: "https://www.fjallraven.com/us/en-us/",
      jp: "https://www.fjallraven.jp/",
    },
    productHosts: {
      "fjallraven.com": "hq",
      "fjallraven.jp": "jp",
    },
  },
  "scarpa": {
    home: {
      us: "https://us.scarpa.com/",
      hq: "https://scarpa.com/",
    },
    productHosts: {
      "us.scarpa.com": "us",
      "scarpa.com": "hq",
    },
  },
  "cotopaxi": {
    home: {
      us: "https://www.cotopaxi.com/",
      jp: "https://cotopaxi.jp/",
    },
    productHosts: {
      "cotopaxi.com": "us",
      "cotopaxi.jp": "jp",
    },
  },
  "helinox": {
    home: {
      us: "https://helinox.com/",
      jp: "https://helinox.co.jp/",
    },
    productHosts: {
      "helinox.com": "us",
      "helinox.co.jp": "jp",
      "helinox.co.kr": "hq",
    },
  },
  "sierradesigns": {
    home: {
      us: "https://sierradesigns.com/",
    },
    productHosts: {
      "sierradesigns.com": "us",
    },
  },
  "rab": {
    home: {
      us: "https://rab.equipment/us/",
    },
    productHosts: {
      "rab.equipment": "hq",
    },
  },
  "patagonia": {
    home: {
      us: "https://www.patagonia.com/home/",
      jp: "https://www.patagonia.jp/home/",
    },
    productHosts: {
      "patagonia.com": "us",
      "patagonia.jp": "jp",
    },
  },
  "seatosummit": {
    home: {
      us: "https://seatosummit.com/",
    },
    productHosts: {
      "seatosummit.com": "hq",
    },
  },
  "exped": {
    home: {
      us: "https://www.expedusa.com/",
      hq: "https://www.exped.com/",
    },
    productHosts: {
      "expedusa.com": "us",
      "exped.com": "hq",
    },
  },
  "madrock": {
    home: {
      us: "https://madrock.com/",
    },
    productHosts: {
      "madrock.com": "us",
    },
  },
  "msr": {
    home: {
      us: "https://cascadedesigns.com/",
      jp: "https://e-mot.co.jp/msr/",
    },
    productHosts: {
      "cascadedesigns.com": "us",
    },
  },
  "thermarest": {
    home: {
      us: "https://cascadedesigns.com/",
    },
    productHosts: {
      "cascadedesigns.com": "us",
    },
  },
  "bigagnes": {
    home: {
      us: "https://www.bigagnes.com/",
    },
    productHosts: {
      "bigagnes.com": "us",
    },
  },
  "ciele": {
    home: {
      us: "https://cieleathletics.com/",
    },
    productHosts: {
      "cieleathletics.com": "hq",
    },
  },
  "hmg": {
    home: {
      us: "https://hyperlitemountaingear.com/",
    },
    productHosts: {
      "hyperlitemountaingear.com": "us",
    },
  },
  "gsioutdoors": {
    home: {
      us: "https://gsioutdoors.com/",
    },
    productHosts: {
      "gsioutdoors.com": "us",
    },
  },
  "palante": {
    home: {
      us: "https://palantepacks.com/",
    },
    productHosts: {
      "palantepacks.com": "us",
    },
  },
  "karma8a": {
    home: {
      us: "https://karma8a.com/",
    },
    productHosts: {
      "karma8a.com": "hq",
    },
  },
  "sungod": {
    home: {
      us: "https://www.sungod.co/",
    },
    productHosts: {
      "sungod.co": "hq",
    },
  },
  "vango": {
    home: {
      hq: "https://www.vango.co.uk/",
    },
    productHosts: {
      "vango.co.uk": "hq",
    },
  },
  "7mesh": {
    home: {
      us: "https://7mesh.com/",
    },
    productHosts: {
      "7mesh.com": "hq",
    },
  },
  "trangia": {
    home: {
      hq: "https://trangia.se/en/",
    },
    productHosts: {
      "trangia.se": "hq",
    },
  },
  "hilleberg": {
    home: {
      hq: "https://hilleberg.com/eng/",
    },
    productHosts: {
      "hilleberg.com": "hq",
    },
  },
  "mysteryranch": {
    home: {
      us: "https://www.mysteryranch.com/",
    },
    productHosts: {
      "mysteryranch.com": "us",
    },
  },
  "nalgene": {
    home: {
      us: "https://nalgene.com/",
    },
    productHosts: {
      "nalgene.com": "us",
    },
  },
  "naturehike": {
    home: {
      hq: "https://www.naturehike.com/",
    },
    productHosts: {
      "naturehike.com": "hq",
    },
  },
  "valandre": {
    home: {
      hq: "https://www.valandre.com/",
    },
    productHosts: {
      "valandre.com": "hq",
    },
  },
  "altra": {
    home: {
      us: "https://www.altrarunning.com/en-us",
    },
    productHosts: {
      "altrarunning.com": "us",
    },
  },
  "newbalance": {
    home: {
      us: "https://www.newbalance.com/",
    },
    productHosts: {
      "newbalance.com": "us",
    },
  },
  "hestra": {
    home: {
      hq: "https://www.hestragloves.com/",
    },
    productHosts: {
      "hestragloves.com": "hq",
    },
  },
  "mountainhardwear": {
    home: {
      us: "https://www.mountainhardwear.com/",
      jp: "https://www.mountainhardwear.jp/",
    },
    productHosts: {
      "mountainhardwear.com": "us",
      "mountainhardwear.jp": "jp",
    },
  },
  "salomon": {
    home: {
      us: "https://www.salomon.com/en-us",
      jp: "https://salomon.jp/",
    },
    productHosts: {
      "salomon.com": "hq",
      "salomon.jp": "jp",
    },
  },
  "ula": {
    home: {
      us: "https://www.ula-equipment.com/",
    },
    productHosts: {
      "ula-equipment.com": "us",
    },
  },
  "deuter": {
    home: {
      us: "https://www.deuter.com/us-en",
    },
    productHosts: {
      "deuter.com": "hq",
    },
  },
  "leki": {
    home: {
      us: "https://lekiusa.com/",
      hq: "https://www.leki.com/",
    },
    productHosts: {
      "lekiusa.com": "us",
      "leki.com": "hq",
    },
  },
  "jetboil": {
    home: {
      us: "https://www.jetboil.com/",
    },
    productHosts: {
      "jetboil.com": "us",
    },
  },
  "lowa": {
    home: {
      us: "https://us.lowa.com/",
    },
    productHosts: {
      "us.lowa.com": "us",
      "lowa.com": "hq",
    },
  },
  "uniflame": {
    home: {
      jp: "https://www.uniflame.co.jp/",
      hq: "https://www.uniflame.co.jp/",
    },
    productHosts: {
      "uniflame.co.jp": "jp",
    },
  },
  "soto": {
    home: {
      us: "https://sotooutdoors.com/",
      jp: "https://soto.shinfuji.co.jp/",
    },
    productHosts: {
      "sotooutdoors.com": "us",
      "soto.shinfuji.co.jp": "jp",
    },
  },
  "yamatomichi": {
    home: {
      jp: "https://www.yamatomichi.com/",
      hq: "https://www.yamatomichi.com/",
    },
    productHosts: {
      "yamatomichi.com": "hq",
    },
  },
  "evernew": {
    home: {
      jp: "https://www.evernew.co.jp/",
      hq: "https://www.evernew.co.jp/",
    },
    productHosts: {
      "evernew-global.com": "hq",
      "evernew.co.jp": "jp",
    },
  },
  "paagoworks": {
    home: {
      jp: "https://www.paagoworks.com/",
      hq: "https://www.paagoworks.com/",
    },
    productHosts: {
      "paagoworks.com": "hq",
    },
  },
  "tarptent": {
    home: {
      us: "https://www.tarptent.com/",
    },
    productHosts: {
      "tarptent.com": "us",
    },
  },
  "liteway": {
    home: {
      hq: "https://liteway.equipment/",
    },
    productHosts: {
      "liteway.equipment": "hq",
    },
  },
  "durstongear": {
    home: {
      us: "https://durstongear.com/",
    },
    productHosts: {
      "durstongear.com": "hq",
    },
  },
  "gossamergear": {
    home: {
      us: "https://www.gossamergear.com/",
    },
    productHosts: {
      "gossamergear.com": "us",
    },
  },
  "westernmountaineering": {
    home: {
      us: "https://www.westernmountaineering.com/",
    },
    productHosts: {
      "westernmountaineering.com": "us",
    },
  },
  "zpacks": {
    home: {
      us: "https://zpacks.com/",
    },
    productHosts: {
      "zpacks.com": "us",
    },
  },
  "nemo": {
    home: {
      us: "https://www.nemoequipment.com/",
    },
    productHosts: {
      "nemoequipment.com": "us",
    },
  },
  "kelty": {
    home: {
      us: "https://kelty.com/",
    },
    productHosts: {
      "kelty.com": "us",
    },
  },
  "featheredfriends": {
    home: {
      us: "https://featheredfriends.com/",
    },
    productHosts: {
      "featheredfriends.com": "us",
    },
  },
  "mammut": {
    home: {
      us: "https://www.mammut.com/us/en",
      jp: "https://www.mammut.jp/",
    },
    productHosts: {
      "mammut.com": "hq",
      "mammut.jp": "jp",
    },
  },
  "primus": {
    home: {
      us: "https://primusequipment.com/",
      hq: "https://primusequipment.com/",
    },
    productHosts: {
      "primusequipment.com": "hq",
      "iwatani-primus.jp": "jp",
    },
  },
  "nitecore": {
    home: {
      hq: "https://www.nitecore.com/",
    },
    productHosts: {
      "nitecore.com": "hq",
    },
  },
  "flextail": {
    home: {
      hq: "https://www.flextail.com/",
    },
    productHosts: {
      "flextail.com": "hq",
    },
  },
  "isuka": {
    home: {},
    productHosts: {
      "isuka-kistore.shop-pro.jp": "jp",
    },
  },
  "nanga": {
    home: {
      jp: "https://nanga.jp/",
      hq: "https://nanga.jp/",
    },
    productHosts: {
      "nanga.jp": "jp",
    },
  },
  "araitent": {
    home: {
      jp: "https://arai-tent.co.jp/",
      hq: "https://arai-tent.co.jp/",
    },
    productHosts: {
      "arai-tent.co.jp": "jp",
    },
  },
  "finetrack": {
    home: {
      jp: "https://www.finetrack.com/",
      hq: "https://www.finetrack.com/",
    },
    productHosts: {
      "finetrack.com": "jp",
    },
  },
  "3fulgear": {
    home: {},
    productHosts: {
      "3fulgear.com": "hq",
    },
  },
  "samaya": {
    home: {},
    productHosts: {
      "samaya-equipment.com": "hq",
    },
  },
  "cumulus": {
    home: {},
    productHosts: {
      "cumulus.equipment": "hq",
    },
  },
  "bonfus": {
    home: {},
    productHosts: {
      "bonfus.com": "hq",
    },
  },
  "thule": {
    home: {},
    productHosts: {
      "thule.com": "hq",
    },
  },
  "klattermusen": {
    home: {},
    productHosts: {
      "klattermusen.com": "hq",
    },
  },
  "granitegear": {
    home: {},
    productHosts: {
      "granitegear.com": "hq",
    },
  },
  "katabaticgear": {
    home: {},
    productHosts: {
      "katabaticgear.com": "hq",
    },
  },
  "kolonsport": {
    home: {},
    productHosts: {
      "kolonsport.com": "hq",
    },
  },
  "cayl": {
    home: {},
    productHosts: {
      "cayl.co.kr": "hq",
    },
  },
  "featherdown": {
    home: {},
    productHosts: {
      "featherdown.co.kr": "hq",
    },
  },
  "backcountry": {
    home: {},
    productHosts: {
      "backcountry.co.kr": "hq",
    },
  },
  "kovea": {
    home: {},
    productHosts: {
      "kovea.co.kr": "hq",
    },
  },
  "zerogram": {
    home: {},
    productHosts: {
      "zerogram.co.kr": "hq",
    },
  },
  "mysterywall": {
    home: {},
    productHosts: {
      "mysterywall.com": "hq",
    },
  },
  "amgtitanium": {
    home: {},
    productHosts: {
      "amg-titanium.co.kr": "hq",
    },
  },
  "ccolore": {
    home: {},
    productHosts: {
      "ccolore.com": "hq",
    },
  },
  "gorpville": {
    home: {},
    productHosts: {
      "gorpville.com": "hq",
    },
  },
  "oel": {
    home: {},
    productHosts: {
      "oel.co.kr": "hq",
    },
  },
  "cornertrip": {
    home: {},
    productHosts: {
      "cornertrip.co.kr": "hq",
    },
  },
  "burningkan": {
    home: {},
    productHosts: {
      "burningkan.com": "hq",
    },
  },
  "veracamp": {
    home: {},
    productHosts: {
      "veracamp.com": "hq",
    },
  },
  "gregory": {
    home: {},
    productHosts: {
      "gregory.jp": "jp",
    },
  },
  "warbonnet": {
    home: {
      us: "https://www.warbonnetoutdoors.com/",
    },
    productHosts: {
      "warbonnetoutdoors.com": "us",
    },
  },
  "mountainlaureldesigns": {
    home: {
      us: "https://mountainlaureldesigns.com/",
    },
    productHosts: {
      "mountainlaureldesigns.com": "us",
    },
  },
  "superiorwildernessdesigns": {
    home: {
      us: "https://www.swdbackpacks.com/",
    },
    productHosts: {
      "swdbackpacks.com": "us",
    },
  },
  "liteaf": {
    home: {
      us: "https://liteaf.com/",
    },
    productHosts: {
      "liteaf.com": "us",
    },
  },
  "redpawpacks": {
    home: {
      us: "https://redpawpacks.com/",
    },
    productHosts: {
      "redpawpacks.com": "us",
    },
  },
  "seekoutside": {
    home: {
      us: "https://seekoutside.com/",
    },
    productHosts: {
      "seekoutside.com": "us",
    },
  },
  "ugqoutdoor": {
    home: {
      us: "https://ugqoutdoor.com/",
    },
    productHosts: {
      "ugqoutdoor.com": "us",
    },
  },
  "thetentlab": {
    home: {
      us: "https://www.thetentlab.com/",
    },
    productHosts: {
      "thetentlab.com": "us",
    },
  },
  "enlightenedequipment": {
    home: {
      us: "https://enlightenedequipment.com/",
    },
    productHosts: {
      "enlightenedequipment.com": "us",
    },
  },
  "ursack": {
    home: {
      us: "https://ursack.com/",
    },
    productHosts: {
      "ursack.com": "us",
    },
  },
  "froggtoggs": {
    home: {
      us: "https://www.froggtoggs.com/",
    },
    productHosts: {
      "froggtoggs.com": "us",
    },
  },
  "marmot": {
    home: {
      us: "https://www.marmot.com/",
    },
    productHosts: {
      "marmot.com": "us",
    },
  },
  "reicoop": {
    home: {
      us: "https://www.rei.com/",
    },
    productHosts: {
      "rei.com": "us",
    },
  },
  "sixmoondesigns": {
    home: {
      us: "https://www.sixmoondesigns.com/",
    },
    productHosts: {
      "sixmoondesigns.com": "us",
    },
  },
  "lightheartgear": {
    home: {
      us: "https://lightheartgear.com/",
    },
    productHosts: {
      "lightheartgear.com": "us",
    },
  },
  "slingfin": {
    home: {
      us: "https://www.slingfin.com/",
    },
    productHosts: {
      "slingfin.com": "us",
    },
  },
  "yamamountaingear": {
    home: {
      us: "https://yamamountaingear.com/",
    },
    productHosts: {
      "yamamountaingear.com": "us",
    },
  },
  "outdoorvitals": {
    home: {
      us: "https://outdoorvitals.com/",
    },
    productHosts: {
      "outdoorvitals.com": "us",
    },
  },
  "vargo": {
    home: {
      us: "https://vargooutdoors.com/",
    },
    productHosts: {
      "vargooutdoors.com": "us",
    },
  },
  "zenbivy": {
    home: {
      us: "https://zenbivy.com/",
    },
    productHosts: {
      "zenbivy.com": "us",
    },
  },
};
