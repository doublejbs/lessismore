import admin from "firebase-admin";
import {onDocumentWritten} from "firebase-functions/v2/firestore";
import {logger} from "firebase-functions";
import {dedupeTokenDocs} from "./weekendBriefing.js";

// 여행 둘러보기 질문·댓글(앱 레포 specs/TripExchange.md TX-13, DataModel.md DM-39).
// public-trips/{bagId}/comments/{commentId} 는 클라이언트가 직접 만들고 소프트 삭제한다.
// 이 파일은 commentCount 와 알림(NT-14 문법)을 맡는다.
//
// 알림 발송은 커뮤니티 댓글 알림(feature/community-comment-push 브랜치 communityPush.js·community.js
// onCommunityCommentCreated)과 같은 규칙을 쓴다 — 토큰 위치 users/{uid}/push-tokens, 수신
// 토글(여기서는 tripCommentEnabled, 없으면 communityEnabled), 차단(users/{uid}/blocked-users/{작성자}), locale 별 문구, 실패 토큰 정리, 이벤트 id 선점.
// 그 브랜치와 충돌하지 않게 헬퍼는 이 파일에 복제한다(community.js 는 건드리지 않는다).
//
// 댓글 작성자 탈퇴(CM-12)는 커뮤니티 onCommunityUserDeleted 가 collectionGroup("comments")
// where authorId == uid 로 이미 처리한다 — 경로를 가리지 않아 trip 댓글도 같은 규칙으로 지우거나
// 자리표시로 바꾸고, 멘션도 비운다. 여기서는 따로 처리하지 않고 commentCount 만 이 트리거가 맞춘다.
// 전제: 그 함수는 부모 문서의 status == "published" 일 때만 commentCount 를 줄이는데, public-trips
// 문서에는 status 필드가 없어 줄이지 않는다 — 그래서 이 트리거의 감소와 겹치는 이중 감소가 없다.
// public-trips 에 status 필드를 추가하면 이 전제가 깨지니 함께 고쳐야 한다.

const REGION = "asia-northeast3";
const MAX_INSTANCES = 10;

const PUBLISHED_STATUS = "published";
export const BODY_PREVIEW_LENGTH = 80;
const ELLIPSIS = "…";

export const TRIP_COMMENT_PUSH_TYPE = "trip_comment";
const TRIP_ROUTE_PREFIX = "/trip-exchange/";

// weekendBriefing.js 의 NT-11 실패 토큰 코드와 같은 값(그 모듈은 export 하지 않아 복제).
const NOT_REGISTERED_ERROR_CODE = "messaging/registration-token-not-registered";
const INVALID_ARGUMENT_ERROR_CODE = "messaging/invalid-argument";

const PUBLIC_TRIP_COLLECTION = "public-trips";
const USER_COLLECTION = "users";
const PUSH_TOKEN_COLLECTION = "push-tokens";
const BLOCKED_USER_COLLECTION = "blocked-users";
// 이벤트 id 로 카운트 증감·발송을 한 번만 하게 하는 함수 전용 컬렉션(클라이언트 읽기·쓰기 없음).
// 문서 id 는 `count-{eventId}`·`push-{eventId}` 로 갈라 서로 겹치지 않는다.
const TRIP_COMMENT_EVENT_COLLECTION = "trip-exchange-push-events";
// 멘션 검증 때 읽는 같은 스레드 답글 최대 수.
const THREAD_REPLY_READ_LIMIT = 500;

const ALREADY_EXISTS_CODE = 6;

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

// 여행 이름이 비어 있을 때의 제목.
const FALLBACK_TRIP_NAMES = Object.freeze({
  [PushLocale.KO]: "이름 없는 여행",
  [PushLocale.EN]: "Untitled trip",
  [PushLocale.JA]: "名前のない旅行",
});

const BODY_TEMPLATES = Object.freeze({
  [PushLocale.KO]: {
    question: (name, preview) => `${name}님이 질문을 남겼어요: ${preview}`,
    reply: (name, preview) => `${name}님이 답글을 남겼어요: ${preview}`,
  },
  [PushLocale.EN]: {
    question: (name, preview) => `${name} asked a question: ${preview}`,
    reply: (name, preview) => `${name} replied: ${preview}`,
  },
  [PushLocale.JA]: {
    question: (name, preview) => `${name}さんが質問しました: ${preview}`,
    reply: (name, preview) => `${name}さんが返信しました: ${preview}`,
  },
});

