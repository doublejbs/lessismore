import {createLruCache} from "./asyncLoader.js";
import {compareText} from "./compareText.js";
import {getBrandKey} from "./gearKeys.js";

// 장비·게시글 검색과 순위(앱 레포 specs/CatalogSearch.md SQ-3~5·SQ-8). 파일·네트워크를 쓰지 않는다.
//
// 장비마다 글자를 훑지 않고 카탈로그에 나온 낱말(과 띄어쓰기를 없앤 이름)을 한 번씩만 훑은 뒤, 그 낱말을
// 가진 장비로 옮긴다. 찾는 결과는 전부 훑는 것과 같다.
//
// 색인은 조각(segment)으로 나뉜다. 큰 조각은 예약 함수가 미리 나눠 둔 낱말(packed)로 만들고, 그 뒤에 추가된
// 장비는 작은 조각으로 붙인다. 낱말을 나누는 규칙이나 점수를 바꾸면 검색 파일의 버전을 올린다
// (catalogSearchFile.js) — 파일에는 옛 규칙으로 나눈 낱말이 들어 있다.

export const SearchSort = Object.freeze({
  RELEVANCE: "relevance",
  POPULAR: "count_desc",
  LATEST: "createDate_desc",
  WEIGHT_ASC: "weight_asc",
  WEIGHT_DESC: "weight_desc",
});

export const NumericFilter = Object.freeze({
  MEASURED: "weight>0",
  UNMEASURED: "weight=0",
});

// 한 조건에서 넘길 수 있는 최대 건수. 앱의 페이지 계산이 이 값을 쓴다(SQ-5).
export const MAX_PAGED_HITS = 1000;

const DEFAULT_MIN_LENGTH_FOR_1_TYPO = 4;
const DEFAULT_MIN_LENGTH_FOR_2_TYPOS = 8;

// 글자 일치 점수. 1점을 2로 적는다(오타 2자가 0.5점). 말 하나의 점수는 Uint8 에 담는다.
const SCORE_UNIT = 2;
const NAME_SCORES = {whole: 12, prefix: 8, part: 2, typos: [0, 2, 1]};
// 색·크기는 온전히 같아도 이름의 앞부분보다 뒤다(`블랙` → 블랙다이아몬드가 검은색 장비보다 앞).
const OPTION_SCORES = {whole: 6, prefix: 2, part: 2, typos: [0, 2, 1]};
const GEAR_SCORES = [NAME_SCORES, OPTION_SCORES];
const POST_SCORES = [
  {whole: 100, prefix: 90, part: 80, typos: [0, 70, 60]},
  {whole: 30, prefix: 27, part: 24, typos: [0, 21, 18]},
  {whole: 5, prefix: 4, part: 3, typos: [0, 2, 1]},
];

const BRAND_SCORE = 3 * SCORE_UNIT;
const MAX_COUNT_SCORE = 5;
const MAX_LENGTH_PENALTY = 2;
const WORDS_PER_PENALTY = 12;

// 말 하나의 일치 결과는 장비 수만큼의 바이트와 맞은 장비 번호다(대개 60KB 안팎). 이름 200개 붙여넣기에
// 서로 다른 말이 600개쯤 나온다.
const MAX_CACHED_TERMS = 1000;

// 검색어 하나에서 보는 말의 수. 100자에는 많아야 50개가 들어간다. 더 긴 요청이 CPU 를 오래 잡지 않게 한다.
const MAX_TERMS = 50;

// --- 글자 맞추기(SQ-3) ---

// eslint-disable-next-line no-control-regex
const ASCII_PATTERN = /^[\u0000-\u007F]*$/;

