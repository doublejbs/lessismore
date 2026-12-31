import {test} from "node:test";
import assert from "node:assert/strict";
import {Buffer} from "node:buffer";
import dns from "node:dns";
import {once} from "node:events";
import http from "node:http";
import https from "node:https";
import {setImmediate} from "node:timers";
import zlib from "node:zlib";

import {
  createProductPreviewLoader,
  extractOgImage,
  isAllowedAddress,
  loadProductPreview,
  readPreviewImageUrl,
} from "./gearProductPreview.js";

const PUBLIC_IP = "93.184.216.34";
const PAGE = "http://shop.example/item";
const IMAGE = "https://img.example/og.jpg";
const HTML = {"content-type": "text/html; charset=utf-8"};
const META = `<meta property="og:image" content="${IMAGE}">`;

const lookupAs = (table) => (hostname, options, callback) => {
  const addresses = table[hostname] || [PUBLIC_IP];

  setImmediate(callback, null, addresses.map((address) =>
    ({address, family: address.includes(":") ? 6 : 4})));
};

// 검사를 통과한 연결은 목적지가 어디든 로컬 서버로 돌린다. 차단이 새면 requests에 남는다.
const setup = async (t, handler, {hosts = {}, ...options} = {}) => {
  const requests = [];
  const checked = [];
  const sockets = new Set();
  const server = http.createServer((req, res) => {
    requests.push(`${req.headers.host}${req.url}`);
    handler(req, res);
  });

  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("error", () => {});
    socket.on("close", () => sockets.delete(socket));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });

  const request = (url, requestOptions, onResponse) => http.request({
    ...requestOptions,
    host: "to-local.example",
    port: server.address().port,
    path: url.pathname + url.search,
    headers: {...requestOptions.headers, host: url.host},
    lookup: (_, lookupOptions, callback) => {
      const local = {address: "127.0.0.1", family: 4};
      const connect = () => lookupOptions.all ?
        callback(null, [local]) : callback(null, local.address, local.family);
      const host = url.hostname.replace(/^\[|\]$/g, "");

      if (/^[\d.]+$|:/.test(host)) {
        connect();

        return;
      }

      requestOptions.lookup(host, lookupOptions, (error, result) => {
        if (error) {
          callback(error);

          return;
        }

        checked.push(result);
        connect();
      });
    },
  }, onResponse);

  const load = createProductPreviewLoader({lookup: lookupAs(hosts), request, ...options});

  return {load, requests, checked, sockets};
};

const sendMeta = (req, res) => res.writeHead(200, HTML).end(META);

const waitForClose = async (sockets) => {
  const deadline = Date.now() + 1000;

  while (sockets.size && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }

  assert.equal(sockets.size, 0, "소켓이 남아 있다");
};

test("GP-11 IPv4 특수 대역은 처음과 끝 주소를 모두 막고 바로 옆 공인 주소는 연다", () => {
  [
    ["0.0.0.0", "0.255.255.255"],
    ["10.0.0.0", "10.255.255.255"],
    ["100.64.0.0", "100.127.255.255"],
    ["127.0.0.0", "127.255.255.255"],
    ["169.254.0.0", "169.254.169.254", "169.254.255.255"],
    ["172.16.0.0", "172.31.255.255"],
    ["192.0.0.0", "192.0.0.255"],
    ["192.0.2.0", "192.0.2.255"],
    ["192.88.99.0", "192.88.99.255"],
    ["192.168.0.0", "192.168.255.255"],
    ["198.18.0.0", "198.19.255.255"],
    ["198.51.100.0", "198.51.100.255"],
    ["203.0.113.0", "203.0.113.255"],
    ["224.0.0.0", "239.255.255.255"],
    ["240.0.0.0", "255.255.255.255"],
  ].flat().forEach((address) => assert.equal(isAllowedAddress(address), false, address));

  ["1.0.0.0", "9.255.255.255", "11.0.0.0", "100.63.255.255", "100.128.0.0", "126.255.255.255",
    "128.0.0.0", "169.253.255.255", "169.255.0.0", "172.15.255.255", "172.32.0.0", "192.0.1.0",
    "192.167.255.255", "192.169.0.0", "198.17.255.255", "198.20.0.0", "223.255.255.255", PUBLIC_IP,
  ].forEach((address) => assert.equal(isAllowedAddress(address), true, address));
});

