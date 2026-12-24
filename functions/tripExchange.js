import admin from "firebase-admin";
import {
  onDocumentUpdated,
  onDocumentWritten,
} from "firebase-functions/v2/firestore";
import * as functionsV1 from "firebase-functions/v1";
import {logger} from "firebase-functions";
import {
  buildPublicTrip,
  canShareConditions,
  collectGearBagIds,
  computeOwnerStats,
  hasRelevantBagChange,
  hasRelevantGearChange,
  hasNicknameChanged,
  hasStatsChanged,
  isFunctionOwnedOnlyChange,
  isShareable,
  isSnapshotUnchanged,
  listBagGears,
  planSnapshotWrite,
  readNickname,
} from "./tripExchangeSnapshot.js";

// 여행 둘러보기 공개 스냅샷(앱 레포 specs/TripExchange.md TX-1·TX-6·TX-8, DataModel.md DM-39).
// 원본 bag·users/{uid}/gears 는 그대로 두고, 함수가 public-trips/{bagId} 공개 사본을 만든다.

const REGION = "asia-northeast3";
const MAX_INSTANCES = 10;
const FIRESTORE_BATCH_SIZE = 400;
const GET_ALL_CHUNK_SIZE = 100;
const CONSENT_SYNC_TIMEOUT_SECONDS = 300;

const BAG_COLLECTION = "bag";
const USER_COLLECTION = "users";
const GEAR_SUBCOLLECTION = "gears";
const CONSENT_COLLECTION = "trip-exchange-consents";
const PUBLIC_TRIP_COLLECTION = "public-trips";
const CAMP_SPOT_COLLECTION = "camp-spot";
const CAMP_SPOT_ACTIVE_STATUS = "active";
const COMMENT_SUBCOLLECTION = "comments";
const PUBLISHED_COMMENT_STATUS = "published";
const NOT_FOUND_CODE = 5;

if (admin.apps.length === 0) {
  admin.initializeApp();
}

const db = admin.firestore();
const {FieldValue} = admin.firestore;

const readText = (value) => (typeof value === "string" ? value.trim() : "");

const readArray = (value) => (Array.isArray(value) ? value : []);

const isValidId = (id) =>
  typeof id === "string" && id.length > 0 && !id.includes("/");

const splitIntoChunks = (items, size) => {
  const chunks = [];

  for (let index = 0; index < items.length; index += size) {
    chunks.push(items.slice(index, index + size));
  }

  return chunks;
};

const getPublicTripRef = (bagId) =>
  db.collection(PUBLIC_TRIP_COLLECTION).doc(bagId);

const getConsentRef = (uid) => db.collection(CONSENT_COLLECTION).doc(uid);

// refs 를 100개씩 나눠 읽는다. 결과는 [{id, data|null}].
const getAllDocs = async (refs) => {
  const results = [];

  for (const chunk of splitIntoChunks(refs, GET_ALL_CHUNK_SIZE)) {
    const snapshots = await db.getAll(...chunk);

    snapshots.forEach((snapshot) => {
      results.push({
        id: snapshot.id,
        data: snapshot.exists ? snapshot.data() : null,
      });
    });
  }

  return results;
};

// 쓰기·삭제 작업 목록을 400개 이하 배치로 커밋한다.
const commitOperations = async (operations) => {
  for (const chunk of splitIntoChunks(operations, FIRESTORE_BATCH_SIZE)) {
    const batch = db.batch();

    chunk.forEach((operation) => operation(batch));
    await batch.commit();
  }
};

const deleteQueryInBatches = async (query) => {
  let deletedCount = 0;
  let hasMore = true;

  while (hasMore) {
    const snapshot = await query.limit(FIRESTORE_BATCH_SIZE).get();

    if (snapshot.empty) {
      break;
    }

    const batch = db.batch();

    snapshot.docs.forEach((document) => batch.delete(document.ref));
    await batch.commit();
    deletedCount += snapshot.size;

    if (snapshot.size < FIRESTORE_BATCH_SIZE) {
      hasMore = false;
    }
  }

  return deletedCount;
};

const readConsent = async (uid) => {
  const snapshot = await getConsentRef(uid).get();

  return snapshot.exists ? snapshot.data() : null;
};

