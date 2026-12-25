import {test} from "node:test";
import assert from "node:assert/strict";

import {
  BODY_PREVIEW_LENGTH,
  TRIP_COMMENT_PUSH_TYPE,
  buildTripCommentPushMessage,
  computeNextCommentCount,
  getCountClaimId,
  getPushClaimId,
  isThreadParticipant,
  composeTripCommentPush,
  excludeBlockingRecipients,
  getCommentCountDelta,
  isNewPublishedComment,
  isTripCommentTokenEnabled,
  pickDeadTokenRefs,
  pickLocale,
  pickTripCommentRecipients,
  resolveReplyTarget,
  shouldNotifyTripComment,
  truncateBody,
} from "./tripExchangeComments.js";

const published = (overrides = {}) => ({
  status: "published",
  authorId: "commenter",
  authorName: "질문러",
  body: "텐트 어떠셨어요?",
  parentId: null,
  ...overrides,
});

// --- commentCount 델타 ---

test("getCommentCountDelta: 생성 +1, published→deleted −1", () => {
  assert.equal(getCommentCountDelta(null, published()), 1);
  assert.equal(getCommentCountDelta(published(), {...published(), status: "deleted"}),
      -1);
});

test("getCommentCountDelta: 영향 없는 쓰기는 0, 지워진 published 는 −1", () => {
  assert.equal(getCommentCountDelta(published(), published({body: "x"})), 0);
  assert.equal(getCommentCountDelta(null, published({status: "deleted"})), 0);
  assert.equal(getCommentCountDelta({...published(), status: "deleted"}, null), 0);
  assert.equal(getCommentCountDelta(
      {...published(), status: "deleted"},
      {...published(), status: "deleted", body: ""},
  ), 0);
  // 하드 삭제(소유자 탈퇴·작성자 탈퇴 CM-12)도 published 였다면 줄인다.
  assert.equal(getCommentCountDelta(published(), null), -1);
  assert.equal(getCommentCountDelta(null, null), 0);
});

test("computeNextCommentCount: 0 아래로 내려가지 않는다, 비정상 값은 0 으로 본다", () => {
  assert.equal(computeNextCommentCount(3, 1), 4);
  assert.equal(computeNextCommentCount(3, -1), 2);
  assert.equal(computeNextCommentCount(0, -1), 0);
  assert.equal(computeNextCommentCount(undefined, 1), 1);
  assert.equal(computeNextCommentCount(undefined, -1), 0);
  assert.equal(computeNextCommentCount("5", 1), 1);
  assert.equal(computeNextCommentCount(-2, 1), 1);
  assert.equal(computeNextCommentCount(2.7, 1), 3);
});

test("선점 키: 카운트·푸시가 겹치지 않는다", () => {
  assert.equal(getCountClaimId("e1"), "count-e1");
  assert.equal(getPushClaimId("e1"), "push-e1");
  assert.notEqual(getCountClaimId("e1"), getPushClaimId("e1"));
});

test("isNewPublishedComment: 새로 만들어진 published 만", () => {
  assert.equal(isNewPublishedComment(null, published()), true);
  assert.equal(isNewPublishedComment(null, published({status: "deleted"})), false);
  assert.equal(isNewPublishedComment(published(), published({body: "x"})), false);
  assert.equal(isNewPublishedComment(published(), null), false);
});

// --- 받는 사람 ---

test("pickTripCommentRecipients: 질문(최상위)은 여행 주인에게", () => {
  assert.deepEqual(pickTripCommentRecipients({
    comment: published(),
    ownerId: "owner",
    parentAuthorId: null,
  }), ["owner"]);
});

test("pickTripCommentRecipients: 주인이 스스로 남긴 질문은 아무에게도 안 간다", () => {
  assert.deepEqual(pickTripCommentRecipients({
    comment: published({authorId: "owner"}),
    ownerId: "owner",
  }), []);
});

test("pickTripCommentRecipients: 답글은 스레드 참여자인 멘션 대상 우선, 아니면 부모 댓글 작성자 + 주인", () => {
  assert.deepEqual(pickTripCommentRecipients({
    comment: published({parentId: "p1", mentionedUserId: "sibling"}),
    ownerId: "owner",
    parentAuthorId: "parentAuthor",
    threadAuthorIds: ["sibling"],
  }), ["sibling", "owner"]);
  // 스레드에 없는 사람을 멘션하면 무시하고 부모 댓글 작성자에게.
  assert.deepEqual(pickTripCommentRecipients({
    comment: published({parentId: "p1", mentionedUserId: "stranger"}),
    ownerId: "owner",
    parentAuthorId: "parentAuthor",
    threadAuthorIds: ["sibling"],
  }), ["parentAuthor", "owner"]);
  assert.deepEqual(pickTripCommentRecipients({
    comment: published({parentId: "p1"}),
    ownerId: "owner",
    parentAuthorId: "parentAuthor",
  }), ["parentAuthor", "owner"]);
});