// ™ 은 NFKC 가 `TM` 으로 바꾸므로 먼저 지운다. `Övik` 을 `ovik` 으로도 찾게 로마자의 악센트를 뗀다 —
// 가나의 탁점(U+3099)은 남는다.
const normalizeText = (value) => {
  const text = String(value ?? "").replace(/[™®©]/g, "");
  const folded = ASCII_PATTERN.test(text) ?
    text :
    text.normalize("NFKD").replace(/[\u0300-\u036F]/g, "").normalize("NFKC");

  return folded.toLowerCase().replace(/['’‘`]/g, "");
};

export const splitWords = (value) =>
  normalizeText(value).split(/[^\p{L}\p{N}]+/u).filter(Boolean);

// 영어 단수·복수로 볼 수 있는 표기들. 카탈로그에 없는 표기는 걸리지 않으므로 넉넉히 만든다.
export const getPluralForms = (word) => {
  if (!/^[a-z]{3,}$/.test(word)) {
    return [word];
  }

  const singulars = [
    word,
    ...(/[^aeiou]ies$/.test(word) ? [`${word.slice(0, -3)}y`] : []),
    ...(/ives$/.test(word) ? [`${word.slice(0, -3)}fe`] : []),
    ...(/(?:s|x|z|ch|sh)es$/.test(word) ? [word.slice(0, -2)] : []),
    ...(/[^su]s$/.test(word) ? [word.slice(0, -1)] : []),
  ];

  return [...new Set(singulars.flatMap((singular) => [
    singular,
    `${singular}s`,
    ...(/(?:s|x|z|ch|sh)$/.test(singular) ? [`${singular}es`] : []),
    ...(/[^aeiou]y$/.test(singular) ? [`${singular.slice(0, -1)}ies`] : []),
    ...(/ife$/.test(singular) ? [`${singular.slice(0, -2)}ves`] : []),
  ]))];
};

// 글자를 32칸에 나눠 담은 표시. 한 번 고치면 한쪽에만 있는 글자가 하나씩만 생긴다.
const getLetterMask = (word) => {
  let mask = 0;

  for (let index = 0; index < word.length; index += 1) {
    mask |= 1 << (word.charCodeAt(index) & 31);
  }

  return mask;
};

const hasMoreBits = (mask, limit) => {
  let rest = mask;

  for (let count = 0; count <= limit; count += 1) {
    if (rest === 0) {
      return false;
    }

    rest &= rest - 1;
  }

  return true;
};

// 낱말마다 새 배열을 만들지 않게 함께 쓰는 세 줄. 늘어난 길이는 남지만 검색어 길이를 넘지 않는다.
const typoRows = [[], [], []];

// 넣기·빼기·바꾸기·이웃 글자 뒤바꾸기 횟수. limit 을 넘으면 limit + 1.
export const getTypoCount = (a, b, limit) => {
  if (Math.abs(a.length - b.length) > limit) {
    return limit + 1;
  }

  let [beforePrevious, previous, current] = typoRows;

  for (let j = 0; j <= b.length; j += 1) {
    previous[j] = j;
  }

  for (let i = 1; i <= a.length; i += 1) {
    let lowest = i;

    current[0] = i;

    for (let j = 1; j <= b.length; j += 1) {
      let count = Math.min(
          previous[j] + 1,
          current[j - 1] + 1,
          previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
      );

      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        count = Math.min(count, beforePrevious[j - 2] + 1);
      }

      current[j] = count;
      lowest = Math.min(lowest, count);
    }

    if (lowest > limit) {
      return limit + 1;
    }

    [beforePrevious, previous, current] = [previous, current, beforePrevious];
  }

  return Math.min(previous[b.length], limit + 1);
};

// --- 글자 색인 ---

const TIER_BITS = 2;
const TIER_MASK = (1 << TIER_BITS) - 1;

// 글자 조각과 문서마다 나온 순서. flat 은 문서 순서대로 적은 조각 번호이고, 칸이 바뀌는 곳에
// `-1 - 칸 등급` 을 둔다(따옴표 구절이 두 칸에 걸치지 않게).
const createVocabulary = () => {
  const ids = new Map();
  const flat = [];
  const documentStarts = [0];

  const addDocument = (fields) => {
    fields.forEach(({pieces, tier}) => {
      flat.push(-1 - tier);
      pieces.forEach((piece) => {
        let id = ids.get(piece);

        if (id === undefined) {
          id = ids.size;
          ids.set(piece, id);
        }

        flat.push(id);
      });
    });
    documentStarts.push(flat.length);
  };

  const pack = () => ({
    lines: [...ids.keys()].join("\n"),
    flat: Int32Array.from(flat),
    documentStarts: Int32Array.from(documentStarts),
  });

  return {addDocument, pack};
};

// 조각 번호 → 그것이 나온 문서들(starts 로 나눈 postings).
const createPostings = ({flat, documentStarts}, pieceCount) => {
  const starts = new Int32Array(pieceCount + 1);

  for (let at = 0; at < flat.length; at += 1) {
    if (flat[at] >= 0) {
      starts[flat[at] + 1] += 1;
    }
  }

  for (let id = 0; id < pieceCount; id += 1) {
    starts[id + 1] += starts[id];
  }

  const ends = starts.slice();
  const postings = new Int32Array(starts[pieceCount]);

  for (let document = 0; document + 1 < documentStarts.length; document += 1) {
    let tier = 0;

    for (let at = documentStarts[document]; at < documentStarts[document + 1]; at += 1) {
      const id = flat[at];

      if (id < 0) {
        tier = -1 - id;
      } else {
        postings[ends[id]] = (document << TIER_BITS) | tier;
        ends[id] += 1;
      }
    }
  }

  return {starts, postings};
};

const splitLines = (lines) => (lines === "" ? [] : lines.split("\n"));

// 줄마다 시작하는 자리. 줄 번호 id 의 글은 starts[id] 부터 starts[id + 1] - 1 앞까지다.
const getLineStarts = (texts) => {
  const starts = new Int32Array(texts.length + 1);

  texts.forEach((text, id) => {
    starts[id + 1] = starts[id] + text.length + 1;
  });

  return starts;
};

// at 이 들어 있는 줄 번호. from 은 그보다 뒤가 아닌 줄이다.
const findLine = (starts, at, from = 0) => {
  let id = from;
  let end = starts.length - 1;

  while (end - id > 1) {
    const middle = (id + end) >> 1;

    if (starts[middle] <= at) {
      id = middle;
    } else {
      end = middle;
    }
  }

  return id;
};

const buildWords = (packed) => {
  const texts = splitLines(packed.lines);

  return {
    texts,
    ...createPostings(packed, texts.length),
    flat: packed.flat,
    documentStarts: packed.documentStarts,
    lines: packed.lines,
    lineStarts: getLineStarts(texts),
    ids: new Map(texts.map((text, id) => [text, id])),
    masks: Int32Array.from(texts, getLetterMask),
  };
};

const BUCKET_COUNT = 2 ** 16;

// 띄어쓰기 앞뒤 두 글자가 들어갈 칸. 다른 글자와 겹칠 수 있어 찾은 뒤 글자를 다시 견준다.
const getBucket = (before, after) => (Math.imul(before, 31) + after) & (BUCKET_COUNT - 1);

// 띄어쓰기를 없앤 이름들. 낱말 안에서 맞는 것은 낱말 쪽이 이미 찾으므로 띄어쓰기를 걸치는 것만 찾으면 된다 —
// 띄어쓰기가 있던 자리를 앞뒤 두 글자로 묶어 둔다.
const buildCompacts = (packed) => {
  const spaced = splitLines(packed.lines);
  const texts = packed.lines.replaceAll(" ", "");
  const lineStarts = new Int32Array(spaced.length + 1);
  const bucketStarts = new Int32Array(BUCKET_COUNT + 1);
  const boundaries = [];
  let removed = 0;
  let line = 0;

  for (let at = 0; at < packed.lines.length; at += 1) {
    const code = packed.lines.charCodeAt(at);

    if (code === 32) {
      boundaries.push(at - removed);
      removed += 1;
    } else if (code === 10) {
      line += 1;
      lineStarts[line] = at - removed + 1;
    }
  }

  lineStarts[spaced.length] = texts.length + 1;

  const buckets = Uint16Array.from(boundaries, (at) =>
    getBucket(texts.charCodeAt(at - 1), texts.charCodeAt(at)));

  buckets.forEach((bucket) => {
    bucketStarts[bucket + 1] += 1;
  });

  for (let bucket = 0; bucket < BUCKET_COUNT; bucket += 1) {
    bucketStarts[bucket + 1] += bucketStarts[bucket];
  }

  const ends = bucketStarts.slice();
  const positions = new Int32Array(boundaries.length);

  buckets.forEach((bucket, order) => {
    positions[ends[bucket]] = boundaries[order];
    ends[bucket] += 1;
  });

  return {
    ...createPostings(packed, spaced.length), texts, lineStarts, bucketStarts, positions,
  };
};

// 문서를 하나씩 받아 나눈 낱말로 만든다. words 는 [{pieces, tier}], compacts 는 pieces 마다 띄어 쓴 글이다.
const createTextPacker = () => {
  const words = createVocabulary();
  const compacts = createVocabulary();

  const add = (document) => {
    words.addDocument(document.words);
    compacts.addDocument(document.compacts);
  };

  return {add, pack: () => ({words: words.pack(), compacts: compacts.pack()})};
};

const buildTextSegment = ({words, compacts}) => ({
  size: words.documentStarts.length - 1,
  words: buildWords(words),
  compacts: buildCompacts(compacts),
});

// ranks 는 점수가 같을 때의 순서(문서 번호 → 차례)다.
const createTextIndex = (tierScores, segments, ranks) => {
  const size = segments.reduce((sum, segment) => sum + segment.size, 0);
  const documentsByRank = new Int32Array(size);
  let offset = 0;

  ranks.forEach((rank, document) => {
    documentsByRank[rank] = document;
  });

  return {
    size,
    ranks,
    documentsByRank,
    tierScores,
    segments: segments.map((segment) => {
      const placed = {...segment, offset};

      offset += segment.size;

      return placed;
    }),
    termCache: createLruCache({maxSize: MAX_CACHED_TERMS, ttlMs: Infinity}),
  };
};

// 말 하나가 맞은 문서들: 문서마다의 점수(0이면 없음)와 맞은 문서 번호(순서는 정해져 있지 않다).
const raiseScore = ({scores, documents}, document, score) => {
  if (scores[document] === 0) {
    documents.push(document);
  }

  if (scores[document] < score) {
    scores[document] = score;
  }
};

// 조각 하나를 가진 문서들의 점수를 올린다. scores 는 등급별 점수.
const raiseScores = (matches, offset, {starts, postings}, id, scores) => {
  for (let at = starts[id]; at < starts[id + 1]; at += 1) {
    raiseScore(matches, offset + (postings[at] >> TIER_BITS), scores[postings[at] & TIER_MASK]);
  }
};

const raiseLooseMatches = (matches, {words, compacts, offset}, tierScores, text) => {
  const wholeScores = tierScores.map(({whole}) => whole);
  const prefixScores = tierScores.map(({prefix}) => prefix);
  const partScores = tierScores.map(({part}) => part);
  const {lines, lineStarts} = words;

  for (let at = lines.indexOf(text), id = 0; at >= 0; at = lines.indexOf(text, lineStarts[id])) {
    id = findLine(lineStarts, at, id);

    const isPrefix = at === lineStarts[id];
    const isWhole = isPrefix && at + text.length + 1 === lineStarts[id + 1];

    raiseScores(matches, offset, words, id,
        isWhole ? wholeScores : isPrefix ? prefixScores : partScores);
    id += 1;
  }

  // 말의 몇 번째 글자 앞에 띄어쓰기가 있었는지를 하나씩 대 본다.
  for (let length = 1; length < text.length; length += 1) {
    const bucket = getBucket(text.charCodeAt(length - 1), text.charCodeAt(length));

    for (let order = compacts.bucketStarts[bucket];
      order < compacts.bucketStarts[bucket + 1]; order += 1) {
      const at = compacts.positions[order] - length;

      if (at >= 0 && compacts.texts.startsWith(text, at)) {
        raiseScores(matches, offset, compacts, findLine(compacts.lineStarts, at), partScores);
      }
    }
  }
};

const raiseWholeMatches = (matches, {words, offset}, tierScores, texts) => {
  const scores = tierScores.map(({whole}) => whole);

  texts.forEach((text) => {
    const id = words.ids.get(text);

    if (id !== undefined) {
      raiseScores(matches, offset, words, id, scores);
    }
  });
};

// 고친 말은 온전한 단어와 같을 때만 쓴다.
const raiseTypoMatches = (matches, {words, offset}, tierScores, text, limit) => {
  const {texts, lineStarts, masks} = words;
  const mask = getLetterMask(text);

  for (let id = 0; id < texts.length; id += 1) {
    const length = lineStarts[id + 1] - lineStarts[id] - 1;

    if (Math.abs(length - text.length) <= limit &&
      !hasMoreBits(mask & ~masks[id], limit) && !hasMoreBits(masks[id] & ~mask, limit)) {
      const count = getTypoCount(text, texts[id], limit);

      if (count > 0 && count <= limit) {
        raiseScores(matches, offset, words, id, tierScores.map(({typos}) => typos[count]));
      }
    }
  }
};

// 따옴표 구절: 한 칸 안에 이어진 단어 그대로.
const raisePhraseMatches = (matches, {words, offset}, tierScores, phrase) => {
  const ids = phrase.map((word) => words.ids.get(word));

  if (ids.includes(undefined)) {
    return;
  }

  const {starts, postings, flat, documentStarts} = words;
  const [first] = ids;

  for (let at = starts[first]; at < starts[first + 1]; at += 1) {
    const document = postings[at] >> TIER_BITS;
    const score = tierScores[postings[at] & TIER_MASK].whole;

    for (let start = documentStarts[document];
      matches.scores[offset + document] < score && start < documentStarts[document + 1];
      start += 1) {
      if (ids.every((id, order) => flat[start + order] === id)) {
        raiseScore(matches, offset + document, score);
      }
    }
  }
};

// --- 검색어 ---

// 사용자가 띄어 쓴 묶음과 그 안의 말들. 따옴표 구절은 한 묶음·한 말이다.
const parseGroups = (query, hasPhrases) =>
  Array.from(query.matchAll(hasPhrases ? /"([^"]*)"|[^\s"]+/g : /\S+/g), (match) => {
    const words = splitWords(match[0]);
    const isPhrase = match[1] !== undefined;

    return {
      start: match.index,
      end: match.index + match[0].length,
      terms: isPhrase && words.length > 0 ?
        [{text: words.join(" "), words, isPhrase}] :
        words.map((word) => ({text: word, words: [word], isPhrase})),
    };
  }).filter(({terms}) => terms.length > 0);