const isConsentEnabled = (consent) => Boolean(consent) && consent.enabled === true;

// 철회·제외로 내릴 때는 사본만 지운다 — 질문·댓글(TX-13)은 남겨 다시 공유하면 다시 보이게 한다.
const deleteAllOwnerTrips = (uid) =>
  deleteQueryInBatches(
      db.collection(PUBLIC_TRIP_COLLECTION).where("ownerId", "==", uid),
  );

// 사본과 하위 댓글까지 지운다(소유자 탈퇴 TX-13). 문서가 없어도 하위 컬렉션은 지운다.
const deleteTripWithComments = (bagId) =>
  db.recursiveDelete(getPublicTripRef(bagId));

// 배낭이 지워지면 그 여행의 댓글은 돌아갈 곳이 없다 — 하위 댓글만 지운다(사본은 동기화가 지운다).
const deleteTripComments = (bagId) =>
  db.recursiveDelete(getPublicTripRef(bagId).collection(COMMENT_SUBCOLLECTION));

// 탈퇴: 남은 사본(ownerId) + 아직 남은 소유자 배낭 id 의 사본 자리(철회로 사본이 없어도 댓글이 남아 있을 수 있다).
const deleteAllOwnerTripsWithComments = async (uid) => {
  const [tripSnapshot, bagSnapshot] = await Promise.all([
    db.collection(PUBLIC_TRIP_COLLECTION).where("ownerId", "==", uid)
        .select()
        .get(),
    db.collection(BAG_COLLECTION).where("userId", "==", uid)
        .select()
        .get(),
  ]);
  const bagIds = new Set([
    ...tripSnapshot.docs.map((document) => document.id),
    ...bagSnapshot.docs.map((document) => document.id),
  ]);

  let failedCount = 0;

  // 하나가 실패해도 나머지는 계속 지운다.
  for (const bagId of bagIds) {
    try {
      await deleteTripWithComments(bagId);
    } catch (error) {
      failedCount += 1;
      logger.error("여행 둘러보기 탈퇴 사본·댓글 삭제에 실패했습니다.", {
        uid,
        bagId,
        error: error && error.message,
      });
    }
  }

  return {tripCount: tripSnapshot.size, scannedCount: bagIds.size, failedCount};
};

// 사본을 새로 만들 때(기존 문서 없음) 남아 있던 published 댓글 수를 센다(commentCount 복원).
const countPublishedComments = async (bagId) => {
  const snapshot = await getPublicTripRef(bagId)
      .collection(COMMENT_SUBCOLLECTION)
      .where("status", "==", PUBLISHED_COMMENT_STATUS)
      .count()
      .get();

  return snapshot.data().count;
};

const readRestoredCommentCounts = async (bagIds) => {
  const entries = await Promise.all(bagIds.map(async (bagId) => {
    try {
      return [bagId, await countPublishedComments(bagId)];
    } catch (error) {
      logger.warn("여행 둘러보기 댓글 수 복원에 실패했습니다.", {
        bagId,
        error: error && error.message,
      });

      return [bagId, 0];
    }
  }));

  return new Map(entries);
};

// 동의가 없을 때: 대상 배낭의 남은 스냅샷만 지운다(소유자가 같을 때만).
const deleteStaleTrips = async (uid, bagIds) => {
  const existing = await getAllDocs(bagIds.map(getPublicTripRef));
  const staleIds = existing
      .filter((entry) => entry.data && entry.data.ownerId === uid)
      .map((entry) => entry.id);

  await commitOperations(staleIds.map((bagId) => (batch) =>
    batch.delete(getPublicTripRef(bagId))));

  return staleIds.length;
};

// 소유자의 배낭: users/{uid}.bags ∪ bag where userId == uid. 다른 소유자 배낭은 뺀다.
const readOwnerBags = async (uid, userData) => {
  const querySnapshot = await db.collection(BAG_COLLECTION)
      .where("userId", "==", uid)
      .get();
  const bags = new Map();

  querySnapshot.docs.forEach((document) => {
    bags.set(document.id, document.data());
  });

  const missingIds = readArray(userData && userData.bags)
      .filter((id) => isValidId(id) && !bags.has(id));
  const extra = await getAllDocs(
      missingIds.map((id) => db.collection(BAG_COLLECTION).doc(id)),
  );

  extra.forEach((entry) => {
    if (!entry.data) {
      return;
    }

    const ownerId = readText(entry.data.userId);

    if (ownerId.length > 0 && ownerId !== uid) {
      return;
    }

    // userId 가 없는 레거시 배낭은 소유자 값을 채워 스냅샷의 ownerId 로 쓴다.
    bags.set(entry.id, {...entry.data, userId: uid});
  });

  return bags;
};