if (admin.apps.length === 0) {
  admin.initializeApp();
}

// 순수 함수 테스트가 Firestore 를 만들지 않게 실행 시점에 가져온다.
const getDb = () => admin.firestore();

const readText = (value) => (typeof value === "string" ? value.trim() : "");

const toUid = readText;

const isPublished = (comment) =>
  Boolean(comment) && comment.status === PUBLISHED_STATUS;

const hasParent = (comment) => toUid(comment && comment.parentId) !== "";

// --- 순수 함수 ---

/**
 * 댓글 쓰기 전후로 commentCount 에 더할 값. published 로 세던 것이 늘면 +1, 줄면 −1.
 * 생성(published) +1, published → deleted −1, published 하드 삭제 −1, 그 밖 0.
 */
export const getCommentCountDelta = (before, after) =>
  (isPublished(after) ? 1 : 0) - (isPublished(before) ? 1 : 0);

// 0 아래로 내려가지 않는 새 commentCount. 숫자가 아니거나 음수인 현재 값은 0 으로 본다.
export const computeNextCommentCount = (current, delta) => {
  const base = typeof current === "number" && Number.isFinite(current) && current > 0 ?
    Math.floor(current) :
    0;

  return Math.max(0, base + delta);
};

export const getCountClaimId = (eventId) => `count-${eventId}`;

export const getPushClaimId = (eventId) => `push-${eventId}`;

// 새로 만들어진 published 댓글인지(알림 대상).
export const isNewPublishedComment = (before, after) =>
  !before && isPublished(after);

/**
 * 그 스레드 참여자인지: 부모 댓글 작성자, 같은 parentId 의 published 답글 작성자, 여행 주인.
 * 클라이언트가 쓴 mentionedUserId 를 그대로 믿지 않는다 — 아무 uid 에게나 알림을 보내지 못하게.
 */
export const isThreadParticipant = ({uid, parentAuthorId, threadAuthorIds, ownerId}) => {
  const target = toUid(uid);

  if (target === "") {
    return false;
  }

  return target === toUid(parentAuthorId) ||
    target === toUid(ownerId) ||
    (Array.isArray(threadAuthorIds) ? threadAuthorIds : [])
        .some((authorId) => toUid(authorId) === target);
};

// 답글 대상: 참여자인 멘션 대상, 아니면(없거나 참여자가 아니면) 부모 댓글 작성자. 모르면 "".
export const resolveReplyTarget = ({
  mentionedUserId,
  parentAuthorId,
  threadAuthorIds,
  ownerId,
}) => {
  const mentioned = toUid(mentionedUserId);

  if (mentioned !== "" &&
    isThreadParticipant({uid: mentioned, parentAuthorId, threadAuthorIds, ownerId})) {
    return mentioned;
  }

  return toUid(parentAuthorId);
};

/**
 * 받는 사람 후보(차단은 아직 보지 않는다).
 * - 질문(최상위) → 여행 주인
 * - 답글 → 답글 대상(resolveReplyTarget), 그다음 여행 주인도.
 * 작성자 본인·빈 uid 는 빼고, 중복 uid 는 한 번만 남긴다.
 */
export const pickTripCommentRecipients = ({
  comment,
  ownerId,
  parentAuthorId,
  threadAuthorIds = [],
}) => {
  const commenterUid = toUid(comment && comment.authorId);
  const candidates = hasParent(comment) ?
    [
      resolveReplyTarget({
        mentionedUserId: comment.mentionedUserId,
        parentAuthorId,
        threadAuthorIds,
        ownerId,
      }),
      ownerId,
    ] :
    [ownerId];
  const recipients = [];

  candidates.map(toUid).forEach((uid) => {
    if (uid === "" || uid === commenterUid || recipients.includes(uid)) {
      return;
    }

    recipients.push(uid);
  });

  return recipients;
};

// 작성자를 차단한 받는 사람을 뺀다. blockedByUid: 받는 uid → 차단 문서 존재 여부.
export const excludeBlockingRecipients = ({recipients, blockedByUid}) =>
  recipients.filter((uid) => blockedByUid.get(uid) !== true);

/**
 * 새 댓글이 published 이고 공유 사본이 있으며 운영자 숨김이 아닐 때만 보낸다.
 * 작성자 uid 가 없으면 차단 판정을 할 수 없어 건너뛴다.
 */