const limitTerms = (groups) => {
  let count = 0;

  return groups.filter(({terms}) => {
    count += terms.length;

    return count <= MAX_TERMS;
  });
};

const getTermKey = ({text, isPhrase}) => (isPhrase ? `"${text}"` : text);

// checkTime 은 말 하나를 훑기 전마다 부른다. 시간을 다 썼으면 던져서 멈춘다.
const parseSearch = ({
  query,
  optionalWords = [],
  queryType,
  minWordSizefor1Typo,
  minWordSizefor2Typos = DEFAULT_MIN_LENGTH_FOR_2_TYPOS,
  ignorePlurals = false,
  advancedSyntax = false,
  removeWordsIfNoResults,
  checkTime = () => {},
}) => {
  const isWholeWord = queryType === "prefixNone";
  const optionalKeys = new Set(optionalWords
      .flatMap((text) => parseGroups(text, advancedSyntax))
      .flatMap(({terms}) => terms.map(getTermKey)));

  return {
    groups: limitTerms(parseGroups(query, advancedSyntax)).map((group) => ({
      ...group,
      terms: group.terms.map((term) =>
        ({...term, isOptional: optionalKeys.has(getTermKey(term))})),
    })),
    canRemoveWords: removeWordsIfNoResults === "lastWords",
    rules: {
      checkTime,
      isWholeWord,
      hasPlurals: Array.isArray(ignorePlurals) && ignorePlurals.includes("en"),
      minLengths: [
        minWordSizefor1Typo ?? DEFAULT_MIN_LENGTH_FOR_1_TYPO, minWordSizefor2Typos,
      ],
      // 앱이 온전한 단어만 찾으면서 오타 길이를 따로 정하면, 맞는 장비가 있어도 카탈로그의 다른 표기
      // (`western` 의 `Westen`)를 함께 찾으라는 뜻이다(SR-14).
      hasTyposFirst: isWholeWord && minWordSizefor1Typo !== undefined,
    },
  };
};