test("GP-11 IPv6는 공인 대역만 열고 내부 IPv4를 감싼 주소를 막는다", () => {
  ["::", "::1", "::127.0.0.1", "::ffff:127.0.0.1", "::ffff:7f00:1", "::ffff:169.254.169.254",
    `::ffff:${PUBLIC_IP}`, "::ffff:0:127.0.0.1", "64:ff9b::127.0.0.1", "64:ff9b::7f00:1",
    "64:ff9b:1::1", "100::1", "fc00::1", "fd00:ec2::254", "fe80::1", "fe80::1%lo0", "fec0::1",
    "ff02::1", "2001::1", "2001:1ff::1", "2001:db8::1", "2002:7f00:1::", "3fff::1", "4000::1",
    "5f00::1", "", "localhost", "127.1", undefined,
  ].forEach((address) => assert.equal(isAllowedAddress(address), false, String(address)));

  ["2001:200::1", "2001:4860:4860::8888", "2606:4700::1111", "2a00:1450::1"]
      .forEach((address) => assert.equal(isAllowedAddress(address), true, address));
});

test("GP-11 IP로 적은 내부 주소와 규칙에 어긋난 주소는 요청하지 않는다", async (t) => {
  const {load, requests} = await setup(t, sendMeta);
  const urls = [
    "http://127.0.0.1/", "http://2130706433/", "http://0x7f000001/", "http://017700000001/",
    "http://127.1/", "http://0/", "http://10.0.0.1/", "http://169.254.169.254/computeMetadata/v1/",
    "http://[::1]/", "http://[::]/", "http://[::ffff:127.0.0.1]/", "http://[64:ff9b::7f00:1]/",
    "http://[fd00:ec2::254]/",
    "http://shop.example:8080/", "http://shop.example:443/", "https://shop.example:80/",
    "http://user@shop.example/", "http://user:pw@shop.example/", "http://:pw@shop.example/",
    "ftp://shop.example/", "file:///etc/passwd", "data:text/html,x", "/item", "", undefined, null, {},
  ];

  for (const url of urls) {
    assert.equal(await load(url), "", String(url));
  }

  assert.deepEqual(requests, []);
});

test("GP-11 이름이 내부 주소로 풀리면 공인 주소가 섞여 있어도 요청하지 않는다", async (t) => {
  const {load, requests} = await setup(t, sendMeta, {hosts: {
    "loopback.example": ["127.0.0.1"],
    "metadata.google.internal": ["169.254.169.254"],
    "private.example": ["10.1.2.3"],
    "v6.example": ["::1"],
    "mapped.example": ["::ffff:10.0.0.1"],
    "mixed.example": [PUBLIC_IP, "10.0.0.1"],
    "mixed-v6.example": [PUBLIC_IP, "fd00::1"],
    "empty.example": [],
  }});

  for (const host of ["loopback.example", "metadata.google.internal", "private.example",
    "v6.example", "mapped.example", "mixed.example", "mixed-v6.example", "empty.example"]) {
    assert.equal(await load(`http://${host}/`), "", host);
  }

  assert.deepEqual(requests, []);
});

test("GP-11 localhost는 실제 DNS 조회로도 막는다", async (t) => {
  const {load, requests} = await setup(t, sendMeta, {lookup: dns.lookup});

  assert.equal(await load("http://localhost/"), "");
  assert.equal(await load("http://localhost./"), "");
  assert.deepEqual(requests, []);
});

test("GP-11 운영 기본값은 내부 IP에 연결을 시도하지 않는다", async (t) => {
  const plain = t.mock.method(http, "request");
  const secure = t.mock.method(https, "request");

  for (const host of ["127.0.0.1", "169.254.169.254", "[::1]", "2130706433"]) {
    assert.equal(await loadProductPreview(`http://${host}`), "", host);
    assert.equal(await loadProductPreview(`https://${host}`), "", host);
  }

  assert.equal(plain.mock.callCount() + secure.mock.callCount(), 0);
});

