import {test} from "node:test";
import assert from "node:assert/strict";

import {
  CommunityPushType,
  buildCommunityPushMessage,
  composeCommunityPush,
  excludeBlockingRecipients,
  getCommunityPushType,
  isCommunityTokenEnabled,
  pickDeadTokenRefs,
  pickLocale,
  pickRecipientUids,
  shouldNotifyComment,
  truncateBody,
} from "./communityPush.js";

const NOT_REGISTERED = "messaging/registration-token-not-registered";
const INVALID_ARGUMENT = "messaging/invalid-argument";

test("shouldNotifyComment: 댓글·게시글 모두 published일 때만", () => {
  const published = {status: "published", authorId: "a"};

  assert.equal(shouldNotifyComment({comment: published, post: {status: "published"}}), true);
  assert.equal(shouldNotifyComment({comment: {status: "hidden", authorId: "a"}, post: {status: "published"}}), false);
  assert.equal(shouldNotifyComment({comment: published, post: {status: "hidden"}}), false);
  assert.equal(shouldNotifyComment({comment: published, post: {status: "deleted"}}), false);
  assert.equal(shouldNotifyComment({comment: published, post: null}), false);
  assert.equal(shouldNotifyComment({comment: {status: "published", authorId: ""}, post: {status: "published"}}), false);
});

test("getCommunityPushType: parentId 유무로 댓글/답글", () => {
  assert.equal(getCommunityPushType({}), CommunityPushType.COMMENT);
  assert.equal(getCommunityPushType({parentId: ""}), CommunityPushType.COMMENT);
  assert.equal(getCommunityPushType({parentId: "c1"}), CommunityPushType.REPLY);
});

test("pickRecipientUids: 최상위 댓글은 게시글 작성자", () => {
  assert.deepEqual(
    pickRecipientUids({comment: {authorId: "me"}, postAuthorId: "owner", parentAuthorId: "p"}),
    ["owner"],
  );
});

test("pickRecipientUids: 내 글에 내가 댓글이면 없음", () => {
  assert.deepEqual(pickRecipientUids({comment: {authorId: "owner"}, postAuthorId: "owner"}), []);
});

test("pickRecipientUids: 답글은 부모 작성자 + 멘션, 게시글 작성자는 넣지 않음", () => {
  const comment = {authorId: "me", parentId: "c1", mentionedUserId: "m"};

  assert.deepEqual(
    pickRecipientUids({comment, postAuthorId: "owner", parentAuthorId: "p"}),
    ["p", "m"],
  );
});

test("pickRecipientUids: 본인·빈 uid 제외, 중복 제거", () => {
  assert.deepEqual(
    pickRecipientUids({
      comment: {authorId: "me", parentId: "c1", mentionedUserId: "p"},
      postAuthorId: "owner",
      parentAuthorId: "p",
    }),
    ["p"],
  );
  assert.deepEqual(
    pickRecipientUids({
      comment: {authorId: "me", parentId: "c1", mentionedUserId: "me"},
      parentAuthorId: "",
    }),
    [],
  );
  assert.deepEqual(
    pickRecipientUids({comment: {authorId: "me", parentId: "c1"}, parentAuthorId: null}),
    [],
  );
  assert.deepEqual(pickRecipientUids({comment: {authorId: "me"}, postAuthorId: undefined}), []);
});

test("excludeBlockingRecipients: 작성자를 차단한 받는 사람 제외", () => {
  const blockedByUid = new Map([["a", true], ["b", false]]);

  assert.deepEqual(excludeBlockingRecipients({recipients: ["a", "b", "c"], blockedByUid}), ["b", "c"]);
});

test("isCommunityTokenEnabled: false만 꺼진 것", () => {
  assert.equal(isCommunityTokenEnabled({}), true);
  assert.equal(isCommunityTokenEnabled({communityEnabled: true}), true);
  assert.equal(isCommunityTokenEnabled({communityEnabled: null}), true);
  assert.equal(isCommunityTokenEnabled({communityEnabled: false}), false);
});

test("pickLocale: 지원 언어만, 기본 ko", () => {
  assert.equal(pickLocale(undefined), "ko");
  assert.equal(pickLocale(""), "ko");
  assert.equal(pickLocale("ko"), "ko");
  assert.equal(pickLocale("en"), "en");
  assert.equal(pickLocale("en-US"), "en");
  assert.equal(pickLocale("JA_jp"), "ja");
  assert.equal(pickLocale("fr"), "ko");
  assert.equal(pickLocale(42), "ko");
});

test("truncateBody: 80자 이하는 그대로, 넘으면 80자 + …", () => {
  const exact = "가".repeat(80);

  assert.equal(truncateBody(exact), exact);
  assert.equal(truncateBody(`${exact}나`), `${exact}…`);
  assert.equal(truncateBody("  짧은 댓글  "), "짧은 댓글");
  assert.equal(truncateBody(undefined), "");
});

test("truncateBody: 이모지(서로게이트 쌍)를 반으로 자르지 않는다", () => {
  const body = "😀".repeat(81);

  assert.equal(truncateBody(body), `${"😀".repeat(80)}…`);
});

test("composeCommunityPush: 언어별 문구", () => {
  const cases = [
    ["ko", CommunityPushType.COMMENT, "산객님이 내 글에 댓글을 남겼어요"],
    ["ko", CommunityPushType.REPLY, "산객님이 답글을 남겼어요"],
    ["en", CommunityPushType.COMMENT, "산객 commented on your post"],
    ["en", CommunityPushType.REPLY, "산객 replied to you"],
    ["ja", CommunityPushType.COMMENT, "산객さんがあなたの投稿にコメントしました"],
    ["ja", CommunityPushType.REPLY, "산객さんが返信しました"],
  ];

  cases.forEach(([locale, type, title]) => {
    assert.deepEqual(
      composeCommunityPush({type, locale, authorName: "산객", body: "좋아요"}),
      {title, body: "좋아요"},
    );
  });
});

test("composeCommunityPush: 닉네임이 비면 대체 이름", () => {
  assert.equal(
    composeCommunityPush({type: CommunityPushType.REPLY, locale: "ko", authorName: "", body: "x"}).title,
    "사용자님이 답글을 남겼어요",
  );
});

test("buildCommunityPushMessage: data는 route·type·postId만", () => {
  const message = buildCommunityPushMessage({
    token: "t1",
    locale: "ko",
    type: CommunityPushType.COMMENT,
    postId: "p1",
    authorName: "산객",
    body: "본문",
  });

  assert.deepEqual(message, {
    token: "t1",
    notification: {title: "산객님이 내 글에 댓글을 남겼어요", body: "본문"},
    data: {route: "/community/p1", type: "community_comment", postId: "p1"},
    apns: {payload: {aps: {sound: "default"}}},
    android: {priority: "high", notification: {sound: "default"}},
  });
});

test("pickDeadTokenRefs: not-registered는 지우고 invalid-argument는 같은 uid 성공 시에만", () => {
  const tokens = [
    {uid: "a", ref: "a1"},
    {uid: "a", ref: "a2"},
    {uid: "a", ref: "a3"},
    {uid: "b", ref: "b1"},
    {uid: "c", ref: "c1"},
  ];
  const responses = [
    {success: true},
    {success: false, error: {code: INVALID_ARGUMENT}},
    {success: false, error: {code: NOT_REGISTERED}},
    {success: false, error: {code: INVALID_ARGUMENT}},
    {success: false, error: {code: "messaging/internal-error"}},
  ];

  assert.deepEqual(pickDeadTokenRefs({tokens, responses}), ["a2", "a3"]);
});
