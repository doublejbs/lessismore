import admin from "firebase-admin";
import {onDocumentCreated, onDocumentUpdated} from "firebase-functions/v2/firestore";
import {onSchedule} from "firebase-functions/v2/scheduler";
import * as functionsV1 from "firebase-functions/v1";
import {logger} from "firebase-functions";
import {dedupeTokenDocs} from "./weekendBriefing.js";
import {
  buildCommunityPushMessage,
  excludeBlockingRecipients,
  getCommunityPushType,
  isCommunityTokenEnabled,
  pickDeadTokenRefs,
  pickRecipientUids,
  shouldNotifyComment,
} from "./communityPush.js";

const REGION = "asia-northeast3";
const FIRESTORE_BATCH_SIZE = 400;
const STORAGE_BATCH_SIZE = 50;
const ORPHAN_UPLOAD_GRACE_PERIOD_MS = 24 * 60 * 60 * 1000;
const MAX_INSTANCES = 10;

if (admin.apps.length === 0) {
  admin.initializeApp();
}

const db = admin.firestore();
const {FieldValue} = admin.firestore;

// 버킷은 함수 실행 시점에 가져와 로컬 import가 기본 버킷 환경변수 없이도 가능하게 한다.
const getDefaultBucket = () => admin.storage().bucket();

/**
 * 쿼리 결과를 400개 이하의 Firestore 배치로 반복 삭제한다.
 * 삭제가 일부만 완료된 뒤 재시도되어도 남은 문서만 다시 처리한다.
 */
const deleteQueryInBatches = async (query, batchSize = FIRESTORE_BATCH_SIZE) => {
  let deletedCount = 0;

  let hasMore = true;
  while (hasMore) {
    const snapshot = await query.limit(batchSize).get();
    if (snapshot.empty) {
      break;
    }

    const batch = db.batch();
    snapshot.docs.forEach((document) => batch.delete(document.ref));
    await batch.commit();
    deletedCount += snapshot.size;

    if (snapshot.size < batchSize) {
      hasMore = false;
    }
  }

  return deletedCount;
};

/**
 * Storage prefix에 속한 파일을 찾고 없는 파일도 성공으로 취급하며 삭제한다.
 */
const deleteStoragePrefix = async (prefix) => {
  if (!prefix || !prefix.startsWith("community/")) {
    return 0;
  }

  const [files] = await getDefaultBucket().getFiles({prefix});
  let deletedCount = 0;

  for (let index = 0; index < files.length; index += STORAGE_BATCH_SIZE) {
    const fileBatch = files.slice(index, index + STORAGE_BATCH_SIZE);
    await Promise.all(
      fileBatch.map((file) => file.delete({ignoreNotFound: true}))
    );
    deletedCount += fileBatch.length;
  }

  return deletedCount;
};

const decrementCounter = (value) => {
  const current = typeof value === "number" && Number.isFinite(value) ? value : 0;
  return Math.max(0, current - 1);
};

const isPostCleanupTransition = (beforeData, afterData) => {
  const becameDeleted = beforeData.status !== "deleted" &&
    afterData.status === "deleted";
  const becameHidden = beforeData.status === "published" &&
    afterData.status === "hidden";
  return becameDeleted || becameHidden;
};

