import {createLruCache} from "./asyncLoader.js";

const PREVIEW_TIMEOUT_MS = 3000;
const PREVIEW_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const PREVIEW_CACHE_SIZE = 1000;
const GENERIC_IMAGES = [
  "https://sierra-designs.co.kr/layout/basic/img/asset/og.jpg",
];

export const readPreviewImageUrl = (value, base) => {
  if (typeof value !== "string" || !value.trim()) {
    return "";
  }

  try {
    const url = new URL(value.trim().replace(/&amp;/gi, "&"), base);

    if (!["https:", "http:"].includes(url.protocol) || GENERIC_IMAGES.includes(url.href)) {
      return "";
    }

    return url.href;
  } catch {
    return "";
  }
};

export const extractOgImage = (html, pageUrl) => {
  const tags = html.match(/<meta\b[^>]*>/gi) || [];

  for (const tag of tags) {
    const attributes = Object.fromEntries(
        [...tag.matchAll(/([\w:-]+)\s*=\s*(["'])(.*?)\2/gs)]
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

const cache = createLruCache({
  maxSize: PREVIEW_CACHE_SIZE,
  ttlMs: PREVIEW_CACHE_TTL_MS,
});

export const loadProductPreview = async (productUrl) => {
  const cached = cache.get(productUrl);

  if (cached) {
    return cached;
  }

  const pending = (async () => {
    try {
      const response = await fetch(productUrl, {
        signal: AbortSignal.timeout(PREVIEW_TIMEOUT_MS),
      });

      if (!response.ok) {
        return "";
      }

      return extractOgImage(await response.text(), response.url || productUrl);
    } catch {
      return "";
    }
  })();

  cache.set(productUrl, pending);

  return pending;
};
