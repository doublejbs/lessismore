import {Buffer} from "node:buffer";
import dns from "node:dns";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import {addAbortSignal, pipeline} from "node:stream";
import zlib from "node:zlib";

import {createLruCache} from "./asyncLoader.js";

const PREVIEW_TIMEOUT_MS = 3000;
const PREVIEW_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const PREVIEW_CACHE_SIZE = 1000;
const MAX_REDIRECTS = 3;
const MAX_HTML_BYTES = 512 * 1024;
const MAX_URL_LENGTH = 2048;
const MAX_CONCURRENT_LOADS = 10;
const HEAD_END = "</head";
const REDIRECT_STATUSES = [301, 302, 303, 307, 308];
const HTML_TYPES = ["text/html", "application/xhtml+xml"];
const REQUEST_HEADERS = {
  "accept": "text/html,application/xhtml+xml",
  "accept-encoding": "gzip, deflate",
  "user-agent": "node",
};
// 압축 끝부분이 잘린 응답도 브라우저처럼 받은 데까지 읽는다.
const UNZIP_OPTIONS = {
  flush: zlib.constants.Z_SYNC_FLUSH,
  finishFlush: zlib.constants.Z_SYNC_FLUSH,
};
const GENERIC_IMAGES = [
  "https://sierra-designs.co.kr/layout/basic/img/asset/og.jpg",
];

const BLOCKED_IPV4_SUBNETS = [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
];
const BLOCKED_IPV6_SUBNETS = [
  ["2001::", 23],
  ["2001:db8::", 32],
  ["2002::", 16],
  ["3fff::", 20],
];

const createSubnetList = (subnets, family) => {
  const list = new net.BlockList();

  subnets.forEach(([address, prefix]) => list.addSubnet(address, prefix, family));

  return list;
};

const blockedIpv4 = createSubnetList(BLOCKED_IPV4_SUBNETS, "ipv4");
const blockedIpv6 = createSubnetList(BLOCKED_IPV6_SUBNETS, "ipv6");
// IPv6는 공인 대역만 허용한다. IPv4 매핑·NAT64처럼 내부 IPv4를 감싼 주소는 모두 이 밖에 있다.
const publicIpv6 = createSubnetList([["2000::", 3]], "ipv6");

export const isAllowedAddress = (address) => {
  const family = net.isIP(address);

  if (family === 4) {
    return !blockedIpv4.check(address, "ipv4");
  }

  if (family === 6) {
    return publicIpv6.check(address, "ipv6") && !blockedIpv6.check(address, "ipv6");
  }

  return false;
};

export const readPreviewImageUrl = (value, base) => {
  if (typeof value !== "string" || !value.trim()) {
    return "";
  }

  try {
    const url = new URL(value.trim().replace(/&amp;/gi, "&"), base);

    if (url.protocol !== "https:" || url.href.length > MAX_URL_LENGTH ||
      GENERIC_IMAGES.includes(url.href)) {
      return "";
    }

    return url.href;
  } catch {
    return "";
  }
};