test("GP-11 운영 기본값의 소켓은 localhost로 연결되지 않는다", async (t) => {
  const request = t.mock.method(http, "request");
  let connected = false;
  const pending = loadProductPreview("http://localhost/");
  const outgoing = request.mock.calls[0].result;

  outgoing.on("socket", (socket) => socket.on("connect", () => {
    connected = true;
  }));

  const error = await new Promise((resolve) => outgoing.once("error", resolve));

  assert.equal(await pending, "");
  assert.match(error.message, /허용하지 않는 주소/);
  assert.equal(connected, false);
});

test("GP-11 검사한 주소를 그대로 연결에 넘기고 이름은 한 번만 조회한다", async (t) => {
  let lookups = 0;
  const lookup = (hostname, options, callback) => {
    lookups += 1;
    setImmediate(callback, null, [{address: lookups === 1 ? PUBLIC_IP : "127.0.0.1", family: 4}]);
  };
  const {load, checked} = await setup(t, sendMeta, {lookup});

  assert.equal(await load(PAGE), IMAGE);
  assert.equal(lookups, 1);
  assert.deepEqual(checked, [[{address: PUBLIC_IP, family: 4}]]);
});

test("GP-11 lookup은 all이 꺼진 호출도 전체 주소를 검사하고 하나만 넘긴다", async () => {
  let safeLookup;
  const load = createProductPreviewLoader({
    lookup: lookupAs({"mixed.example": [PUBLIC_IP, "10.0.0.1"]}),
    request: (url, options) => {
      safeLookup = options.lookup;

      throw new Error("연결하지 않음");
    },
  });
  const call = (host) => new Promise((resolve) =>
    safeLookup(host, {all: false}, (...result) => resolve(result)));

  assert.equal(await load(PAGE), "");
  assert.deepEqual(await call("shop.example"), [null, PUBLIC_IP, 4]);
  assert.match((await call("mixed.example"))[0].message, /허용하지 않는 주소/);
});

test("GP-11 리다이렉트는 상대 경로를 풀고 최종 주소를 기준으로 이미지를 찾는다", async (t) => {
  const {load, requests, sockets} = await setup(t, (req, res) => {
    const routes = {
      "/item": "/a/b",
      "/a/b": "../c",
      "/c": "//cdn.example/%ED%85%90%ED%8A%B8/",
    };

    if (routes[req.url]) {
      res.writeHead(302, {location: routes[req.url]});
      // 끝나지 않는 본문이어도 기다리지 않는다.
      res.write("x");

      return;
    }

    res.writeHead(200, HTML).end("<meta name='OG:IMAGE' content='//img.example/x.jpg?a=1&amp;b=2'>");
  });

  // http 페이지의 상대 이미지는 http가 되므로 미리보기로 쓰지 않는다.
  assert.equal(await load(PAGE), "");
  assert.deepEqual(requests, ["shop.example/item", "shop.example/a/b", "shop.example/c",
    "cdn.example/%ED%85%90%ED%8A%B8/"]);
  await waitForClose(sockets);

  const secure = await setup(t, (req, res) => res.writeHead(200, HTML)
      .end("<meta name='OG:IMAGE' content='../x.jpg?a=1&amp;b=2'>"));

  assert.equal(await secure.load("https://shop.example/a/b/"), "https://shop.example/a/x.jpg?a=1&b=2");
});

test("GP-11 없는 제품을 200 오류 페이지로 보내면 이미지가 없다(몽벨 공식몰)", async (t) => {
  const {load, requests} = await setup(t, (req, res) => {
    if (req.url.startsWith("/goods/")) {
      res.writeHead(302, {location: "/common/error404.html"}).end();

      return;
    }

    res.writeHead(200, HTML).end("<html><head><title>404</title></head></html>");
  });

  assert.equal(await load("http://shop.example/goods/disp.php?product_id=1"), "");
  assert.equal(requests.length, 2);
});