const getTypoLimit = ({text, isPhrase}, [minLength1, minLength2]) => {
  if (isPhrase || text.length < minLength1) {
    return 0;
  }

  return text.length < minLength2 ? 1 : 2;
};

// 말 하나 → {scores, documents}.
const matchTerm = (index, term, rules, hasTypos) => {
  const typoLimit = hasTypos ? getTypoLimit(term, rules.minLengths) : 0;
  const isWhole = term.isPhrase || rules.isWholeWord;
  const hasPlurals = rules.hasPlurals && !term.isPhrase;
  const key = [getTermKey(term), typoLimit, isWhole, hasPlurals].join("|");
  const cached = index.termCache.get(key);

  if (cached) {
    return cached;
  }

  rules.checkTime();

  // 오타 단계는 오타 없이 찾은 것에 고친 말을 더한다.
  const exact = typoLimit > 0 ? matchTerm(index, term, rules, false) : null;
  const found = exact ?
    {scores: exact.scores.slice(), documents: Array.from(exact.documents)} :
    {scores: new Uint8Array(index.size), documents: []};
  const wholeTexts = hasPlurals ? getPluralForms(term.text) : [term.text];

  index.segments.forEach((segment) => {
    if (typoLimit > 0) {
      raiseTypoMatches(found, segment, index.tierScores, term.text, typoLimit);
    } else if (term.words.length > 1) {
      raisePhraseMatches(found, segment, index.tierScores, term.words);
    } else if (isWhole) {
      raiseWholeMatches(found, segment, index.tierScores, wholeTexts);
    } else {
      raiseLooseMatches(found, segment, index.tierScores, term.text);
    }
  });

  const matches = {scores: found.scores, documents: Int32Array.from(found.documents)};

  index.termCache.set(key, matches);

  return matches;
};