export const shouldNotifyTripComment = ({comment, trip}) =>
  isPublished(comment) &&
  Boolean(trip) &&
  trip.hidden !== true &&
  toUid(comment.authorId) !== "";

// tripCommentEnabled 가 boolean 이면 그 값을 따른다(DM-34). 2026-12-23 이전
// 해외판 앱은 communityEnabled 를 항상 false 로 썼지만 여행 댓글은 받으므로 이 값이 먼저다.
// 없으면(이전 앱 버전 토큰) communityEnabled 가 false 인 토큰만 끈 것으로 본다.
export const isTripCommentTokenEnabled = (tokenData) => {
  if (tokenData && typeof tokenData.tripCommentEnabled === "boolean") {
    return tokenData.tripCommentEnabled;
  }

  return !tokenData || tokenData.communityEnabled !== false;
};

// 토큰 문서 locale 에서 문구 언어를 고른다. `en-US` 는 앞 언어 코드로, 모르면 ko.
export const pickLocale = (locale) => {
  if (typeof locale !== "string") {
    return DEFAULT_LOCALE;
  }

  const language = locale.trim().toLowerCase().split(/[-_]/)[0];

  return Object.values(PushLocale).includes(language) ? language : DEFAULT_LOCALE;
};

// 본문 앞 80자(코드 포인트 기준), 넘으면 `…`.
export const truncateBody = (body, maxLength = BODY_PREVIEW_LENGTH) => {
  const text = typeof body === "string" ? body.trim() : "";
  const chars = Array.from(text);

  if (chars.length <= maxLength) {
    return text;
  }

  return `${chars.slice(0, maxLength).join("")}${ELLIPSIS}`;
};

// 제목 = 여행 이름, 내용 = `{닉네임}님이 질문을/답글을 남겼어요: {본문 앞 80자}`.
export const composeTripCommentPush = ({locale, tripName, authorName, body, isReply}) => {
  const language = pickLocale(locale);
  const name = readText(authorName) || FALLBACK_NAMES[language];
  const title = readText(tripName) || FALLBACK_TRIP_NAMES[language];
  const template = BODY_TEMPLATES[language][isReply ? "reply" : "question"];

  return {
    title,
    body: template(name, truncateBody(body)),
  };
};

/**
 * 토큰 하나에 보낼 FCM 메시지. data 는 문자열만 — type·bagId·commentId·route(탭하면 여행 상세).
 * 본문은 알림 표시 필드에만 싣는다. apns/android 옵션은 커뮤니티·주말 브리핑과 같다.
 */
export const buildTripCommentPushMessage = ({
  token,
  locale,
  bagId,
  commentId,
  tripName,
  authorName,
  body,
  isReply,
}) => ({
  token,
  notification: composeTripCommentPush({locale, tripName, authorName, body, isReply}),
  data: {
    type: TRIP_COMMENT_PUSH_TYPE,
    bagId: String(bagId),
    commentId: String(commentId),
    route: `${TRIP_ROUTE_PREFIX}${bagId}`,
  },
  apns: {payload: {aps: {sound: "default"}}},
  android: {priority: "high", notification: {sound: "default"}},
});

/**
 * sendEach 결과에서 지울 토큰 문서를 고른다(NT-11 과 같은 규칙).
 * not-registered 는 지우고, invalid-argument 는 같은 uid 의 다른 토큰이 성공했을 때만 지운다.
 * tokens[i] 와 responses[i] 가 짝이다.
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

    const code = result.error && result.error.code;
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

// --- Firestore ---

const toMillis = (value) => {
  if (value && typeof value.toMillis === "function") {
    return value.toMillis();
  }

  if (typeof value === "string") {
    const time = Date.parse(value);

    return Number.isNaN(time) ? Number.NEGATIVE_INFINITY : time;
  }

  return Number.NEGATIVE_INFINITY;
};

const getEventRef = (claimId) =>
  getDb().collection(TRIP_COMMENT_EVENT_COLLECTION).doc(claimId);

/**
 * 부모 사본의 commentCount 를 delta 만큼 바꾼다. 같은 이벤트가 다시 와도 한 번만 적용되게
 * 선점 문서 create 와 갱신을 한 트랜잭션에서 하고, 0 아래로 내려가지 않게 현재 값을 읽어 계산한다.
 * 사본이 없으면(공유 해제 중) 건너뛴다 — 다시 공유할 때 count() 로 복원한다.
 * 반환: "applied" | "duplicate" | "no-trip".
 */