test("GP-11 인코딩하지 않은 한글 리다이렉트도 따라간다", async (t) => {
  const {load, requests} = await setup(t, (req, res) => {
    if (req.url === "/item") {
      res.writeHead(301, {location: Buffer.from("/텐트", "utf8").toString("latin1")}).end();

      return;
    }

    sendMeta(req, res);
  });

  assert.equal(await load(PAGE), IMAGE);
  assert.equal(requests[1], `shop.example${encodeURI("/텐트")}`);
});

test("GP-11 공개 주소에서 막힌 주소로 가는 리다이렉트는 따라가지 않는다", async (t) => {
  const targets = ["http://127.0.0.1/", "http://169.254.169.254/", "http://[::1]/", "http://2130706433/",
    "http://inside.example/", "http://shop.example:8080/", "http://user:pw@shop.example/",
    "file:///etc/passwd", "http://[bad", ""];
  const {load, requests} = await setup(t, (req, res) => {
    const index = Number(new URL(req.url, PAGE).searchParams.get("to"));

    res.writeHead(302, targets[index] ? {location: targets[index]} : {}).end();
  }, {hosts: {"inside.example": ["192.168.0.1"]}});

  for (const index of targets.keys()) {
    assert.equal(await load(`${PAGE}?to=${index}`), "", targets[index]);
  }

  assert.deepEqual(requests, targets.map((_, index) => `shop.example/item?to=${index}`));
});

test("GP-11 리다이렉트는 3번까지만 따라간다", async (t) => {
  const {load, requests} = await setup(t, (req, res) => {
    const left = Number(req.url.slice(1));

    if (left) {
      res.writeHead(307, {location: `/${left - 1}`}).end();

      return;
    }

    sendMeta(req, res);
  });

  assert.equal(await load("http://shop.example/3"), IMAGE);
  assert.equal(requests.length, 4);
  assert.equal(await load("http://shop.example/4"), "");
  assert.equal(requests.length, 8);
});

test("GP-11 200대 HTML 응답만 읽는다", async (t) => {
  const {load, sockets} = await setup(t, (req, res) => {
    const [, status, type] = req.url.split("/").map(decodeURIComponent);

    res.writeHead(Number(status), type ? {"content-type": type} : {}).end(META);
  });
  const read = (status, type) => load(`http://shop.example/${status}/${encodeURIComponent(type)}`);

  assert.equal(await read(200, "application/xhtml+xml"), IMAGE);
  assert.equal(await read(203, "TEXT/HTML;charset=euc-kr"), IMAGE);

  for (const [status, type] of [[200, "application/json"], [200, "text/plain"], [200, "text/htmlx"],
    [200, ""], [404, "text/html"], [500, "text/html"], [300, "text/html"]]) {
    assert.equal(await read(status, type), "", `${status} ${type}`);
  }

  await waitForClose(sockets);
});

test("GP-11 압축한 응답을 풀고 모르는 인코딩은 읽지 않는다", async (t) => {
  const encoders = {
    gzip: zlib.gzipSync, deflate: zlib.deflateSync, identity: Buffer.from,
  };
  const {load} = await setup(t, (req, res) => {
    const encoding = req.url.slice(1);
    const body = encoders[encoding] ? encoders[encoding](META) : META;

    assert.equal(req.headers["accept-encoding"], "gzip, deflate");
    res.writeHead(200, {...HTML, "content-encoding": encoding}).end(body);
  });

  for (const encoding of Object.keys(encoders)) {
    assert.equal(await load(`http://shop.example/${encoding}`), IMAGE, encoding);
  }

  assert.equal(await load("http://shop.example/zstd"), "");

  // 요청하지 않은 brotli를 보내도 디코더를 만들지 않는다.
  const brotli = t.mock.method(zlib, "createBrotliDecompress");
  const forced = await setup(t, (req, res) => res.writeHead(200, {...HTML, "content-encoding": "br"})
      .end(zlib.brotliCompressSync(META)));

  assert.equal(await forced.load(PAGE), "");
  assert.equal(forced.requests.length, 1);
  assert.equal(brotli.mock.callCount(), 0);

  // 트레일러가 잘린 gzip은 받은 데까지 읽는다.
  const cut = await setup(t, (req, res) => res.writeHead(200, {...HTML, "content-encoding": "gzip"})
      .end(zlib.gzipSync(META).subarray(0, -8)));

  assert.equal(await cut.load(PAGE), IMAGE);

  // 이름은 gzip이지만 내용이 깨진 응답도 던지지 않는다.
  const broken = await setup(t, (req, res) =>
    res.writeHead(200, {...HTML, "content-encoding": "gzip"}).end(META));

  assert.equal(await broken.load(PAGE), "");
});