const cleanCommunityPost = async (postRef, postData) => {
  const cleanupField = postData.status === "deleted"
    ? "deletedCleanedAt"
    : "hiddenCleanedAt";
  if (postData[cleanupField]) {
    return false;
  }

  const authorId = typeof postData.authorId === "string" ? postData.authorId : "";
  const postId = postRef.id;

  if (postData.status === "deleted") {
    await deleteQueryInBatches(
      postRef.collection("comments")
    );
    await deleteQueryInBatches(
      db.collection("community-post-likes").where("postId", "==", postId)
    );
    await deleteQueryInBatches(
      db.collection("community-poll-votes").where("postId", "==", postId)
    );
  }

  if (authorId) {
    await deleteStoragePrefix(`community/${authorId}/${postId}/`);
  }

  await db.runTransaction(async (transaction) => {
    const latestSnapshot = await transaction.get(postRef);
    if (!latestSnapshot.exists) {
      return;
    }

    const latestData = latestSnapshot.data() || {};
    if (latestData[cleanupField]) {
      return;
    }

    if (latestData.status === "deleted") {
      transaction.update(postRef, {
        title: "",
        body: "",
        images: [],
        bagSnapshot: FieldValue.delete(),
        poll: FieldValue.delete(),
        // 첨부 불리언은 맵 존재와 항상 일치해야 한다(DM-28) — 툼스톤도 false로 맞춘다.
        hasBagSnapshot: false,
        hasPoll: false,
        authorName: "",
        commentCount: 0,
        likeCount: 0,
        deletedCleanedAt: FieldValue.serverTimestamp(),
      });
    } else if (latestData.status === "hidden") {
      transaction.update(postRef, {
        images: [],
        hiddenCleanedAt: FieldValue.serverTimestamp(),
      });
    }
  });

  return true;
};

export const onCommunityPostStatusChanged = onDocumentUpdated({
  document: "community-posts/{postId}",
  region: REGION,
  retry: true,
  timeoutSeconds: 540,
  memory: "512MiB",
  maxInstances: MAX_INSTANCES,
}, async (event) => {
  const beforeSnapshot = event.data?.before;
  const afterSnapshot = event.data?.after;
  if (!beforeSnapshot?.exists || !afterSnapshot?.exists) {
    return;
  }

  const beforeData = beforeSnapshot.data() || {};
  const afterData = afterSnapshot.data() || {};
  if (!isPostCleanupTransition(beforeData, afterData)) {
    return;
  }

  const cleaned = await cleanCommunityPost(afterSnapshot.ref, afterData);
  if (cleaned) {
    logger.info("커뮤니티 게시글 후속 정리를 완료했습니다.", {
      status: afterData.status,
    });
  }
});

export const onCommunityCommentHidden = onDocumentUpdated({
  document: "community-posts/{postId}/comments/{commentId}",
  region: REGION,
  retry: true,
  timeoutSeconds: 540,
  memory: "512MiB",
  maxInstances: MAX_INSTANCES,
}, async (event) => {
  const beforeSnapshot = event.data?.before;
  const afterSnapshot = event.data?.after;
  if (!beforeSnapshot?.exists || !afterSnapshot?.exists) {
    return;
  }

  const beforeData = beforeSnapshot.data() || {};
  const afterData = afterSnapshot.data() || {};
  if (beforeData.status !== "published" || afterData.status !== "hidden") {
    return;
  }

  const commentRef = afterSnapshot.ref;
  const postRef = commentRef.parent.parent;
  if (!postRef) {
    return;
  }

  await db.runTransaction(async (transaction) => {
    const commentSnapshot = await transaction.get(commentRef);
    if (!commentSnapshot.exists) {
      return;
    }

    const commentData = commentSnapshot.data() || {};
    if (commentData.status !== "hidden" || commentData.hiddenCountAdjustedAt) {
      return;
    }

    const postSnapshot = await transaction.get(postRef);
    if (postSnapshot.exists) {
      const postData = postSnapshot.data() || {};
      transaction.update(postRef, {
        commentCount: decrementCounter(postData.commentCount),
      });
    }
    transaction.update(commentRef, {
      hiddenCountAdjustedAt: FieldValue.serverTimestamp(),
    });
  });
});

const updatePostsForWithdrawnUser = async (uid) => {
  const query = db.collection("community-posts")
    .where("authorId", "==", uid);
  const snapshot = await query.get();
  const documentsToUpdate = snapshot.docs.filter((document) => {
    const postData = document.data() || {};
    return postData.status !== "deleted";
  });
  let updatedCount = 0;

  for (let index = 0; index < documentsToUpdate.length;
    index += FIRESTORE_BATCH_SIZE) {
    const documentBatch = documentsToUpdate.slice(
      index, index + FIRESTORE_BATCH_SIZE
    );
    const batch = db.batch();
    documentBatch.forEach((document) => {
      batch.update(document.ref, {
        status: "deleted",
        updatedAt: FieldValue.serverTimestamp(),
      });
    });
    await batch.commit();
    updatedCount += documentBatch.length;
  }

  return updatedCount;
};