const readOwnerGears = async (uid) => {
  const snapshot = await db.collection(USER_COLLECTION).doc(uid)
      .collection(GEAR_SUBCOLLECTION)
      .get();
  const gears = new Map();

  snapshot.docs.forEach((document) => {
    gears.set(document.id, document.data());
  });

  return gears;
};

const readOwnerPublicTrips = async (uid) => {
  const snapshot = await db.collection(PUBLIC_TRIP_COLLECTION)
      .where("ownerId", "==", uid)
      .get();
  const trips = new Map();

  snapshot.docs.forEach((document) => {
    trips.set(document.id, document.data());
  });

  return trips;
};

const readCampSpotId = (bag) => {
  const location = bag && bag.location;

  return location && typeof location === "object" ?
    readText(location.campSpotId) :
    "";
};

// 등록 박지 이름만(활성 박지). 자유 위치 이름은 읽지 않는다(TX-1).
const readCampSpotNames = async (spotIds) => {
  const validIds = [...new Set(spotIds)].filter(isValidId);
  const entries = await getAllDocs(
      validIds.map((id) => db.collection(CAMP_SPOT_COLLECTION).doc(id)),
  );
  const names = new Map();

  entries.forEach((entry) => {
    if (entry.data && entry.data.status === CAMP_SPOT_ACTIVE_STATUS) {
      names.set(entry.id, readText(entry.data.name));
    }
  });

  return names;
};

// 통계가 바뀌었을 때만 동의 문서에 쓴다. 문서가 없으면 만들지 않는다(update).
const writeStatsIfChanged = async (uid, consent, stats) => {
  if (!consent || !hasStatsChanged(consent, stats)) {
    return false;
  }

  try {
    await getConsentRef(uid).update({
      ...stats,
      updatedAt: FieldValue.serverTimestamp(),
    });

    return true;
  } catch (error) {
    // 그 사이 동의 문서가 지워졌으면(NOT_FOUND) 다시 만들지 않는다.
    logger.warn("여행 둘러보기 통계 쓰기를 건너뜁니다.", {
      uid,
      error: error && error.message,
    });

    return false;
  }
};

const readCountAggregate = async (query) => {
  const snapshot = await query.count().get();

  return snapshot.data().count;
};

// 소유자 통계 — 창고 전체를 다시 읽지 않는다(DM-39).
// 공유 수: public-trips count(ownerId) − count(ownerId, hidden == true) (등호만이라 복합 색인 불필요).
// 장비 수 최댓값: 소유자 배낭 문서의 gears 길이만(select — 장비 문서는 읽지 않는다).
const readOwnerStats = async (uid) => {
  const ownerTrips = db.collection(PUBLIC_TRIP_COLLECTION)
      .where("ownerId", "==", uid);
  const [ownerTripCount, hiddenTripCount, bagSnapshot] = await Promise.all([
    readCountAggregate(ownerTrips),
    readCountAggregate(ownerTrips.where("hidden", "==", true)),
    db.collection(BAG_COLLECTION)
        .where("userId", "==", uid)
        .select("gears", "tripExchangeExcluded")
        .get(),
  ]);

  return computeOwnerStats({
    enabled: true,
    ownerTripCount,
    hiddenTripCount,
    bags: bagSnapshot.docs.map((document) => document.data()),
  });
};

const readUserData = async (uid) => {
  const snapshot = await db.collection(USER_COLLECTION).doc(uid).get();

  return snapshot.exists ? snapshot.data() : {};
};

// 전체 동기화(동의 트리거): 소유자의 모든 배낭·장비·공개 사본.
const loadFullContext = async (uid) => {
  const userData = await readUserData(uid);
  const [bags, gearsById, existingTrips] = await Promise.all([
    readOwnerBags(uid, userData),
    readOwnerGears(uid),
    readOwnerPublicTrips(uid),
  ]);

  return {
    bags,
    gearsById,
    existingTrips,
    ownerName: readNickname(userData),
    targets: [...bags.keys()],
  };
};