test("GP-11 512KB를 넘으면 읽은 부분에서만 찾고 연결을 끊는다", async (t) => {
  const {load, sockets} = await setup(t, (req, res) => {
    const filler = "x".repeat(600 * 1024);

    res.writeHead(200, HTML);
    res.write(req.url === "/front" ? META + filler : filler + META);
    // 끝내지 않아도 상한에서 멈춰야 한다.
  });
  const startedAt = Date.now();

  assert.equal(await load("http://shop.example/front"), IMAGE);
  assert.equal(await load("http://shop.example/back"), "");
  assert.ok(Date.now() - startedAt < 2000);
  await waitForClose(sockets);
});

test("GP-11 압축 폭탄은 푼 크기 상한에서 멈춘다", async (t) => {
  const bomb = zlib.gzipSync(Buffer.concat([Buffer.from(META), Buffer.alloc(200 * 1024 * 1024, 32)]));
  const {load, sockets} = await setup(t, (req, res) =>
    res.writeHead(200, {...HTML, "content-encoding": "gzip"}).end(bomb));
  let decoded = 0;
  const createGunzip = zlib.createGunzip;

  t.mock.method(zlib, "createGunzip", (options) => {
    const stream = createGunzip(options);
    const push = stream.push.bind(stream);

    stream.push = (chunk, encoding) => {
      decoded += chunk ? chunk.length : 0;

      return push(chunk, encoding);
    };

    return stream;
  });

  assert.equal(await load(PAGE), IMAGE);
  assert.ok(decoded >= 512 * 1024 && decoded < 1024 * 1024, `푼 크기 ${decoded}`);
  await waitForClose(sockets);
});

test("GP-11 머리글이 끝나면 청크 경계에 걸려 있어도 바로 멈춘다", async (t) => {
  const {load, sockets} = await setup(t, (req, res) => {
    res.writeHead(200, HTML);
    res.write(`<head>${META}</he`);
    setTimeout(() => res.write("AD><body>"), 50);
  });
  const startedAt = Date.now();

  assert.equal(await load(PAGE), IMAGE);
  assert.ok(Date.now() - startedAt < 2000);
  await waitForClose(sockets);
});

test("GP-11 머리글에 이미지가 없으면 상한까지 본문도 읽는다", async (t) => {
  const pages = {
    "/late": ["<head></head><body>", "x".repeat(100 * 1024), META],
    "/script": ["<head><script>const a = \"</head>\";</script>", META, "</head>"],
    "/http": [`<meta property="og:image" content="http://img.example/a.jpg"></head>`, META],
    "/over": ["<head></head>", "x".repeat(512 * 1024), META],
  };
  const {load, sockets} = await setup(t, async (req, res) => {
    res.writeHead(200, HTML);

    for (const part of pages[req.url]) {
      res.write(part);
      await new Promise((resolve) => setTimeout(resolve, 20));
    }

    res.end();
  });

  assert.equal(await load("http://shop.example/late"), IMAGE);
  assert.equal(await load("http://shop.example/script"), IMAGE);
  assert.equal(await load("http://shop.example/http"), IMAGE);
  assert.equal(await load("http://shop.example/over"), "");
  await waitForClose(sockets);
});