const processWithdrawnComment = async (commentSnapshot, uid) => {
  const commentRef = commentSnapshot.ref;
  const postRef = commentRef.parent.parent;
  if (!postRef) {
    return;
  }

  await db.runTransaction(async (transaction) => {
    const commentDocument = await transaction.get(commentRef);
    if (!commentDocument.exists) {
      return;
    }

    const commentData = commentDocument.data() || {};
    if (commentData.authorId !== uid || commentData.withdrawalProcessedAt) {
      return;
    }

    const postDocument = await transaction.get(postRef);
    const childReplies = await transaction.get(
      postRef.collection("comments")
        .where("parentId", "==", commentRef.id)
        .limit(1)
    );
    let parentDocument = null;
    let siblingReplies = null;
    if (commentData.parentId) {
      const parentRef = postRef.collection("comments").doc(commentData.parentId);
      parentDocument = await transaction.get(parentRef);
      siblingReplies = await transaction.get(
        postRef.collection("comments")
          .where("parentId", "==", commentData.parentId)
          .limit(2)
      );
    }

    const hasReplies = !childReplies.empty;
    const postData = postDocument.exists ? postDocument.data() || {} : {};
    const shouldDecrement = postDocument.exists &&
      postData.status === "published" && commentData.status === "published";

    if (hasReplies) {
      transaction.update(commentRef, {
        status: "deleted",
        deletedReason: "withdrawal",
        body: "",
        authorName: "",
        mentionedUserId: FieldValue.delete(),
        mentionedUserName: FieldValue.delete(),
        withdrawalProcessedAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      });
    } else {
      transaction.delete(commentRef);
    }

    if (shouldDecrement) {
      transaction.update(postRef, {
        commentCount: decrementCounter(postData.commentCount),
      });
    }

    // 탈퇴한 답글이 마지막 답글이면, 이미 탈퇴 자리표시인 최상위 댓글도 정리한다.
    if (commentData.parentId && !hasReplies && parentDocument?.exists &&
      siblingReplies?.size <= 1) {
      const parentData = parentDocument.data() || {};
      if (parentData.status === "deleted" &&
        parentData.deletedReason === "withdrawal") {
        transaction.delete(parentDocument.ref);
      }
    }
  });
};

const processWithdrawnComments = async (uid) => {
  const query = db.collectionGroup("comments").where("authorId", "==", uid);
  let processedCount = 0;
  let lastDocument = null;

  let hasMore = true;
  while (hasMore) {
    let pageQuery = query.limit(FIRESTORE_BATCH_SIZE);
    if (lastDocument) {
      pageQuery = pageQuery.startAfter(lastDocument);
    }
    const snapshot = await pageQuery.get();
    if (snapshot.empty) {
      break;
    }

    for (const commentSnapshot of snapshot.docs) {
      await processWithdrawnComment(commentSnapshot, uid);
    }
    processedCount += snapshot.size;
    lastDocument = snapshot.docs[snapshot.docs.length - 1];

    if (snapshot.size < FIRESTORE_BATCH_SIZE) {
      hasMore = false;
    }
  }

  return processedCount;
};

const processWithdrawnLike = async (likeSnapshot, uid) => {
  const likeRef = likeSnapshot.ref;
  const likeData = likeSnapshot.data() || {};
  const postId = typeof likeData.postId === "string" ? likeData.postId : "";
  if (!postId || likeData.userId !== uid) {
    return;
  }

  const postRef = db.collection("community-posts").doc(postId);
  await db.runTransaction(async (transaction) => {
    const likeDocument = await transaction.get(likeRef);
    const postDocument = await transaction.get(postRef);
    if (!likeDocument.exists) {
      return;
    }

    transaction.delete(likeRef);
    if (postDocument.exists) {
      const postData = postDocument.data() || {};
      if (postData.status === "published" || postData.status === "hidden") {
        transaction.update(postRef, {
          likeCount: decrementCounter(postData.likeCount),
        });
      }
    }
  });
};