// 대상 동기화(배낭·장비 트리거): 대상 배낭 문서 + 그 배낭들의 장비 문서만 읽는다.
const loadTargetedContext = async (uid, targetBagIds) => {
  const userData = await readUserData(uid);
  const legacyBagIds = new Set(readArray(userData.bags));
  const [bagEntries, tripEntries] = await Promise.all([
    getAllDocs(targetBagIds.map((id) => db.collection(BAG_COLLECTION).doc(id))),
    getAllDocs(targetBagIds.map(getPublicTripRef)),
  ]);
  const bags = new Map();

  bagEntries.forEach((entry) => {
    if (!entry.data) {
      return;
    }

    const ownerId = readText(entry.data.userId);

    if (ownerId === uid) {
      bags.set(entry.id, entry.data);
    } else if (ownerId.length === 0 && legacyBagIds.has(entry.id)) {
      // userId 가 없는 레거시 배낭은 users/{uid}.bags 로 소유를 확인하고 ownerId 를 채운다.
      bags.set(entry.id, {...entry.data, userId: uid});
    }
  });

  const gearIds = new Set();

  bags.forEach((bag) => {
    readArray(bag.gears).forEach((id) => {
      if (isValidId(id)) {
        gearIds.add(id);
      }
    });
  });

  const gearEntries = await getAllDocs([...gearIds].map((id) =>
    db.collection(USER_COLLECTION).doc(uid).collection(GEAR_SUBCOLLECTION).doc(id)));
  const gearsById = new Map();

  gearEntries.forEach((entry) => {
    if (entry.data) {
      gearsById.set(entry.id, entry.data);
    }
  });

  // 내 소유 사본만 — 다른 소유자 문서는 지우지 않는다.
  const existingTrips = new Map();

  tripEntries.forEach((entry) => {
    if (entry.data && entry.data.ownerId === uid) {
      existingTrips.set(entry.id, entry.data);
    }
  });

  return {
    bags,
    gearsById,
    existingTrips,
    ownerName: readNickname(userData),
    targets: targetBagIds,
  };
};

// 쓴 뒤 동의를 다시 확인한다 — 철회·탈퇴가 동기화와 겹쳐도 사본이 남지 않게(DM-39).
// 꺼졌거나 문서가 없으면 그 소유자의 사본을 전부 지운다.
const revertIfConsentRevoked = async (uid) => {
  const latest = await readConsent(uid);

  if (isConsentEnabled(latest)) {
    return {revoked: false, deleted: 0};
  }

  const deleted = await deleteAllOwnerTrips(uid);

  logger.warn("동기화 중 여행 공유가 꺼져 방금 쓴 사본을 지웠습니다.", {
    uid,
    deleted,
  });

  return {revoked: true, deleted};
};

// 기존 사본 갱신은 문서마다 update 한다 — 하나가 그 사이 지워져도(NOT_FOUND, 철회·삭제와 겹침)
// 다른 갱신이 같이 실패하지 않게, 지워진 문서는 다시 만들지 않고 건너뛴다. 갱신한 수를 돌려준다.
const applySnapshotUpdates = async (updates) => {
  let updated = 0;

  for (const chunk of splitIntoChunks(updates, FIRESTORE_BATCH_SIZE)) {
    const results = await Promise.allSettled(chunk.map(({bagId, data}) =>
      getPublicTripRef(bagId).update(data)));

    results.forEach((result, index) => {
      if (result.status === "fulfilled") {
        updated += 1;

        return;
      }

      const error = result.reason;

      if (error && error.code === NOT_FOUND_CODE) {
        return;
      }

      logger.error("여행 둘러보기 사본 갱신에 실패했습니다.", {
        bagId: chunk[index].bagId,
        error: error && error.message,
      });
    });
  }

  return updated;
};