test("GP-11 닫는 머리글 태그가 되풀이돼도 이미지는 두 번까지만 찾는다", async (t) => {
  const {load} = await setup(t, async (req, res) => {
    res.writeHead(200, HTML);

    for (let index = 0; index < 20; index += 1) {
      res.write("</head>");
      await new Promise((resolve) => setTimeout(resolve, 5));
    }

    res.end();
  });
  const concat = t.mock.method(Buffer, "concat");

  assert.equal(await load(PAGE), "");

  const scans = concat.mock.calls.filter(({arguments: [chunks]}) =>
    chunks.length && chunks[0].toString().startsWith("</head>"));

  assert.ok(scans.length >= 1 && scans.length <= 2, `${scans.length}번`);
});

test("GP-11 응답·본문·리다이렉트·DNS 어디서 멈춰도 제한 시간에 끝난다", async (t) => {
  const stuckHosts = [];
  const lookup = (hostname, options, callback) => {
    if (hostname === "stuck.example") {
      stuckHosts.push(hostname);

      return;
    }

    lookupAs({})(hostname, options, callback);
  };
  const {load, sockets} = await setup(t, (req, res) => {
    if (req.url === "/silent") {
      return;
    }

    if (req.url.startsWith("/hop")) {
      // 한 번씩은 제한 시간 안이지만 합치면 넘는다.
      setTimeout(() => res.writeHead(302, {location: `${req.url}x`}).end(), 120);

      return;
    }

    res.writeHead(200, req.url === "/gzip" ? {...HTML, "content-encoding": "gzip"} : HTML);

    const timer = setInterval(() => res.write(req.url === "/gzip" ? zlib.gzipSync(" ") : " "), 20);

    res.on("close", () => clearInterval(timer));
  }, {lookup, timeoutMs: 300});

  for (const url of ["http://shop.example/silent", "http://shop.example/drip", "http://shop.example/gzip",
    "http://shop.example/hop", "http://stuck.example/"]) {
    const startedAt = Date.now();

    assert.equal(await load(url), "", url);

    const elapsed = Date.now() - startedAt;

    assert.ok(elapsed >= 250 && elapsed < 1000, `${url} ${elapsed}ms`);
  }

  assert.equal(stuckHosts.length, 1);
  await waitForClose(sockets);
});

test("GP-11 기본 제한 시간은 3초다", async (t) => {
  const {load} = await setup(t, sendMeta, {lookup: () => {}});
  const startedAt = Date.now();

  assert.equal(await load(PAGE), "");

  const elapsed = Date.now() - startedAt;

  assert.ok(elapsed >= 2900 && elapsed < 3800, `${elapsed}ms`);
});

test("GP-11 중간에 끊긴 응답과 업그레이드 응답도 던지지 않는다", async (t) => {
  const {load} = await setup(t, (req, res) => {
    if (req.url === "/upgrade") {
      res.socket.end("HTTP/1.1 101 Switching Protocols\r\nUpgrade: x\r\nConnection: Upgrade\r\n\r\n");

      return;
    }

    if (req.url === "/reset") {
      res.socket.destroy();

      return;
    }

    res.writeHead(200, {...HTML, "content-length": 1000});
    res.write(META, () => res.socket.destroy());
  });

  for (const path of ["upgrade", "reset", "cut"]) {
    assert.equal(await load(`http://shop.example/${path}`), "", path);
  }
});

test("GP-11 미리보기 이미지는 https만 쓴다", async (t) => {
  assert.equal(readPreviewImageUrl("http://img.example/a.jpg", "https://shop.example/"), "");
  assert.equal(readPreviewImageUrl("javascript:alert(1)", "https://shop.example/"), "");
  assert.equal(readPreviewImageUrl("/a.jpg", "http://shop.example/"), "");
  assert.equal(readPreviewImageUrl("/a.jpg", "https://shop.example/"), "https://shop.example/a.jpg");

  const {load} = await setup(t, (req, res) => res.writeHead(200, HTML).end(
      `<meta property="og:image" content="http://img.example/a.jpg">${req.url === "/both" ? META : ""}`));

  assert.equal(await load(PAGE), "");
  assert.equal(await load("http://shop.example/both"), IMAGE);
});