const processWithdrawnLikes = async (uid) => {
  const query = db.collection("community-post-likes").where("userId", "==", uid);
  let processedCount = 0;

  let hasMore = true;
  while (hasMore) {
    const snapshot = await query.limit(FIRESTORE_BATCH_SIZE).get();
    if (snapshot.empty) {
      break;
    }

    for (const likeSnapshot of snapshot.docs) {
      await processWithdrawnLike(likeSnapshot, uid);
    }
    processedCount += snapshot.size;

    if (snapshot.size < FIRESTORE_BATCH_SIZE) {
      hasMore = false;
    }
  }

  return processedCount;
};

// 투표 문서의 선택지 ID 집합을 반환한다(탈퇴 정리 카운터 근거).
// - optionIds 배열(신형식) 우선: string 원소만, Set 으로 중복 제거
// - 아니면 레거시 optionId(단일값)를 원소 하나로
// - 둘 다 없으면 빈 Set (카운터를 건드리지 않는다)
const getVotedOptionIds = (voteData) => {
  if (Array.isArray(voteData.optionIds)) {
    const ids = voteData.optionIds
        .filter((id) => typeof id === "string");
    return new Set(ids);
  }
  if (typeof voteData.optionId === "string") {
    return new Set([voteData.optionId]);
  }
  return new Set();
};

const processWithdrawnVote = async (voteSnapshot, uid) => {
  const voteRef = voteSnapshot.ref;
  const voteData = voteSnapshot.data() || {};
  const postId = typeof voteData.postId === "string" ? voteData.postId : "";
  if (!postId || voteData.userId !== uid) {
    return;
  }

  const postRef = db.collection("community-posts").doc(postId);
  await db.runTransaction(async (transaction) => {
    const voteDocument = await transaction.get(voteRef);
    const postDocument = await transaction.get(postRef);
    if (!voteDocument.exists) {
      return;
    }

    transaction.delete(voteRef);
    if (!postDocument.exists) {
      return;
    }

    const postData = postDocument.data() || {};
    if (postData.status !== "published" && postData.status !== "hidden") {
      return;
    }
    const poll = postData.poll;
    if (!poll || !Array.isArray(poll.options)) {
      return;
    }

    // 카운터 근거는 트랜잭션 안에서 읽은 문서로 —
    // 쿼리 시점 스냅샷은 경합 시 낡을 수 있다.
    const votedIds = getVotedOptionIds(voteDocument.data() || {});
    if (votedIds.size === 0) {
      return;
    }

    const options = poll.options.map((option) => {
      if (!votedIds.has(option.id)) {
        return option;
      }
      return {
        ...option,
        voteCount: decrementCounter(option.voteCount),
      };
    });
    transaction.update(postRef, {
      poll: {
        ...poll,
        options,
        totalVoteCount: decrementCounter(poll.totalVoteCount),
      },
    });
  });
};

const processWithdrawnVotes = async (uid) => {
  const query = db.collection("community-poll-votes").where("userId", "==", uid);
  let processedCount = 0;

  let hasMore = true;
  while (hasMore) {
    const snapshot = await query.limit(FIRESTORE_BATCH_SIZE).get();
    if (snapshot.empty) {
      break;
    }

    for (const voteSnapshot of snapshot.docs) {
      await processWithdrawnVote(voteSnapshot, uid);
    }
    processedCount += snapshot.size;

    if (snapshot.size < FIRESTORE_BATCH_SIZE) {
      hasMore = false;
    }
  }

  return processedCount;
};

