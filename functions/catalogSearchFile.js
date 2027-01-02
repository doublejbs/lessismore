import {Buffer} from "node:buffer";
import {createGearSegment, packGears} from "./catalogSearchEngine.js";

// 검색 파일의 형식(앱 레포 specs/CatalogSearch.md SQ-1). 첫 실행이 낱말을 나누고 장비 5만여 개를 객체로
// 만드는 데 대부분을 쓰므로, 예약 함수가 미리 나눈 값을 숫자 배열로 적는다.
//
// 첫 줄은 JSON {version, generatedAt, gearCount, ids, brands, facets, sections} 이고, 그 뒤에 sections 순서로
// 바이트가 온다. 덩어리마다 8바이트 자리에 맞춰, 읽을 때 복사하지 않고 그대로 숫자 배열로 본다.
//
// 낱말을 나누는 규칙·점수·형식을 바꾸면 버전과 catalogSearchData.js 의 경로를 함께 올린다.

export const SEARCH_FILE_VERSION = 2;

const NEW_LINE = 10;
const ALIGNMENT = 8;

const align = (length) => Math.ceil(length / ALIGNMENT) * ALIGNMENT;

const toBytes = (value) => typeof value === "string" ?
  Buffer.from(value) :
  Buffer.from(value.buffer, value.byteOffset, value.byteLength);

// 장비는 한 줄에 하나씩 적고, 결과로 내보낼 때만 읽는다. id 와 보유 수는 따로 적는다.
const toGearLine = (gear) => {
  const line = {...gear};

  delete line.id;
  delete line.count;

  return Buffer.from(JSON.stringify(line));
};

const toLineStarts = (lines) => {
  const starts = new Int32Array(lines.length + 1);

  lines.forEach((line, order) => {
    starts[order + 1] = starts[order] + line.length;
  });

  return starts;
};

/** id 순서로 정렬된 장비들({id, …, count}) → 파일 내용. */
export const encodeSearchFile = ({generatedAt, gears}) => {
  const {ids, brands, facets, text, ...numbers} = packGears(gears);
  const lines = gears.map(toGearLine);
  const sections = Object.entries({
    wordLines: text.words.lines,
    wordFlat: text.words.flat,
    wordStarts: text.words.documentStarts,
    compactLines: text.compacts.lines,
    compactFlat: text.compacts.flat,
    compactStarts: text.compacts.documentStarts,
    ...numbers,
    gearLines: Buffer.concat(lines),
    gearStarts: toLineStarts(lines),
  }).map(([name, value]) => [name, toBytes(value)]);
  const header = Buffer.from(`${JSON.stringify({
    version: SEARCH_FILE_VERSION,
    generatedAt,
    gearCount: gears.length,
    ids,
    brands,
    facets,
    sections: sections.map(([name, bytes]) => [name, bytes.length]),
  })}\n`);

  return Buffer.concat([header, ...sections.map(([, bytes]) => bytes)]
      .flatMap((bytes) => [bytes, Buffer.alloc(align(bytes.length) - bytes.length)]));
};

const decodeSegment = (content, headerLength, {ids, brands, facets, sections}) => {
  // 작은 파일은 공용 버퍼 가운데에 놓일 수 있다. 숫자 배열로 보려면 8바이트 자리에서 시작해야 한다.
  const aligned = content.byteOffset % ALIGNMENT === 0 ? content : new Uint8Array(content);
  const places = new Map();
  let start = align(headerLength);

  sections.forEach(([name, length]) => {
    places.set(name, [start, length]);
    start += align(length);
  });

  if (content.length !== start) {
    throw new Error("gear search file is incomplete");
  }

  const read = (ArrayType, name) => {
    const [at, length] = places.get(name);

    return new ArrayType(
        aligned.buffer, aligned.byteOffset + at, length / ArrayType.BYTES_PER_ELEMENT);
  };
  const readText = (name) => Buffer.from(read(Uint8Array, name)).toString();
  const [gearsAt] = places.get("gearLines");
  const gearStarts = read(Int32Array, "gearStarts");

  return createGearSegment({
    ids,
    brands,
    facets,
    text: {
      words: {
        lines: readText("wordLines"),
        flat: read(Int32Array, "wordFlat"),
        documentStarts: read(Int32Array, "wordStarts"),
      },
      compacts: {
        lines: readText("compactLines"),
        flat: read(Int32Array, "compactFlat"),
        documentStarts: read(Int32Array, "compactStarts"),
      },
    },
    brandIds: read(Int32Array, "brandIds"),
    facetIds: read(Int32Array, "facetIds"),
    baseScores: read(Float64Array, "baseScores"),
    counts: read(Float64Array, "counts"),
    weights: read(Float64Array, "weights"),
    createDates: read(Float64Array, "createDates"),
  }, (order) => JSON.parse(content.toString(
      "utf8", gearsAt + gearStarts[order], gearsAt + gearStarts[order + 1])));
};

/** 파일 내용 → {generatedAt, segment}. 모양이 틀리거나 잘린 파일이면 던진다. */
export const decodeSearchFile = (content) => {
  const headerLength = content.indexOf(NEW_LINE) + 1;
  const header = JSON.parse(content.toString("utf8", 0, headerLength));
  const {version, generatedAt, gearCount} = header;

  if (version !== SEARCH_FILE_VERSION || !Number.isFinite(Date.parse(generatedAt))) {
    throw new Error("unexpected gear search file");
  }

  const segment = decodeSegment(content, headerLength, header);

  if (segment.ids.length !== gearCount || gearCount === 0) {
    throw new Error("gear search file is incomplete");
  }

  return {generatedAt, segment};
};
