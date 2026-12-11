import {
  INVALID_ARGUMENT_ERROR_CODE,
  NOT_REGISTERED_ERROR_CODE,
} from "./weekendBriefing.js";

// 앱 레포 specs/Notification.md NT-14(커뮤니티 댓글·답글 알림), specs/DataModel.md DM-28·DM-34.
// 이 파일은 Firestore·FCM에 접근하지 않는 순수 함수만 둔다. 트리거는 community.js에 있다.

export const PUBLISHED_STATUS = "published";
export const BODY_PREVIEW_LENGTH = 80;
const ELLIPSIS = "…";

export const CommunityPushType = Object.freeze({
  COMMENT: "community_comment",
  REPLY: "community_reply",
});

export const PushLocale = Object.freeze({
  KO: "ko",
  EN: "en",
  JA: "ja",
});

const DEFAULT_LOCALE = PushLocale.KO;

// authorName 스냅샷이 비어 있을 때만 쓰는 대체 이름.
const FALLBACK_NAMES = Object.freeze({
  [PushLocale.KO]: "사용자",
  [PushLocale.EN]: "Someone",
  [PushLocale.JA]: "ユーザー",
});

const TITLE_TEMPLATES = Object.freeze({
  [PushLocale.KO]: {
    [CommunityPushType.COMMENT]: (name) => `${name}님이 내 글에 댓글을 남겼어요`,
    [CommunityPushType.REPLY]: (name) => `${name}님이 답글을 남겼어요`,
  },
  [PushLocale.EN]: {
    [CommunityPushType.COMMENT]: (name) => `${name} commented on your post`,
    [CommunityPushType.REPLY]: (name) => `${name} replied to you`,
  },
  [PushLocale.JA]: {
    [CommunityPushType.COMMENT]: (name) => `${name}さんがあなたの投稿にコメントしました`,
    [CommunityPushType.REPLY]: (name) => `${name}さんが返信しました`,
  },
});

const toUid = (value) => {
  return typeof value === "string" ? value.trim() : "";
};

const hasParent = (comment) => {
  return toUid(comment?.parentId) !== "";
};

/**
 * 댓글이면 community_comment, 답글(parentId 있음)이면 community_reply.
 */
export const getCommunityPushType = (comment) => {
  return hasParent(comment) ? CommunityPushType.REPLY : CommunityPushType.COMMENT;
};

/**
 * 새 댓글과 게시글이 모두 published일 때만 보낸다. 작성자 uid가 없는 댓글은 차단 판정을 할 수 없어 건너뛴다.
 */
export const shouldNotifyComment = ({comment, post}) => {
  return comment?.status === PUBLISHED_STATUS &&
    post?.status === PUBLISHED_STATUS &&
    toUid(comment?.authorId) !== "";
};

/**
 * 받는 사람 후보를 고른다(차단 여부는 아직 보지 않는다).
 * - 최상위 댓글 → 게시글 작성자
 * - 답글 → 부모 댓글 작성자 + mentionedUserId (게시글 작성자라는 이유만으로는 넣지 않는다)
 * 작성자 본인·빈 uid는 빼고, 중복 uid는 한 번만 남긴다.
 */
export const pickRecipientUids = ({comment, postAuthorId, parentAuthorId}) => {
  const commenterUid = toUid(comment?.authorId);
  const candidates = hasParent(comment) ?
    [parentAuthorId, comment?.mentionedUserId] :
    [postAuthorId];
  const recipients = [];

  candidates.map(toUid).forEach((uid) => {
    if (uid === "" || uid === commenterUid || recipients.includes(uid)) {
      return;
    }

    recipients.push(uid);
  });

  return recipients;
};

/**
 * 작성자를 차단한 받는 사람을 뺀다. blockedByUid: 받는 uid → 차단 문서 존재 여부.
 */
export const excludeBlockingRecipients = ({recipients, blockedByUid}) => {
  return recipients.filter((uid) => blockedByUid.get(uid) !== true);
};

/**
 * communityEnabled가 false인 토큰만 끈 것으로 본다(필드가 없으면 켜진 것 — 이전 앱 버전 토큰).
 */
export const isCommunityTokenEnabled = (tokenData) => {
  return tokenData?.communityEnabled !== false;
};

/**
 * 토큰 문서의 locale에서 문구 언어를 고른다. `en-US` 같은 값은 앞 언어 코드로 보고,
 * 지원하지 않거나 없으면 ko.
 */
export const pickLocale = (locale) => {
  if (typeof locale !== "string") {
    return DEFAULT_LOCALE;
  }

  const language = locale.trim().toLowerCase().split(/[-_]/)[0];

  return Object.values(PushLocale).includes(language) ? language : DEFAULT_LOCALE;
};

/**
 * 본문 앞 80자(코드 포인트 기준), 넘으면 `…`를 붙인다.
 */
export const truncateBody = (body, maxLength = BODY_PREVIEW_LENGTH) => {
  const text = typeof body === "string" ? body.trim() : "";
  const chars = Array.from(text);

  if (chars.length <= maxLength) {
    return text;
  }

  return `${chars.slice(0, maxLength).join("")}${ELLIPSIS}`;
};

/**
 * 알림 제목·내용을 만든다.
 */
export const composeCommunityPush = ({type, locale, authorName, body}) => {
  const language = pickLocale(locale);
  const trimmedName = typeof authorName === "string" ? authorName.trim() : "";
  const name = trimmedName || FALLBACK_NAMES[language];

  return {
    title: TITLE_TEMPLATES[language][type](name),
    body: truncateBody(body),
  };
};

/**
 * 토큰 하나에 보낼 FCM 메시지. data에는 route·type·postId만 싣는다(본문은 알림 표시 필드에만).
 * apns/android 옵션은 주말 브리핑(NT-11)과 같다.
 */
export const buildCommunityPushMessage = ({token, locale, type, postId, authorName, body}) => {
  return {
    token,
    notification: composeCommunityPush({type, locale, authorName, body}),
    data: {route: `/community/${postId}`, type, postId},
    apns: {payload: {aps: {sound: "default"}}},
    android: {priority: "high", notification: {sound: "default"}},
  };
};

/**
 * sendEach 결과에서 지울 토큰 문서를 고른다(NT-11과 같은 규칙).
 * not-registered는 지우고, invalid-argument는 같은 uid의 다른 토큰이 성공했을 때만 지운다
 * (페이로드 탓일 수도 있어서). tokens[i]와 responses[i]가 짝이다.
 */
export const pickDeadTokenRefs = ({tokens, responses}) => {
  const successUids = new Set();

  responses.forEach((result, index) => {
    if (result.success) {
      successUids.add(tokens[index].uid);
    }
  });

  const deadRefs = [];

  responses.forEach((result, index) => {
    if (result.success) {
      return;
    }

    const code = result.error?.code;
    const {uid, ref} = tokens[index];

    if (code === NOT_REGISTERED_ERROR_CODE) {
      deadRefs.push(ref);

      return;
    }

    if (code === INVALID_ARGUMENT_ERROR_CODE && successUids.has(uid)) {
      deadRefs.push(ref);
    }
  });

  return deadRefs;
};