const clearMentionedUserReferences = async (uid) => {
  const query = db.collectionGroup("comments")
    .where("mentionedUserId", "==", uid);
  let clearedCount = 0;
  let hasMore = true;

  while (hasMore) {
    const snapshot = await query.limit(FIRESTORE_BATCH_SIZE).get();
    if (snapshot.empty) {
      hasMore = false;
      break;
    }

    const batch = db.batch();
    snapshot.docs.forEach((commentSnapshot) => {
      batch.update(commentSnapshot.ref, {
        mentionedUserName: "",
        mentionedUserId: FieldValue.delete(),
      });
    });
    await batch.commit();
    clearedCount += snapshot.size;
  }

  return clearedCount;
};

export const onCommunityUserDeleted = functionsV1
  .region(REGION)
  .runWith({
    failurePolicy: {retry: {}},
    timeoutSeconds: 540,
    memory: "512MB",
    maxInstances: MAX_INSTANCES,
  })
  .auth.user().onDelete(async (user) => {
    const uid = user.uid;
    const postCount = await updatePostsForWithdrawnUser(uid);
    const commentCount = await processWithdrawnComments(uid);
    const likeCount = await processWithdrawnLikes(uid);
    const voteCount = await processWithdrawnVotes(uid);
    const mentionCount = await clearMentionedUserReferences(uid);
    const storageCount = await deleteStoragePrefix(`community/${uid}/`);

    logger.info("커뮤니티 회원 탈퇴 정리를 완료했습니다.", {
      postCount,
      commentCount,
      likeCount,
      voteCount,
      mentionCount,
      storageCount,
      reportsRetained: true,
    });
  });

const isRecentUpload = (timeCreated) => {
  if (!timeCreated) {
    return false;
  }

  const createdAt = new Date(timeCreated).getTime();
  return Number.isFinite(createdAt) &&
    Date.now() - createdAt < ORPHAN_UPLOAD_GRACE_PERIOD_MS;
};

const inspectCommunityFile = async (file) => {
  const [metadata] = await file.getMetadata();
  if (isRecentUpload(metadata.timeCreated)) {
    return {recent: true};
  }

  const pathParts = file.name.split("/");
  if (pathParts.length < 4 || pathParts[0] !== "community" ||
    !pathParts[1] || !pathParts[2]) {
    return {recent: false};
  }

  return {recent: false, postId: pathParts[2]};
};

export const cleanupOrphanCommunityImages = onSchedule({
  schedule: "every 24 hours",
  region: REGION,
  timeoutSeconds: 540,
  memory: "512MiB",
  maxInstances: 1,
  retryCount: 3,
}, async () => {
  const [files] = await getDefaultBucket().getFiles({prefix: "community/"});
  let deletedCount = 0;
  let recentCount = 0;
  const filesByPostId = new Map();

  for (const file of files) {
    const result = await inspectCommunityFile(file);
    if (result.recent) {
      recentCount += 1;
      continue;
    }
    if (!result.postId) {
      continue;
    }

    const postFiles = filesByPostId.get(result.postId) || [];
    postFiles.push(file);
    filesByPostId.set(result.postId, postFiles);
  }

  const postSnapshots = new Map();
  for (const postId of filesByPostId.keys()) {
    const postSnapshot = await db.collection("community-posts")
      .doc(postId).get();
    postSnapshots.set(postId, postSnapshot);
  }

  for (const [postId, postFiles] of filesByPostId) {
    const postSnapshot = postSnapshots.get(postId);
    let postData = null;
    if (postSnapshot?.exists) {
      postData = postSnapshot.data() || {};
    }

    for (const file of postFiles) {
      let shouldDelete = !postData;
      if (postData) {
        const images = Array.isArray(postData.images) ? postData.images : [];
        const isReferenced = images.some(
          (image) => image?.storagePath === file.name
        );
        shouldDelete = postData.status === "deleted" ||
          postData.status === "hidden" || !isReferenced;
      }

      if (shouldDelete) {
        await file.delete({ignoreNotFound: true});
        deletedCount += 1;
      }
    }
  }

  logger.info("커뮤니티 고아 사진 정리를 완료했습니다.", {
    scannedCount: files.length,
    deletedCount,
    recentCount,
    postReadCount: filesByPostId.size,
  });
});

