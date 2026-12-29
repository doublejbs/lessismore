import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { createBatches, normalizeUrls, parseSitemap } from './indexNow.js';

const HOST = 'lessismore-7e070.web.app';
const BASE = `https://${HOST}`;
const ENDPOINT = 'https://api.indexnow.org/indexnow';
const PUBLIC_DIR = fileURLToPath(new URL('../public/', import.meta.url));

const getResponse = async (url) => {
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(60000) });

  if (!response.ok) {
    throw new Error(`${url} 응답 오류 ${response.status}`);
  }

  return response;
};

const getSitemapUrls = async () => {
  const index = parseSitemap(await (await getResponse(`${BASE}/sitemap.xml`)).text());

  if (index.type !== 'index') {
    throw new Error('사이트맵 색인이 필요합니다.');
  }

  const locations = normalizeUrls(index.urls, HOST);
  const urls = [];

  for (const location of locations) {
    const sitemap = parseSitemap(await (await getResponse(location)).text());

    if (sitemap.type !== 'urls') {
      throw new Error('하위 사이트맵은 URL 목록이어야 합니다.');
    }

    urls.push(...sitemap.urls);
  }

  return normalizeUrls(urls, HOST);
};

const main = async () => {
  const args = process.argv.slice(2);
  const apply = args.includes('--apply');
  const explicitUrls = [];

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];

    if (arg === '--apply') {
      continue;
    }

    if (arg === '--url' && args[index + 1] && !args[index + 1].startsWith('--')) {
      explicitUrls.push(args[++index]);
      continue;
    }

    throw new Error('사용법 node scripts/submitIndexNow.mjs [--url URL ...] [--apply]');
  }

  const keyFiles = (await readdir(PUBLIC_DIR)).filter((name) => /^[a-f0-9]{32}\.txt$/.test(name));

  if (keyFiles.length !== 1) {
    throw new Error('public에 IndexNow 공개 키 파일이 정확히 하나 있어야 합니다.');
  }

  const key = keyFiles[0].slice(0, -4);
  const localKey = (await readFile(new URL(`../public/${keyFiles[0]}`, import.meta.url), 'utf8')).trim();

  if (localKey !== key) {
    throw new Error('공개 키 파일명과 내용이 다릅니다.');
  }

  const urls = explicitUrls.length ? normalizeUrls(explicitUrls, HOST) : await getSitemapUrls();
  const batches = createBatches(urls);

  console.log(`대상 ${urls.length}개, 제출 묶음 ${batches.length}개`);

  if (!apply) {
    console.log('미전송 상태입니다. 실제 제출은 --apply를 지정하세요.');
    return;
  }

  const keyLocation = `${BASE}/${keyFiles[0]}`;
  const publishedKey = (await (await getResponse(keyLocation)).text()).trim();

  if (publishedKey !== key) {
    throw new Error('운영 공개 키가 일치하지 않습니다. 먼저 Hosting에 배포하세요.');
  }

  let completed = 0;

  for (const batch of batches) {
    const response = await fetch(ENDPOINT, {
      method: 'POST',
      headers: { 'content-type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ host: HOST, key, keyLocation, urlList: batch }),
      signal: AbortSignal.timeout(60000),
    });

    if (response.status !== 200 && response.status !== 202) {
      const detail = (await response.text()).slice(0, 1000);
      throw new Error(`IndexNow 응답 ${response.status}, 이전 제출 ${completed}개. 나머지는 전송하지 않았습니다. ${detail}`);
    }

    completed += batch.length;
    console.log(`제출 ${completed}/${urls.length} (HTTP ${response.status}${response.status === 202 ? ', 키 검증 대기' : ''})`);
  }
};

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