const applyCommentCountDelta = async ({tripRef, eventId, bagId, commentId, delta}) => {
  const claimRef = getEventRef(getCountClaimId(eventId));

  return getDb().runTransaction(async (transaction) => {
    const [claimSnapshot, tripSnapshot] = await Promise.all([
      transaction.get(claimRef),
      transaction.get(tripRef),
    ]);

    if (claimSnapshot.exists) {
      return "duplicate";
    }

    if (!tripSnapshot.exists) {
      return "no-trip";
    }

    const current = (tripSnapshot.data() || {}).commentCount;

    transaction.create(claimRef, {
      bagId,
      commentId,
      delta,
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
    });
    transaction.update(tripRef, {commentCount: computeNextCommentCount(current, delta)});

    return "applied";
  });
};

// 답글이면 부모 댓글 작성자 uid. 부모가 없거나 published 가 아니면 null.
const loadParentAuthorId = async (tripRef, parentId) => {
  const snapshot = await tripRef.collection("comments").doc(parentId).get();

  if (!snapshot.exists) {
    return null;
  }

  const data = snapshot.data() || {};

  return isPublished(data) ? toUid(data.authorId) || null : null;
};

// 같은 스레드(parentId)의 published 답글 작성자들 — 멘션 검증용.
const loadThreadAuthorIds = async (tripRef, parentId) => {
  const snapshot = await tripRef.collection("comments")
      .where("parentId", "==", parentId)
      .select("authorId", "status")
      .limit(THREAD_REPLY_READ_LIMIT)
      .get();

  return snapshot.docs
      .map((document) => document.data() || {})
      .filter(isPublished)
      .map((data) => toUid(data.authorId))
      .filter((uid) => uid !== "");
};

// 받는 uid 별로 users/{uid}/blocked-users/{작성자} 존재 여부(CM-17).
const loadBlockedByUid = async (recipients, commenterUid) => {
  const db = getDb();
  const entries = await Promise.all(recipients.map(async (uid) => {
    const snapshot = await db.collection(USER_COLLECTION).doc(uid)
        .collection(BLOCKED_USER_COLLECTION).doc(commenterUid).get();

    return [uid, snapshot.exists];
  }));

  return new Map(entries);
};

// 받는 사람들의 여행 댓글 알림이 켜진 토큰(isTripCommentTokenEnabled). 같은 token 값은 하나만 남긴다.
const loadRecipientTokens = async (recipients) => {
  const db = getDb();
  const snapshots = await Promise.all(recipients.map((uid) =>
    db.collection(USER_COLLECTION).doc(uid).collection(PUSH_TOKEN_COLLECTION).get()));
  const docs = [];

  snapshots.forEach((snapshot, index) => {
    snapshot.docs.forEach((document) => {
      const data = document.data() || {};

      if (typeof data.token !== "string" || !data.token ||
        !isTripCommentTokenEnabled(data)) {
        return;
      }

      docs.push({
        uid: recipients[index],
        token: data.token,
        locale: data.locale,
        ref: document.ref,
        updatedAtMs: toMillis(data.updatedAt),
      });
    });
  });

  return dedupeTokenDocs(docs);
};

// v2 Firestore 이벤트는 최소 1회 전달이라 같은 이벤트가 다시 올 수 있다 — 이벤트 id 를 create 로 선점.
const claimPushEvent = async ({eventId, bagId, commentId}) => {
  try {
    await getEventRef(getPushClaimId(eventId)).create({
      bagId,
      commentId,
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
    });

    return true;
  } catch (error) {
    if (error && error.code === ALREADY_EXISTS_CODE) {
      return false;
    }

    throw error;
  }
};

const deleteDeadTokens = async (refs) => {
  let cleaned = 0;

  await Promise.all(refs.map(async (ref) => {
    try {
      await ref.delete();
      cleaned += 1;
    } catch (error) {
      logger.warn("만료 토큰 문서 삭제에 실패했습니다.", {
        path: ref.path,
        error: error && error.message,
      });
    }
  }));

  return cleaned;
};