/**
 * 소유자 한 명의 스냅샷과 통계를 맞춘다.
 * targetBagIds 가 null 이면 모든 배낭을 다시 맞추고 고아 스냅샷도 지운다(동의 변경).
 * 아니면 대상 배낭과 그 장비만 읽는다(배낭·장비 트리거 — 창고 전체를 읽지 않는다).
 * 내용이 같은 스냅샷은 다시 쓰지 않는다. sharedAt(최근 공유순)은 사본을 처음 만들 때만 쓴다(planSnapshotWrite).
 */
const syncOwner = async (uid, targetBagIds, consent) => {
  const isFullSync = targetBagIds === null;

  if (!isConsentEnabled(consent)) {
    const deleted = isFullSync ?
      await deleteAllOwnerTrips(uid) :
      await deleteStaleTrips(uid, targetBagIds);

    if (isFullSync) {
      await writeStatsIfChanged(uid, consent, {
        eligible: false,
        sharedTripCount: 0,
        maxTripGearCount: consent && typeof consent.maxTripGearCount === "number" ?
          consent.maxTripGearCount :
          0,
      });
    }

    return {written: 0, deleted, enabled: false};
  }

  const {bags, gearsById, existingTrips, ownerName, targets} = isFullSync ?
    await loadFullContext(uid) :
    await loadTargetedContext(uid, targetBagIds);

  const summaries = new Map();

  targets.forEach((bagId) => {
    const bag = bags.get(bagId);

    if (!bag) {
      return;
    }

    const gears = listBagGears(bag, gearsById);

    summaries.set(bagId, {
      bag,
      gears,
      shareable: isShareable({
        consentEnabled: true,
        bag,
        gearCount: gears.length,
      }),
    });
  });

  const shareableTargets = targets.filter((bagId) =>
    summaries.has(bagId) && summaries.get(bagId).shareable);
  const campSpotNames = await readCampSpotNames(
      shareableTargets.map((bagId) => readCampSpotId(summaries.get(bagId).bag)),
  );

  const operations = [];
  const pendingWrites = [];
  const includeConditions = canShareConditions(consent);
  let deleted = 0;

  targets.forEach((bagId) => {
    const summary = summaries.get(bagId);
    const existing = existingTrips.get(bagId);

    // 공유 대상이 아니거나 소유자 배낭이 아닌(삭제된) 배낭 — 내 스냅샷이 있으면 내린다.
    // existingTrips 는 ownerId == uid 인 문서뿐이라 다른 소유자 문서는 건드리지 않는다.
    // 댓글은 남긴다(다시 공유하면 다시 보인다 — TX-13).
    if (!summary || !summary.shareable) {
      if (existing) {
        operations.push((batch) => batch.delete(getPublicTripRef(bagId)));
        deleted += 1;
      }

      return;
    }

    const trip = buildPublicTrip({
      bag: summary.bag,
      gears: summary.gears,
      ownerName,
      campSpotName: campSpotNames.get(readCampSpotId(summary.bag)),
      includeConditions,
    });

    if (isSnapshotUnchanged(existing, trip)) {
      return;
    }

    pendingWrites.push({bagId, trip, existing});
  });

  // 새로 만드는 사본만 댓글 수를 센다 — 기존 사본의 commentCount 는 건드리지 않는다.
  const restoredCommentCounts = await readRestoredCommentCounts(
      pendingWrites.filter((entry) => !entry.existing).map((entry) => entry.bagId),
  );
  const updates = [];
  let created = 0;

  pendingWrites.forEach(({bagId, trip, existing}) => {
    const plan = planSnapshotWrite({
      trip,
      existing,
      restoredCommentCount: restoredCommentCounts.get(bagId),
    });
    const data = {...plan.data};

    plan.deleteFields.forEach((field) => {
      data[field] = FieldValue.delete();
    });

    if (plan.setSharedAt) {
      data.sharedAt = FieldValue.serverTimestamp();
    }

    if (plan.mode === "set") {
      operations.push((batch) => batch.set(getPublicTripRef(bagId), data));
      created += 1;
    } else {
      updates.push({bagId, data});
    }
  });

  if (isFullSync) {
    existingTrips.forEach((_trip, bagId) => {
      if (!bags.has(bagId)) {
        operations.push((batch) => batch.delete(getPublicTripRef(bagId)));
        deleted += 1;
      }
    });
  }

  await commitOperations(operations);

  const updated = await applySnapshotUpdates(updates);
  const written = created + updated;

  if (written > 0) {
    const reverted = await revertIfConsentRevoked(uid);

    if (reverted.revoked) {
      return {written: 0, deleted: deleted + reverted.deleted, enabled: false};
    }
  }

  const stats = await readOwnerStats(uid);

  await writeStatsIfChanged(uid, consent, stats);

  return {written, deleted, enabled: true, ...stats};
};