export const pruneCommunityCommentPlaceholders = onSchedule({
  schedule: "every 24 hours",
  region: REGION,
  timeoutSeconds: 540,
  memory: "512MiB",
  maxInstances: 1,
  retryCount: 3,
}, async () => {
  const query = db.collectionGroup("comments")
    .where("status", "==", "deleted");
  let lastDocument = null;
  let deletedCount = 0;
  let retainedCount = 0;
  let hasMore = true;

  while (hasMore) {
    let pageQuery = query.limit(FIRESTORE_BATCH_SIZE);
    if (lastDocument) {
      pageQuery = pageQuery.startAfter(lastDocument);
    }
    const snapshot = await pageQuery.get();
    if (snapshot.empty) {
      hasMore = false;
      break;
    }

    const batch = db.batch();
    let pageDeletedCount = 0;
    for (const commentSnapshot of snapshot.docs) {
      const commentData = commentSnapshot.data() || {};
      const parentId = commentData.parentId;
      if (typeof parentId === "string" && parentId.length > 0) {
        batch.delete(commentSnapshot.ref);
        pageDeletedCount += 1;
        continue;
      }

      const replies = await commentSnapshot.ref.parent
        .where("parentId", "==", commentSnapshot.id)
        .limit(1)
        .get();
      if (replies.empty) {
        batch.delete(commentSnapshot.ref);
        pageDeletedCount += 1;
      } else {
        retainedCount += 1;
      }
    }

    if (pageDeletedCount > 0) {
      await batch.commit();
      deletedCount += pageDeletedCount;
    }
    lastDocument = snapshot.docs[snapshot.docs.length - 1];
  }

  logger.info("커뮤니티 댓글 소프트 삭제 자리표시를 정리했습니다.", {
    deletedCount,
    retainedCount,
  });
});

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

/**
 * 답글이면 부모 댓글 작성자 uid. 부모가 없거나 published가 아니면(삭제·숨김) null.
 */
const loadParentAuthorId = async (postRef, parentId) => {
  const parentSnapshot = await postRef.collection("comments").doc(parentId).get();

  if (!parentSnapshot.exists) {
    return null;
  }

  const parentData = parentSnapshot.data() || {};

  return parentData.status === "published" ? parentData.authorId ?? null : null;
};

/**
 * 받는 uid별로 users/{uid}/blocked-users/{commenterUid} 존재 여부를 읽는다(CM-17).
 */
const loadBlockedByUid = async (recipients, commenterUid) => {
  const entries = await Promise.all(recipients.map(async (uid) => {
    const snapshot = await db.collection("users").doc(uid)
      .collection("blocked-users").doc(commenterUid).get();

    return [uid, snapshot.exists];
  }));

  return new Map(entries);
};

/**
 * 받는 사람들의 communityEnabled != false 토큰을 모은다. 같은 token 값은 하나만 남긴다.
 */