const sendTripCommentPush = async ({event, tripRef, bagId, commentId, comment}) => {
  const tripSnapshot = await tripRef.get();
  const trip = tripSnapshot.exists ? tripSnapshot.data() || {} : null;
  const isReply = hasParent(comment);

  if (!shouldNotifyTripComment({comment, trip})) {
    return;
  }

  const claimed = await claimPushEvent({eventId: event.id, bagId, commentId});

  if (!claimed) {
    logger.info("이미 처리한 여행 댓글 알림 이벤트입니다.", {
      bagId,
      commentId,
      eventId: event.id,
    });

    return;
  }

  const parentId = toUid(comment.parentId);
  const mentionedUserId = toUid(comment.mentionedUserId);
  const parentAuthorId = isReply ? await loadParentAuthorId(tripRef, parentId) : null;
  // 멘션 대상이 부모 작성자·주인이 아닐 때만 같은 스레드 답글을 읽어 참여자인지 확인한다.
  const needsThread = isReply && mentionedUserId !== "" &&
    mentionedUserId !== toUid(parentAuthorId) && mentionedUserId !== toUid(trip.ownerId);
  const threadAuthorIds = needsThread ? await loadThreadAuthorIds(tripRef, parentId) : [];
  const candidates = pickTripCommentRecipients({
    comment,
    ownerId: trip.ownerId,
    parentAuthorId,
    threadAuthorIds,
  });
  const blockedByUid = candidates.length > 0 ?
    await loadBlockedByUid(candidates, toUid(comment.authorId)) :
    new Map();
  const recipients = excludeBlockingRecipients({recipients: candidates, blockedByUid});

  if (recipients.length === 0) {
    logger.info("여행 댓글 알림 받는 사람이 없습니다.", {
      bagId,
      commentId,
      isReply,
      candidates: candidates.length,
    });

    return;
  }

  const {kept: tokens, duplicates} = await loadRecipientTokens(recipients);

  if (tokens.length === 0) {
    logger.info("여행 댓글 알림을 받을 토큰이 없습니다.", {
      bagId,
      commentId,
      isReply,
      recipients: recipients.length,
    });

    return;
  }

  const messages = tokens.map(({token, locale}) => buildTripCommentPushMessage({
    token,
    locale,
    bagId,
    commentId,
    tripName: trip.name,
    authorName: comment.authorName,
    body: comment.body,
    isReply,
  }));
  const response = await admin.messaging().sendEach(messages);
  const cleaned = await deleteDeadTokens(
      pickDeadTokenRefs({tokens, responses: response.responses}),
  );

  logger.info("여행 댓글 알림을 보냈습니다.", {
    bagId,
    commentId,
    isReply,
    recipients: recipients.length,
    tokens: tokens.length,
    duplicateTokensSkipped: duplicates,
    sent: response.successCount,
    failed: response.failureCount,
    cleaned,
  });
};

/**
 * public-trips/{bagId}/comments/{commentId} 쓰기 → commentCount 증감, 새 댓글이면 알림(TX-13).
 * 재시도하면 알림이 두 번 갈 수 있어 retry 는 끄고, 실패는 로그만 남긴다.
 */
export const onTripExchangeCommentWritten = onDocumentWritten({
  document: "public-trips/{bagId}/comments/{commentId}",
  region: REGION,
  retry: false,
  maxInstances: MAX_INSTANCES,
}, async (event) => {
  const {bagId, commentId} = event.params;
  const before = event.data && event.data.before.exists ?
    event.data.before.data() || {} :
    null;
  const after = event.data && event.data.after.exists ?
    event.data.after.data() || {} :
    null;
  const tripRef = getDb().collection(PUBLIC_TRIP_COLLECTION).doc(bagId);
  const delta = getCommentCountDelta(before, after);

  if (delta !== 0) {
    try {
      const result = await applyCommentCountDelta({
        tripRef,
        eventId: event.id,
        bagId,
        commentId,
        delta,
      });

      if (result !== "applied") {
        logger.info("여행 댓글 수를 바꾸지 않았습니다.", {bagId, commentId, delta, result});
      }
    } catch (error) {
      logger.error("여행 댓글 수 갱신에 실패했습니다.", {
        bagId,
        commentId,
        delta,
        error: error && error.message,
      });
    }
  }

  if (!isNewPublishedComment(before, after)) {
    return;
  }

  try {
    await sendTripCommentPush({event, tripRef, bagId, commentId, comment: after});
  } catch (error) {
    logger.error("여행 댓글 알림 실패", {
      bagId,
      commentId,
      error: error && error.message,
    });
  }
});