const runSync = async (uid, targetBagIds, context) => {
  const consent = await readConsent(uid);
  const result = await syncOwner(uid, targetBagIds, consent);

  if (result.written === 0 && result.deleted === 0 && !result.enabled) {
    return;
  }

  logger.info("여행 둘러보기 스냅샷을 맞췄습니다.", {
    ...context,
    uid,
    targets: targetBagIds === null ? "all" : targetBagIds.length,
    ...result,
  });
};

const readBagOwnerId = (data) => (data ? readText(data.userId) : "");

// bag/{bagId} 쓰기·삭제 → 그 배낭 스냅샷과 소유자 통계(DM-39).
export const onTripExchangeBagWritten = onDocumentWritten({
  document: "bag/{bagId}",
  region: REGION,
  retry: false,
  maxInstances: MAX_INSTANCES,
}, async (event) => {
  const bagId = event.params.bagId;
  const before = event.data && event.data.before.exists ?
    event.data.before.data() :
    null;
  const after = event.data && event.data.after.exists ?
    event.data.after.data() :
    null;

  if (!isValidId(bagId) || !hasRelevantBagChange(before, after)) {
    return;
  }

  try {
    const ownerIds = new Set(
        [readBagOwnerId(before), readBagOwnerId(after)].filter(isValidId),
    );

    // userId 가 없는 배낭은 기존 스냅샷의 소유자로 맞춘다.
    if (ownerIds.size === 0) {
      const existing = await getPublicTripRef(bagId).get();
      const ownerId = existing.exists ? readText(existing.data().ownerId) : "";

      if (isValidId(ownerId)) {
        ownerIds.add(ownerId);
      }
    }

    for (const uid of ownerIds) {
      await runSync(uid, [bagId], {trigger: "bag", bagId});
    }
  } catch (error) {
    logger.error("여행 둘러보기 배낭 스냅샷 갱신에 실패했습니다.", {
      bagId,
      error: error && error.message,
    });
  }

  // 배낭 삭제(소유자 탈퇴 시 앱이 배낭을 먼저 지운다 포함) → 그 여행의 댓글도 지운다(TX-13).
  // 스냅샷 동기화가 실패해도 따로 실행한다.
  if (!after) {
    try {
      await deleteTripComments(bagId);
    } catch (error) {
      logger.error("여행 둘러보기 배낭 삭제 후 댓글 정리에 실패했습니다.", {
        bagId,
        error: error && error.message,
      });
    }
  }
});

// users/{uid}/gears/{gearId} 쓰기 → 그 장비가 담긴(전후 bags) 배낭 스냅샷.
export const onTripExchangeGearWritten = onDocumentWritten({
  document: "users/{uid}/gears/{gearId}",
  region: REGION,
  retry: false,
  maxInstances: MAX_INSTANCES,
}, async (event) => {
  const {uid, gearId} = event.params;
  const before = event.data && event.data.before.exists ?
    event.data.before.data() :
    null;
  const after = event.data && event.data.after.exists ?
    event.data.after.data() :
    null;

  if (!isValidId(uid) || !hasRelevantGearChange(before, after)) {
    return;
  }

  const bagIds = collectGearBagIds(before, after).filter(isValidId);

  if (bagIds.length === 0) {
    return;
  }

  try {
    await runSync(uid, bagIds, {trigger: "gear", gearId});
  } catch (error) {
    logger.error("여행 둘러보기 장비 스냅샷 갱신에 실패했습니다.", {
      uid,
      gearId,
      error: error && error.message,
    });
  }
});

