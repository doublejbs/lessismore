import test from 'node:test';
import assert from 'node:assert/strict';
import { parseSitemap, normalizeUrls, createBatches } from './indexNow.js';

test('사이트맵 색인과 URL 목록을 구분하고 XML 엔티티를 복원한다', () => {
  assert.deepEqual(parseSitemap('<?xml version="1.0"?><sitemapindex><sitemap><loc>https://example.com/a.xml</loc></sitemap></sitemapindex>'), {
    type: 'index', urls: ['https://example.com/a.xml'],
  });
  assert.deepEqual(parseSitemap('<urlset><url><loc>https://example.com/?a=1&amp;b=2</loc></url></urlset>'), {
    type: 'urls', urls: ['https://example.com/?a=1&b=2'],
  });
  assert.throws(() => parseSitemap('<html>오류</html>'));
});

test('지정한 HTTPS 호스트만 허용하고 중복을 제거한다', () => {
  assert.deepEqual(normalizeUrls(['https://example.com/a', 'https://example.com/a'], 'example.com'), ['https://example.com/a']);
  for (const url of ['http://example.com/a', 'https://other.com/a', 'https://example.com@other.com/a', 'https://example.com:8443/a']) {
    assert.throws(() => normalizeUrls([url], 'example.com'));
  }
});

test('제출 묶음은 최대 10000개이며 입력 순서를 유지한다', () => {
  const urls = Array.from({ length: 10001 }, (_, index) => String(index));
  assert.deepEqual(createBatches(urls).map((batch) => batch.length), [10000, 1]);
  assert.deepEqual(createBatches(urls).flat(), urls);
  assert.deepEqual(createBatches([]), []);
});