export const extractOgImage = (html, pageUrl) => {
  // 길이를 제한하고 "<"에서 멈춰야 닫히지 않은 태그가 반복돼도 검색 시간이 제곱으로 늘지 않는다.
  const tags = html.match(/<meta\b[^<>]{0,4096}>/gi) || [];

  for (const tag of tags) {
    const attributes = Object.fromEntries(
        [...tag.matchAll(/([\w:-]{1,64})\s*=\s*(["'])(.*?)\2/gs)]
            .map((match) => [match[1].toLowerCase(), match[3]]),
    );

    if ((attributes.property || attributes.name || "").toLowerCase() === "og:image") {
      const image = readPreviewImageUrl(attributes.content, pageUrl);

      if (image) {
        return image;
      }
    }
  }

  return "";
};

const isAllowedUrl = (url) => {
  if (!["https:", "http:"].includes(url.protocol) || url.port || url.username || url.password) {
    return false;
  }

  // IP 주소로 바로 연결할 때는 lookup이 불리지 않아 여기서 검사한다.
  const host = url.hostname.replace(/^\[|\]$/g, "");

  return !net.isIP(host) || isAllowedAddress(host);
};

// 검사한 주소를 그대로 소켓에 넘겨, 검사와 연결 사이에 DNS 응답이 바뀌는 틈을 없앤다.
const createSafeLookup = (lookup) => (hostname, options, callback) => {
  lookup(hostname, {...options, all: true}, (error, addresses) => {
    if (error) {
      callback(error);

      return;
    }

    if (!addresses.length || !addresses.every(({address}) => isAllowedAddress(address))) {
      callback(new Error("허용하지 않는 주소"));

      return;
    }

    if (options.all) {
      callback(null, addresses);

      return;
    }

    callback(null, addresses[0].address, addresses[0].family);
  });
};

const requestByProtocol = (url, options, onResponse) =>
  (url.protocol === "https:" ? https : http).request(url, options, onResponse);

const openResponse = (request, url, options) => new Promise((resolve, reject) => {
  const outgoing = request(url, {...options, agent: false, headers: REQUEST_HEADERS}, (response) => {
    // 본문을 읽기 전이나 버린 뒤에 난 오류가 프로세스를 죽이지 않게 한다.
    response.on("error", () => {});
    resolve(response);
  });

  outgoing.on("error", reject);
  outgoing.on("close", () => reject(new Error("응답 없이 연결 종료")));
  outgoing.end();
});

const closeResponse = (response) => {
  response.destroy();
  response.req.destroy();
};

const readRedirectUrl = (response, url) => {
  // Node는 헤더를 latin1로 읽으므로 인코딩하지 않은 한글 경로를 되살린다.
  const location = Buffer.from(response.headers.location || "", "latin1").toString("utf8");

  return location ? new URL(location, url) : null;
};

const isHtmlResponse = (response) => {
  const type = (response.headers["content-type"] || "").split(";")[0].trim().toLowerCase();

  return response.statusCode >= 200 && response.statusCode < 300 && HTML_TYPES.includes(type);
};

// brotli는 몇십 바이트로도 디코더 메모리를 16MB씩 쓰게 할 수 있어 받지 않는다.
const decodeBody = (response) => {
  const encoding = (response.headers["content-encoding"] || "identity").trim().toLowerCase();

  switch (encoding) {
    case "identity":
      return response;
    case "gzip":
    case "x-gzip":
      return pipeline(response, zlib.createGunzip(UNZIP_OPTIONS), () => {});
    case "deflate":
      return pipeline(response, zlib.createInflate(UNZIP_OPTIONS), () => {});
    default:
      throw new Error("지원하지 않는 인코딩");
  }
};

const readOgImage = async (response, signal, pageUrl) => {
  const body = addAbortSignal(signal, decodeBody(response));
  const chunks = [];
  const findInChunks = () => extractOgImage(Buffer.concat(chunks).toString("utf8"), pageUrl);
  let size = 0;
  let tail = "";
  let isHeadEnded = false;

  // 루프를 일찍 나가면 스트림이 파기돼 남은 압축도 풀지 않는다.
  for await (const data of body) {
    const chunk = data.subarray(0, MAX_HTML_BYTES - size);

    chunks.push(chunk);
    size += chunk.length;

    if (size >= MAX_HTML_BYTES) {
      break;
    }

    if (isHeadEnded) {
      continue;
    }

    const text = tail + chunk.toString("latin1").toLowerCase();

    // 청크 경계에 걸린 닫는 태그만 찾을 만큼 남긴다.
    tail = text.slice(1 - HEAD_END.length);

    if (text.includes(HEAD_END)) {
      // 닫는 태그가 되풀이돼도 앞부분을 다시 훑지 않게 처음 한 번만 찾아본다.
      isHeadEnded = true;

      const image = findInChunks();

      if (image) {
        return image;
      }
    }
  }

  return findInChunks();
};

// 인자는 테스트에서만 바꾼다. 주소 검사는 바꿀 수 없게 인자로 받지 않는다.
export const createProductPreviewLoader = ({
  lookup = dns.lookup, request = requestByProtocol, timeoutMs = PREVIEW_TIMEOUT_MS,
} = {}) => {
  const cache = createLruCache({
    maxSize: PREVIEW_CACHE_SIZE,
    ttlMs: PREVIEW_CACHE_TTL_MS,
  });
  const safeLookup = createSafeLookup(lookup);
  let activeLoads = 0;

  const findImage = async (productUrl) => {
    const signal = AbortSignal.timeout(timeoutMs);
    let url = new URL(productUrl);

    for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects += 1) {
      if (!isAllowedUrl(url)) {
        return "";
      }

      const response = await openResponse(request, url, {lookup: safeLookup, signal});

      try {
        if (!REDIRECT_STATUSES.includes(response.statusCode)) {
          return isHtmlResponse(response) ?
            await readOgImage(response, signal, url.href) : "";
        }

        url = readRedirectUrl(response, url);
      } finally {
        closeResponse(response);
      }

      if (!url) {
        return "";
      }
    }

    return "";
  };

  const load = async (productUrl) => {
    activeLoads += 1;

    try {
      return await findImage(productUrl);
    } catch {
      return "";
    } finally {
      activeLoads -= 1;
    }
  };

  return async (productUrl) => {
    if (typeof productUrl !== "string" || productUrl.length > MAX_URL_LENGTH) {
      return "";
    }

    const cached = cache.get(productUrl);

    if (cached) {
      return cached;
    }

    // 자리가 없어 못 연 링크는 캐시하지 않아 다음 요청에서 다시 시도한다.
    if (activeLoads >= MAX_CONCURRENT_LOADS) {
      return "";
    }

    const pending = load(productUrl);

    cache.set(productUrl, pending);

    return pending;
  };
};

export const loadProductPreview = createProductPreviewLoader();