// trip-exchange-consents/{uid} 쓰기 → 켜짐이면 전체 스냅샷, 꺼짐·삭제면 전부 내린다(TX-6).
export const onTripExchangeConsentWritten = onDocumentWritten({
  document: "trip-exchange-consents/{uid}",
  region: REGION,
  retry: false,
  timeoutSeconds: CONSENT_SYNC_TIMEOUT_SECONDS,
  maxInstances: MAX_INSTANCES,
}, async (event) => {
  const uid = event.params.uid;
  const before = event.data && event.data.before.exists ?
    event.data.before.data() :
    null;
  const after = event.data && event.data.after.exists ?
    event.data.after.data() :
    null;

  // 함수가 쓴 통계만 바뀐 쓰기는 무시한다(무한 루프 방지).
  if (!isValidId(uid) || isFunctionOwnedOnlyChange(before, after)) {
    return;
  }

  try {
    await runSync(uid, null, {trigger: "consent"});
  } catch (error) {
    logger.error("여행 둘러보기 동의 변경 처리에 실패했습니다.", {
      uid,
      error: error && error.message,
    });
  }
});

// 사본의 ownerName 만 바꾼다. 그 사이 지워진 문서(NOT_FOUND)는 다시 만들지 않고 건너뛴다.
// sharedAt 은 건드리지 않는다(닉네임 변경은 최근 공유순을 흔들지 않는다).
const updateOwnerName = async (uid, ownerName) => {
  const snapshot = await db.collection(PUBLIC_TRIP_COLLECTION)
      .where("ownerId", "==", uid)
      .select("ownerName")
      .get();
  const refs = snapshot.docs
      .filter((document) => readText(document.data().ownerName) !== ownerName)
      .map((document) => document.ref);
  let updated = 0;

  for (const chunk of splitIntoChunks(refs, FIRESTORE_BATCH_SIZE)) {
    const results = await Promise.allSettled(
        chunk.map((ref) => ref.update({ownerName})),
    );

    updated += results.filter((result) => result.status === "fulfilled").length;
  }

  return updated;
};

// users/{uid} 수정 중 닉네임 변경 → 그 사람의 공유 사본 ownerName 갱신(TX 엣지 케이스, DM-39).
export const onTripExchangeNicknameChanged = onDocumentUpdated({
  document: "users/{uid}",
  region: REGION,
  retry: false,
  maxInstances: MAX_INSTANCES,
}, async (event) => {
  const uid = event.params.uid;
  const before = event.data ? event.data.before.data() : null;
  const after = event.data ? event.data.after.data() : null;

  if (!isValidId(uid) || !hasNicknameChanged(before, after)) {
    return;
  }

  try {
    const consent = await readConsent(uid);

    // 꺼져 있으면 사본이 없어야 한다 — 동의 트리거가 지운다.
    if (!isConsentEnabled(consent)) {
      return;
    }

    const updated = await updateOwnerName(uid, readNickname(after));

    logger.info("여행 둘러보기 닉네임을 갱신했습니다.", {uid, updated});
  } catch (error) {
    logger.error("여행 둘러보기 닉네임 갱신에 실패했습니다.", {
      uid,
      error: error && error.message,
    });
  }
});

// 회원 탈퇴 → 동의 문서와 스냅샷(하위 댓글 포함) 전부 삭제(TX-6·TX-13).
export const onTripExchangeUserDeleted = functionsV1
    .region(REGION)
    .runWith({
      timeoutSeconds: CONSENT_SYNC_TIMEOUT_SECONDS,
      maxInstances: MAX_INSTANCES,
    })
    .auth.user().onDelete(async (user) => {
      const uid = user.uid;

      try {
        // 동의 문서를 먼저 지운다 — 겹친 동기화가 쓴 뒤 동의를 다시 확인할 때 꺼짐으로 보고
        // 스스로 사본을 지우게 한다(DM-39). 그다음 남은 사본을 지운다.
        await getConsentRef(uid).delete();

        // 사본과 하위 질문·댓글까지 지운다(TX-13).
        const {tripCount, scannedCount, failedCount} =
          await deleteAllOwnerTripsWithComments(uid);

        logger.info("여행 둘러보기 회원 탈퇴 정리를 완료했습니다.", {
          uid,
          tripCount,
          scannedCount,
          failedCount,
        });
      } catch (error) {
        logger.error("여행 둘러보기 회원 탈퇴 정리에 실패했습니다.", {
          uid,
          error: error && error.message,
        });
      }
    });