test("GP-11 2048자를 넘는 제품 링크와 이미지 주소는 쓰지 않는다", async (t) => {
  const fit = (base, length) => base + "a".repeat(length - base.length);
  const {load, requests} = await setup(t, sendMeta);

  assert.equal(await load(fit(PAGE, 2049)), "");
  assert.deepEqual(requests, []);
  assert.equal(await load(fit(PAGE, 2048)), IMAGE);

  const longest = fit("https://img.example/", 2048);

  assert.equal(readPreviewImageUrl(longest), longest);
  assert.equal(readPreviewImageUrl(`${longest}a`), "");
  // 짧게 적어도 인코딩하면 길어지는 주소는 결과 길이로 본다.
  assert.equal(readPreviewImageUrl(`https://img.example/${"텐".repeat(300)}`), "");
});

test("GP-11 한 번에 10개까지만 열고 넘친 링크는 캐시하지 않는다", async (t) => {
  const waiting = [];
  const {load, requests} = await setup(t, (req, res) => {
    if (req.url.startsWith("/held")) {
      waiting.push(() => req.url === "/held0" ? res.writeHead(500).end() : sendMeta(req, res));

      return;
    }

    sendMeta(req, res);
  });
  const url = (path) => `http://shop.example/${path}`;
  const held = Array.from({length: 10}, (_, index) => load(url(`held${index}`)));
  const shared = load(url("held1"));

  assert.equal(await load(url("extra")), "");

  while (waiting.length < 10) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }

  assert.equal(requests.length, 10);
  waiting.forEach((release) => release());
  assert.deepEqual(await Promise.all(held), ["", ...Array(9).fill(IMAGE)]);
  assert.equal(await shared, IMAGE);

  // 실패한 조회까지 자리를 모두 돌려줘야 다시 10개를 열 수 있다.
  const next = ["extra", ...Array.from({length: 9}, (_, index) => `next${index}`)];

  assert.deepEqual(await Promise.all(next.map((path) => load(url(path)))), Array(10).fill(IMAGE));
  assert.equal(requests.length, 20);
});

test("GP-11 시간 초과와 막힌 주소도 자리를 돌려준다", async (t) => {
  const lookup = (hostname, options, callback) => {
    if (!hostname.startsWith("stuck")) {
      lookupAs({})(hostname, options, callback);
    }
  };
  const {load} = await setup(t, sendMeta, {lookup, timeoutMs: 200});

  await Promise.all(Array.from({length: 10}, (_, index) => load(`http://stuck${index}.example/`)));

  for (let index = 0; index < 11; index += 1) {
    assert.equal(await load(`http://127.0.0.1/${index}`), "");
  }

  assert.equal(await load(PAGE), IMAGE);
});

test("GP-11 악의적인 512KB 입력도 1초 안에 훑는다", () => {
  const size = 512 * 1024;

  ["<meta", "<meta ", "<meta a", "<", " ", "a=", "a=\"", "<meta a=\"b' ", `<meta ${"a".repeat(4000)}>`,
    `<meta ${"a".repeat(64)}${" ".repeat(4000)}>`, `<meta ${"a ".repeat(2000)}>`, `<meta ${"a=\"b' ".repeat(600)}>`,
  ].forEach((unit) => {
    [unit.repeat(Math.ceil(size / unit.length)).slice(0, size), `<meta ${unit.repeat(size / unit.length)}`]
        .forEach((html) => {
          const startedAt = performance.now();

          assert.equal(extractOgImage(html, PAGE), "");

          const elapsed = performance.now() - startedAt;

          assert.ok(elapsed < 1000, `${unit.slice(0, 20)} ${elapsed}ms`);
        });
  });
});

test("GP-11 같은 링크는 동시에 불러도 한 번만 읽고 실패도 캐시한다", async (t) => {
  const {load, requests} = await setup(t, (req, res) => {
    if (req.url === "/none") {
      res.writeHead(404).end();

      return;
    }

    sendMeta(req, res);
  });

  assert.deepEqual(await Promise.all([load(PAGE), load(PAGE)]), [IMAGE, IMAGE]);
  assert.equal(await load(PAGE), IMAGE);
  assert.equal(requests.length, 1);
  assert.equal(await load("http://shop.example/none"), "");
  assert.equal(await load("http://shop.example/none"), "");
  assert.equal(requests.length, 2);
});