test("isThreadParticipant: 부모 댓글 작성자·같은 스레드 답글 작성자·여행 주인만", () => {
  const thread = {parentAuthorId: "p", threadAuthorIds: ["s1", " s2 "], ownerId: "o"};

  assert.equal(isThreadParticipant({uid: "p", ...thread}), true);
  assert.equal(isThreadParticipant({uid: "s2", ...thread}), true);
  assert.equal(isThreadParticipant({uid: "o", ...thread}), true);
  assert.equal(isThreadParticipant({uid: "x", ...thread}), false);
  assert.equal(isThreadParticipant({uid: "", ...thread}), false);
  assert.equal(isThreadParticipant({uid: "x", parentAuthorId: null}), false);
});

test("resolveReplyTarget: 유효한 멘션이면 그 사람, 아니면 부모 댓글 작성자", () => {
  const thread = {parentAuthorId: "p", threadAuthorIds: ["s1"], ownerId: "o"};

  assert.equal(resolveReplyTarget({mentionedUserId: "s1", ...thread}), "s1");
  assert.equal(resolveReplyTarget({mentionedUserId: "o", ...thread}), "o");
  assert.equal(resolveReplyTarget({mentionedUserId: "x", ...thread}), "p");
  assert.equal(resolveReplyTarget({mentionedUserId: undefined, ...thread}), "p");
  assert.equal(resolveReplyTarget({mentionedUserId: "x", parentAuthorId: null,
    threadAuthorIds: [], ownerId: "o"}), "");
});

test("excludeBlockingRecipients: 작성자를 차단한 사람은 뺀다", () => {
  assert.deepEqual(excludeBlockingRecipients({
    recipients: ["a", "b", "c"],
    blockedByUid: new Map([["a", false], ["b", true]]),
  }), ["a", "c"]);
});

// --- 발송 조건 ---

test("shouldNotifyTripComment: published 댓글 + 숨기지 않은 공유 사본 + 작성자 uid", () => {
  const trip = {ownerId: "owner", name: "겨울 설악"};

  assert.equal(shouldNotifyTripComment({comment: published(), trip}), true);
  assert.equal(shouldNotifyTripComment({comment: published(), trip: null}), false);
  assert.equal(shouldNotifyTripComment({
    comment: published(),
    trip: {...trip, hidden: true},
  }), false);
  assert.equal(shouldNotifyTripComment({
    comment: published({status: "deleted"}),
    trip,
  }), false);
  assert.equal(shouldNotifyTripComment({
    comment: published({authorId: ""}),
    trip,
  }), false);
});

test("isTripCommentTokenEnabled: tripCommentEnabled 가 없으면 communityEnabled 가 false 인 토큰만 끈 것", () => {
  assert.equal(isTripCommentTokenEnabled({communityEnabled: false}), false);
  assert.equal(isTripCommentTokenEnabled({communityEnabled: true}), true);
  assert.equal(isTripCommentTokenEnabled({}), true);
  assert.equal(isTripCommentTokenEnabled({tripCommentEnabled: null, communityEnabled: false}), false);
  assert.equal(isTripCommentTokenEnabled({tripCommentEnabled: "false"}), true);
});

test("isTripCommentTokenEnabled: tripCommentEnabled 가 boolean 이면 communityEnabled 보다 먼저", () => {
  // 해외판 토큰: 커뮤니티는 false, 여행 댓글은 받는다.
  assert.equal(isTripCommentTokenEnabled({tripCommentEnabled: true, communityEnabled: false}), true);
  assert.equal(isTripCommentTokenEnabled({tripCommentEnabled: false, communityEnabled: true}), false);
  assert.equal(isTripCommentTokenEnabled({tripCommentEnabled: false}), false);
  assert.equal(isTripCommentTokenEnabled({tripCommentEnabled: true}), true);
});

// --- 문구 ---

test("truncateBody: 앞 80자(코드 포인트), 넘으면 …", () => {
  assert.equal(BODY_PREVIEW_LENGTH, 80);
  assert.equal(truncateBody("  짧은 글  "), "짧은 글");
  assert.equal(truncateBody("가".repeat(80)), "가".repeat(80));
  assert.equal(truncateBody("가".repeat(81)), `${"가".repeat(80)}…`);
  assert.equal(truncateBody("😀".repeat(81)), `${"😀".repeat(80)}…`);
  assert.equal(truncateBody(undefined), "");
});