// --- 단계별 찾기(SQ-3) ---

// 점수가 있는 문서만 남긴다. 흔한 말은 수만 건이라 배열의 filter 대신 반복문으로 돈다.
const keepMatched = (documents, scores) => {
  const kept = new Int32Array(documents.length);
  let size = 0;

  for (let order = 0; order < documents.length; order += 1) {
    if (scores[documents[order]] > 0) {
      kept[size] = documents[order];
      size += 1;
    }
  }

  return kept.subarray(0, size);
};

// 꼭 있어야 하는 말이 모두 맞는 문서. 모두 없어도 되는 말이면 하나는 맞아야 한다.
// emptyLengths 는 말을 뒤에서부터 빼며 다시 찾는 동안 함께 쓴다(오타 단계인지 → 0건이 된 말의 수).
const findDocuments = ({index, terms, rules, hasTypos, isAllowed, emptyLengths}) => {
  const required = terms.filter(({isOptional}) => !isOptional);

  if (required.length === 0) {
    const isSeen = new Uint8Array(index.size);

    return terms.flatMap((term) =>
      Array.from(matchTerm(index, term, rules, hasTypos).documents.filter((document) => {
        const isNew = isSeen[document] === 0;

        isSeen[document] = 1;

        return isNew && isAllowed(document);
      })));
  }

  // 앞의 몇 말에서 이미 남은 문서가 없었으면, 그 말들로 시작하는 검색어도 0건이다.
  const emptyLength = emptyLengths.get(hasTypos) ?? Infinity;

  if (required.length >= emptyLength) {
    return [];
  }

  const [first, ...rest] = required;
  let documents = matchTerm(index, first, rules, hasTypos).documents.filter(isAllowed);

  // 남은 문서가 없으면 뒤의 말은 찾지 않는다.
  for (const [order, term] of rest.entries()) {
    if (documents.length === 0) {
      emptyLengths.set(hasTypos, order + 1);

      return documents;
    }

    documents = keepMatched(documents, matchTerm(index, term, rules, hasTypos).scores);
  }

  if (documents.length === 0) {
    emptyLengths.set(hasTypos, required.length);
  }

  return documents;
};

const uniqueTerms = (terms) =>
  [...new Map(terms.map((term) => [getTermKey(term), term])).values()];

// 띄어쓰기를 없앤 말 하나로 합친다. 합칠 말이 둘이 안 되면 null.
const joinTerms = (terms) => {
  const joined = terms.filter(({isOptional, isPhrase}) => !isOptional && !isPhrase);

  if (joined.length < 2) {
    return null;
  }

  const text = joined.map((term) => term.text).join("");

  return [
    {text, words: [text], isPhrase: false, isOptional: false},
    ...terms.filter((term) => !joined.includes(term)),
  ];
};

// 결과가 나온 단계의 {documents, terms, hasTypos}. 없으면 null.
const findInStages = ({index, groups, rules, isAllowed, emptyLengths}) => {
  const allTerms = groups.flatMap((group) => group.terms);
  const terms = uniqueTerms(allTerms);
  const joined = rules.isWholeWord ? null : joinTerms(allTerms);
  const stages = [
    {terms, hasTypos: rules.hasTyposFirst},
    // 합친 말은 말을 뺄 때마다 달라져 앞의 결과를 쓸 수 없다.
    ...(joined ? [{terms: joined, hasTypos: false, emptyLengths: new Map()}] : []),
    ...(!rules.hasTyposFirst &&
      terms.some((term) => getTypoLimit(term, rules.minLengths) > 0) ?
      [{terms, hasTypos: true}] : []),
  ];

  for (const stage of stages) {
    const documents = findDocuments({index, rules, isAllowed, emptyLengths, ...stage});

    if (documents.length > 0) {
      return {...stage, documents};
    }
  }

  return null;
};