const loadCommunityTokens = async (recipients) => {
  const snapshots = await Promise.all(recipients.map((uid) => {
    return db.collection("users").doc(uid).collection("push-tokens").get();
  }));
  const docs = [];

  snapshots.forEach((snapshot, index) => {
    snapshot.docs.forEach((document) => {
      const data = document.data() || {};

      if (typeof data.token !== "string" || !data.token || !isCommunityTokenEnabled(data)) {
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

// 이벤트 id로 발송을 한 번만 하게 하는 함수 전용 컬렉션(클라이언트 읽기·쓰기 없음).
const COMMUNITY_PUSH_EVENT_COLLECTION = "community-push-events";
const ALREADY_EXISTS_CODE = 6;

/**
 * v2 Firestore 이벤트는 최소 1회 전달이라 같은 이벤트가 다시 올 수 있다.
 * community-push-events/{eventId}를 create로 선점하고, 이미 있으면 false.
 */
const claimCommunityPushEvent = async ({eventId, postId, commentId}) => {
  try {
    await db.collection(COMMUNITY_PUSH_EVENT_COLLECTION).doc(eventId).create({
      postId,
      commentId,
      createdAt: FieldValue.serverTimestamp(),
    });

    return true;
  } catch (error) {
    if (error.code === ALREADY_EXISTS_CODE) {
      return false;
    }

    throw error;
  }
};

/**
 * NT-14 커뮤니티 댓글·답글 알림. 새 댓글이 published이고 게시글도 published일 때만 보낸다.
 * 재시도하면 같은 알림이 두 번 갈 수 있어 retry는 끄고, 실패는 로그만 남긴다.
 */
export const onCommunityCommentCreated = onDocumentCreated({
  document: "community-posts/{postId}/comments/{commentId}",
  region: REGION,
  maxInstances: MAX_INSTANCES,
}, async (event) => {
  const {postId, commentId} = event.params;
  const commentSnapshot = event.data;
  const comment = commentSnapshot?.exists ? commentSnapshot.data() || {} : null;
  const type = comment ? getCommunityPushType(comment) : null;

  try {
    if (!comment) {
      return;
    }

    const postRef = commentSnapshot.ref.parent.parent;

    if (!postRef) {
      return;
    }

    const postSnapshot = await postRef.get();
    const post = postSnapshot.exists ? postSnapshot.data() || {} : null;

    if (!shouldNotifyComment({comment, post})) {
      return;
    }

    const claimed = await claimCommunityPushEvent({eventId: event.id, postId, commentId});

    if (!claimed) {
      logger.info("이미 처리한 커뮤니티 댓글 알림 이벤트입니다.", {
        postId,
        commentId,
        type,
        eventId: event.id,
      });

      return;
    }

    const parentAuthorId = comment.parentId ?
      await loadParentAuthorId(postRef, comment.parentId) :
      null;
    const candidates = pickRecipientUids({comment, postAuthorId: post.authorId, parentAuthorId});
    const blockedByUid = candidates.length > 0 ?
      await loadBlockedByUid(candidates, comment.authorId) :
      new Map();
    const recipients = excludeBlockingRecipients({recipients: candidates, blockedByUid});

    if (recipients.length === 0) {
      logger.info("커뮤니티 댓글 알림 받는 사람이 없습니다.", {
        postId,
        commentId,
        type,
        candidates: candidates.length,
      });

      return;
    }

    const {kept: tokens, duplicates} = await loadCommunityTokens(recipients);

    if (tokens.length === 0) {
      logger.info("커뮤니티 댓글 알림을 받을 토큰이 없습니다.", {
        postId,
        commentId,
        type,
        recipients: recipients.length,
      });

      return;
    }

    const messages = tokens.map(({token, locale}) => buildCommunityPushMessage({
      token,
      locale,
      type,
      postId,
      authorName: comment.authorName,
      body: comment.body,
    }));
    const response = await admin.messaging().sendEach(messages);
    const deadRefs = pickDeadTokenRefs({tokens, responses: response.responses});
    let cleaned = 0;

    await Promise.all(deadRefs.map(async (ref) => {
      try {
        await ref.delete();
        cleaned += 1;
      } catch (error) {
        logger.warn("만료 토큰 문서 삭제에 실패했습니다.", {path: ref.path, error: error.message});
      }
    }));

    logger.info("커뮤니티 댓글 알림을 보냈습니다.", {
      postId,
      commentId,
      type,
      recipients: recipients.length,
      tokens: tokens.length,
      duplicateTokensSkipped: duplicates,
      sent: response.successCount,
      failed: response.failureCount,
      cleaned,
    });
  } catch (error) {
    logger.error("커뮤니티 댓글 알림 실패", {postId, commentId, type, error: error.message});
  }
});