test("pickLocale: 언어 코드만 보고, 모르면 ko", () => {
  assert.equal(pickLocale("en-US"), "en");
  assert.equal(pickLocale("ja_JP"), "ja");
  assert.equal(pickLocale("fr"), "ko");
  assert.equal(pickLocale(undefined), "ko");
});

test("composeTripCommentPush: 제목은 여행 이름, 질문·답글 문구", () => {
  assert.deepEqual(composeTripCommentPush({
    locale: "ko",
    tripName: " 겨울 설악 ",
    authorName: "질문러",
    body: "텐트 어떠셨어요?",
    isReply: false,
  }), {title: "겨울 설악", body: "질문러님이 질문을 남겼어요: 텐트 어떠셨어요?"});
  assert.deepEqual(composeTripCommentPush({
    locale: "ko",
    tripName: "겨울 설악",
    authorName: "주인",
    body: "좋았어요",
    isReply: true,
  }), {title: "겨울 설악", body: "주인님이 답글을 남겼어요: 좋았어요"});
});

test("composeTripCommentPush: 빈 이름 대체, 다른 언어", () => {
  assert.deepEqual(composeTripCommentPush({
    locale: "ko",
    tripName: "",
    authorName: " ",
    body: "a",
    isReply: false,
  }), {title: "이름 없는 여행", body: "사용자님이 질문을 남겼어요: a"});

  const en = composeTripCommentPush({
    locale: "en-US",
    tripName: "Winter",
    authorName: "Kim",
    body: "b",
    isReply: true,
  });

  assert.equal(en.title, "Winter");
  assert.match(en.body, /^Kim .*: b$/);

  const ja = composeTripCommentPush({
    locale: "ja",
    tripName: "",
    authorName: "",
    body: "c",
    isReply: false,
  });

  assert.equal(typeof ja.title, "string");
  assert.ok(ja.title.length > 0);
  assert.match(ja.body, /c$/);
});

test("buildTripCommentPushMessage: 토큰 locale 별로 ko·en·ja 문구가 나간다", () => {
  const bodyOf = (locale, isReply) => buildTripCommentPushMessage({
    token: `tok-${locale}`,
    locale,
    bagId: "b1",
    commentId: "c1",
    tripName: "雲取山",
    authorName: "Kim",
    body: "hi",
    isReply,
  }).notification.body;

  assert.deepEqual(["ko", "en", "ja"].map((locale) => bodyOf(locale, false)), [
    "Kim님이 질문을 남겼어요: hi",
    "Kim asked a question: hi",
    "Kimさんが質問しました: hi",
  ]);
  assert.deepEqual(["ko", "en", "ja"].map((locale) => bodyOf(locale, true)), [
    "Kim님이 답글을 남겼어요: hi",
    "Kim replied: hi",
    "Kimさんが返信しました: hi",
  ]);
});

test("buildTripCommentPushMessage: data 는 문자열만(type·bagId·commentId·route), 본문은 넣지 않는다", () => {
  const message = buildTripCommentPushMessage({
    token: "tok",
    locale: "ko",
    bagId: "b1",
    commentId: "c1",
    tripName: "겨울 설악",
    authorName: "질문러",
    body: "비밀은 아니지만 본문",
    isReply: false,
  });

  assert.equal(TRIP_COMMENT_PUSH_TYPE, "trip_comment");
  assert.equal(message.token, "tok");
  assert.deepEqual(message.data, {
    type: "trip_comment",
    bagId: "b1",
    commentId: "c1",
    route: "/trip-exchange/b1",
  });
  Object.values(message.data).forEach((value) => assert.equal(typeof value, "string"));
  assert.equal(message.notification.title, "겨울 설악");
  assert.deepEqual(message.apns, {payload: {aps: {sound: "default"}}});
  assert.deepEqual(message.android, {priority: "high", notification: {sound: "default"}});
});

// --- 실패 토큰 정리 ---

test("pickDeadTokenRefs: not-registered 는 지우고, invalid-argument 는 같은 uid 성공이 있을 때만", () => {
  const tokens = [
    {uid: "a", ref: "a1"},
    {uid: "a", ref: "a2"},
    {uid: "b", ref: "b1"},
    {uid: "c", ref: "c1"},
  ];
  const responses = [
    {success: true},
    {success: false, error: {code: "messaging/invalid-argument"}},
    {success: false, error: {code: "messaging/invalid-argument"}},
    {success: false, error: {code: "messaging/registration-token-not-registered"}},
  ];

  assert.deepEqual(pickDeadTokenRefs({tokens, responses}), ["a2", "c1"]);
});