// 거르고 남은 문서(isAllowed) 가운데 찾은 문서(순서 없음)와 문서별 글자 점수. 0건이면 뒤의 묶음부터 빼며 처음 나오는 데서 멈춘다.
const findMatches = (index, request, isAllowed = () => true) => {
  const {query} = request;
  const {groups, rules, canRemoveWords} = parseSearch(request);
  const hasRequired = (group) => group.terms.some(({isOptional}) => !isOptional);
  // 없어도 되는 말만 뺀 것은 다시 찾아도 0건이다.
  const counts = groups.map((_, position) => position + 1).reverse()
      .filter((count) => count === groups.length ||
        (canRemoveWords && hasRequired(groups[count])));

  const emptyLengths = new Map();

  for (const count of counts) {
    const found = findInStages({
      index, groups: groups.slice(0, count), rules, isAllowed, emptyLengths,
    });

    if (found) {
      const matches = found.terms.map((term) =>
        matchTerm(index, term, rules, found.hasTypos).scores);

      return {
        documents: found.documents,
        terms: found.terms,
        getTextScore: (document) =>
          matches.reduce((sum, scores) => sum + scores[document], 0),
        ...(count < groups.length ? {
          queryAfterRemoval: `${query.slice(0, groups[count - 1].end).trim()} ` +
            `<em>${query.slice(groups[count].start).trim()}</em>`,
        } : {}),
      };
    }
  }

  return {documents: [], terms: [], getTextScore: () => 0};
};

const getResultEnd = ({page, hitsPerPage}) =>
  Math.min(MAX_PAGED_HITS, (page + 1) * hitsPerPage);

// 점수가 높은 순(같으면 ranks 순)으로 앞의 count 개. 점수와 순서를 수 하나로 합쳐 숫자 정렬로 끝낸다.
// 전부 정렬하지 않고, 두 배가 모일 때마다 뒤를 버린다.
const sortByScore = ({ranks, documentsByRank}, documents, getScore, count) => {
  const RANK_LIMIT = 2 ** 20;
  const keys = new Float64Array(Math.min(documents.length, count * 2));
  let size = 0;
  let lowest = -Infinity;
  const keepBest = () => {
    keys.subarray(0, size).sort().reverse();
    size = Math.min(size, count);
  };

  for (let order = 0; count > 0 && order < documents.length; order += 1) {
    const document = documents[order];
    const key = Math.round(getScore(document) * 1000) * RANK_LIMIT +
      (RANK_LIMIT - 1 - ranks[document]);

    if (key > lowest) {
      keys[size] = key;
      size += 1;

      if (size === count * 2) {
        keepBest();
        lowest = keys[count - 1];
      }
    }
  }

  keepBest();

  return Array.from(keys.subarray(0, size), (key) =>
    documentsByRank[RANK_LIMIT - 1 - (((key % RANK_LIMIT) + RANK_LIMIT) % RANK_LIMIT)]);
};

const isEmptyQuery = ({query}) => query.trim().length === 0;

// sorted 는 앞에서부터 이 쪽이 끝나는 데까지만 있어도 된다. toHit 은 문서 번호를 받아 결과 하나를 만든다.
const toResult = ({page, hitsPerPage}, sorted, nbHits, toHit, queryAfterRemoval) => ({
  // sorted 는 Int32Array 일 수도 있다.
  hits: Array.from(
      sorted.slice(page * hitsPerPage, getResultEnd({page, hitsPerPage})), toHit),
  nbHits,
  page,
  nbPages: hitsPerPage > 0 ?
    Math.ceil(Math.min(nbHits, MAX_PAGED_HITS) / hitsPerPage) :
    0,
  hitsPerPage,
  ...(queryAfterRemoval ? {queryAfterRemoval} : {}),
});

// --- 장비 ---

const toFacetText = (value) => String(value ?? "").normalize("NFC").trim().toLowerCase();

// 값 조합마다 번호를 하나씩 준다.
const createNumbering = () => {
  const ids = new Map();
  const values = [];

  const getId = (key, createValue) => {
    if (!ids.has(key)) {
      ids.set(key, values.length);
      values.push(createValue());
    }

    return ids.get(key);
  };

  return {getId, values};
};

const getBrandWords = (gear) => {
  const words = splitWords(gear.company);
  const canonicalWords = splitWords(getBrandKey(gear.company));

  // `Westen Mountaineering`·`Therm-a-Rest` 로 적힌 장비도 정식 표기로 찾는다.
  return {
    words,
    canonicalWords: canonicalWords.join(" ") === words.join(" ") ? [] : canonicalWords,
  };
};

const sortById = (gears) => [...gears].sort((a, b) => compareText(a.id, b.id));

/**
 * 장비들 → 나눈 낱말과 순위·정렬·거르기에 쓰는 값. 문자열·문자열 배열·숫자 배열뿐이라 파일에 그대로 적는다.
 * 장비는 {id, name, …, count} 이고 id 순서로 받는다.
 */
