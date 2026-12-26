export const INDEXNOW_BATCH_LIMIT = 10000;

const decodeXml = (value) => value.replace(/&(amp|lt|gt|quot|apos|#\d+|#x[\da-f]+);/gi, (_, entity) => {
  const named = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

  if (entity.startsWith('#x')) {
    return String.fromCodePoint(parseInt(entity.slice(2), 16));
  }

  if (entity.startsWith('#')) {
    return String.fromCodePoint(Number(entity.slice(1)));
  }

  return named[entity.toLowerCase()];
});

export const parseSitemap = (xml) => {
  const body = xml.replace(/^\s*<\?xml[^?]*\?>/, '').trim();
  const root = body.match(/^<(sitemapindex|urlset)(?:\s[^>]*)?>/);

  if (!root || !body.endsWith(`</${root[1]}>`)) {
    throw new Error('지원하지 않는 사이트맵 형식입니다.');
  }

  const urls = [...body.matchAll(/<loc(?:\s[^>]*)?>([^<]+)<\/loc>/g)]
    .map((match) => decodeXml(match[1].trim()));

  return { type: root[1] === 'sitemapindex' ? 'index' : 'urls', urls };
};

export const normalizeUrls = (values, host) => {
  const urls = values.map((value) => {
    const url = new URL(value);

    if (url.protocol !== 'https:' || url.host !== host || url.username || url.password || url.hash) {
      throw new Error(`허용되지 않는 URL입니다. ${value}`);
    }

    return url.href;
  });

  return [...new Set(urls)];
};

export const createBatches = (urls) => {
  const batches = [];

  for (let index = 0; index < urls.length; index += INDEXNOW_BATCH_LIMIT) {
    batches.push(urls.slice(index, index + INDEXNOW_BATCH_LIMIT));
  }

  return batches;
};