export const packGears = (gears) => {
  const text = createTextPacker();
  const brands = createNumbering();
  const facets = createNumbering();
  const brandIds = [];
  const facetIds = [];
  const baseScores = [];

  gears.forEach((gear) => {
    const {words: companyWords, canonicalWords} = getBrandWords(gear);
    const names = [
      splitWords(gear.companyKorean),
      companyWords,
      splitWords(gear.nameKorean),
      splitWords(gear.name),
    ];
    const japaneseWords = splitWords(gear.nameJapanese);
    const [companyKorean, company, nameKorean, name] = names;
    const options = [gear.color, gear.colorKorean, gear.size, gear.sizeKorean].map(splitWords);

    text.add({
      words: [
        ...[...names, canonicalWords, japaneseWords].map((pieces) => ({pieces, tier: 0})),
        ...options.map((pieces) => ({pieces, tier: 1})),
      ].filter(({pieces}) => pieces.length > 0),
      compacts: [{
        pieces: [
          [...companyKorean, ...nameKorean],
          [...company, ...name],
          ...(canonicalWords.length > 0 ? [[...canonicalWords, ...name]] : []),
          japaneseWords,
        ].filter((words) => words.length > 1).map((words) => words.join(" ")),
        tier: 0,
      }],
    });
    brandIds.push(brands.getId(`${gear.company}|${gear.companyKorean}`, () =>
      [companyKorean, company, canonicalWords].map((words) => words.join(""))));

    const facet = [
      `company:${toFacetText(gear.company)}`,
      `companyKorean:${toFacetText(gear.companyKorean)}`,
      `category:${toFacetText(gear.category)}`,
    ];

    facetIds.push(facets.getId(JSON.stringify(facet), () => facet));
    baseScores.push(SCORE_UNIT * (
      Math.min(MAX_COUNT_SCORE, Math.log2(1 + (gear.count || 0))) +
      (gear.weight > 0 ? 1 : 0) -
      Math.min(MAX_LENGTH_PENALTY, names.flat().length / WORDS_PER_PENALTY)
    ));
  });

  return {
    ids: gears.map(({id}) => id),
    text: text.pack(),
    brands: brands.values,
    brandIds: Int32Array.from(brandIds),
    facets: facets.values,
    facetIds: Int32Array.from(facetIds),
    baseScores: Float64Array.from(baseScores),
    counts: Float64Array.from(gears, ({count}) => count || 0),
    // 없는 값은 NaN 이다.
    weights: Float64Array.from(gears, ({weight}) => weight ?? NaN),
    createDates: Float64Array.from(gears, ({createDate}) => createDate ?? NaN),
  };
};

/** 색인의 한 조각. readGear 는 조각 안 번호로 장비를 준다(id·count 는 있어도 없어도 된다). */
export const createGearSegment = (packed, readGear) =>
  ({...packed, text: buildTextSegment(packed.text), readGear});

export const createSegmentFromGears = (gears) => {
  const sorted = sortById(gears);

  return createGearSegment(packGears(sorted), (document) => sorted[document]);
};

// 정렬된 ids 에서 id 가 있거나 들어갈 자리.
const findPosition = (ids, id) => {
  let start = 0;
  let end = ids.length;

  while (start < end) {
    const middle = (start + end) >> 1;

    if (compareText(ids[middle], id) < 0) {
      start = middle + 1;
    } else {
      end = middle;
    }
  }

  return start;
};

export const hasGear = ({ids}, id) => ids[findPosition(ids, id)] === id;

// 두 조각의 장비를 함께 id 순으로 센 차례.
const getRanks = (base, added) => {
  const ranks = new Int32Array(base.ids.length + added.ids.length);
  const positions = added.ids.map((id) => findPosition(base.ids, id));
  let before = 0;

  base.ids.forEach((_, document) => {
    while (before < positions.length && positions[before] <= document) {
      before += 1;
    }

    ranks[document] = document + before;
  });
  positions.forEach((position, order) => {
    ranks[base.ids.length + order] = position + order;
  });

  return ranks;
};

const joinArrays = (first, second) => {
  const joined = new first.constructor(first.length + second.length);

  joined.set(first);
  joined.set(second, first.length);

  return joined;
};

/** 큰 조각과 거기에 없는 장비들로 색인을 만든다. 큰 조각은 고치지 않아 다음에도 쓴다. */
export const createIndexFromSegment = (base, addedGears = []) => {
  const added = createSegmentFromGears(addedGears);
  const baseSize = base.ids.length;

  return {
    text: createTextIndex(GEAR_SCORES, [base.text, added.text], getRanks(base, added)),
    readGear: (document) => document < baseSize ?
      {id: base.ids[document], ...base.readGear(document)} :
      added.readGear(document - baseSize),
    brands: [...base.brands, ...added.brands],
    brandIds: joinArrays(base.brandIds, added.brandIds.map((id) => id + base.brands.length)),
    facets: [...base.facets, ...added.facets],
    facetIds: joinArrays(base.facetIds, added.facetIds.map((id) => id + base.facets.length)),
    baseScores: joinArrays(base.baseScores, added.baseScores),
    counts: joinArrays(base.counts, added.counts),
    weights: joinArrays(base.weights, added.weights),
    createDates: joinArrays(base.createDates, added.createDates),
    orders: new Map(),
    brandCache: createLruCache({maxSize: MAX_CACHED_TERMS, ttlMs: Infinity}),
  };
};

export const createGearIndex = (gears) => createIndexFromSegment(createSegmentFromGears(gears));

// 값이 없는 장비는 어느 방향이든 맨 뒤다.
const SORT_VALUES = {
  [SearchSort.POPULAR]: ({counts}) => counts.map((count) => -count),
  [SearchSort.LATEST]: ({createDates}) =>
    createDates.map((date) => Number.isNaN(date) ? Infinity : -date),
  [SearchSort.WEIGHT_ASC]: ({weights}) =>
    weights.map((weight) => Number.isNaN(weight) ? Infinity : weight),
  [SearchSort.WEIGHT_DESC]: ({weights}) =>
    weights.map((weight) => Number.isNaN(weight) ? Infinity : -weight),
};

// 정렬마다 한 번만 만들어 둔 장비 순서. 값이 같으면 id 순이다.
const getSortedDocuments = (index, sort) => {
  if (!index.orders.has(sort)) {
    const values = SORT_VALUES[sort](index);

    // 이미 id 순인 것을 정렬한다. 값이 같으면 그 순서가 남는다.
    index.orders.set(sort, index.text.documentsByRank.slice()
        .sort((a, b) => (values[a] === values[b] ? 0 : values[a] < values[b] ? -1 : 1)));
  }

  return index.orders.get(sort);
};

// 장비 번호를 받아 남길지 정하는 함수. 안쪽은 OR, 바깥은 AND. 빈 묶음은 거르지 않는다.
const createGearFilter = (index, {facetFilters = [], numericFilters = []}) => {
  const groups = facetFilters.filter((group) => group.length > 0).map((group) =>
    new Set(group.map((filter) => {
      const colon = filter.indexOf(":");

      return `${filter.slice(0, colon)}:${toFacetText(filter.slice(colon + 1))}`;
    })));

  if (groups.length === 0 && numericFilters.length === 0) {
    return () => true;
  }

  const allowedFacets = Uint8Array.from(index.facets, (facet) =>
    Number(groups.every((group) => facet.some((value) => group.has(value)))));
  const needsMeasured = numericFilters.includes(NumericFilter.MEASURED);
  const needsUnmeasured = numericFilters.includes(NumericFilter.UNMEASURED);

  return (document) => allowedFacets[index.facetIds[document]] === 1 &&
    (!needsMeasured || index.weights[document] > 0) &&
    (!needsUnmeasured || index.weights[document] === 0);
};

// 브랜드마다 그 말로 시작하면 점수. 같은 말이 요청마다 되풀이된다.
const getBrandScores = (index, text) => {
  const cached = index.brandCache.get(text);

  if (cached) {
    return cached;
  }

  const scores = Uint8Array.from(index.brands, (names) =>
    names.some((name) => name.startsWith(text)) ? BRAND_SCORE : 0);

  index.brandCache.set(text, scores);

  return scores;
};

const createBrandScorer = (index, terms) => {
  const matches = terms.map(({words}) => getBrandScores(index, words.join("")));

  return (document) =>
    matches.reduce((sum, scores) => sum + scores[index.brandIds[document]], 0);
};

// 보유 수는 순위에만 쓰고 내보내지 않는다.
const toGearHit = (gear) => {
  const hit = {objectID: gear.id, ...gear};

  delete hit.id;
  delete hit.count;

  return hit;
};

/**
 * 요청 하나의 결과. 요청은 catalogSearch.js 가 검사한 값이고 `sort` 는 SearchSort 다.
 */
export const searchGears = (index, request) => {
  const {sort = SearchSort.RELEVANCE} = request;
  const isAllowed = createGearFilter(index, request);
  const toHit = (document) => toGearHit(index.readGear(document));

  if (isEmptyQuery(request)) {
    const sorted = getSortedDocuments(
        index, sort === SearchSort.RELEVANCE ? SearchSort.POPULAR : sort).filter(isAllowed);

    return toResult(request, sorted, sorted.length, toHit);
  }

  const {documents, terms, getTextScore, queryAfterRemoval} =
    findMatches(index.text, request, isAllowed);

  if (sort !== SearchSort.RELEVANCE) {
    const found = new Set(documents);
    const sorted = getSortedDocuments(index, sort).filter((document) => found.has(document));

    return toResult(request, sorted, sorted.length, toHit, queryAfterRemoval);
  }

  const getBrandScore = createBrandScorer(index, terms);
  const sorted = sortByScore(index.text, documents, (document) =>
    getTextScore(document) + getBrandScore(document) + index.baseScores[document],
  getResultEnd(request));

  return toResult(request, sorted, documents.length, toHit, queryAfterRemoval);
};

// --- 게시글(SQ-8) ---

// 글은 최신순으로 받는다. 점수가 같으면 그 순서를 지킨다.
export const createPostIndex = (posts) => {
  const text = createTextPacker();

  posts.forEach((post) => {
    const fields = [post.title, post.body, post.authorName]
        .map((value, tier) => ({pieces: splitWords(value), tier}))
        .filter(({pieces}) => pieces.length > 0);

    text.add({
      words: fields,
      compacts: fields.map(({pieces, tier}) => ({pieces: [pieces.join(" ")], tier})),
    });
  });

  return {
    ids: posts.map(({id}) => id),
    text: createTextIndex(
        POST_SCORES, [buildTextSegment(text.pack())], Int32Array.from(posts.keys())),
  };
};

export const searchPosts = (index, request) => {
  const toHit = (document) => ({objectID: index.ids[document]});

  if (isEmptyQuery(request)) {
    return toResult(request, [...index.ids.keys()], index.ids.length, toHit);
  }

  const {documents, getTextScore, queryAfterRemoval} = findMatches(index.text, request);

  const sorted = sortByScore(index.text, documents, getTextScore, getResultEnd(request));

  return toResult(request, sorted, documents.length, toHit, queryAfterRemoval);
};
