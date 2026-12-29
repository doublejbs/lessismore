import {onRequest} from "firebase-functions/v2/https";
import logger from "firebase-functions/logger";
import admin from "firebase-admin";

if (admin.apps.length === 0) {
  admin.initializeApp();
}

const REGION = "asia-northeast3";
const MAX_INSTANCES = 2;
// Hosting CDN이 10분 동안 같은 응답을 돌려준다 — 새로고침마다 집계를 다시 돌리지 않는다.
export const CACHE_CONTROL = "public, max-age=60, s-maxage=600";

// 사용자 문서는 본인만 읽을 수 있어(DM-37) 웹이 직접 셀 수 없다. 여기서는 개수만 내보낸다.
export const createUserCountHandler = ({getDb, log = logger}) => async (req, res) => {
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.set("Allow", "GET, HEAD");
    res.status(405).send("Method Not Allowed");

    return;
  }

  try {
    const snapshot = await getDb().collection("users").count().get();

    res.set("Cache-Control", CACHE_CONTROL);
    res.status(200).json({count: snapshot.data().count});
  } catch (error) {
    log.error("user count failed", {message: error?.message});
    res.set("Cache-Control", "no-store");
    res.status(500).json({error: "unavailable"});
  }
};

export const userCount = onRequest({
  region: REGION,
  maxInstances: MAX_INSTANCES,
  invoker: "public",
}, createUserCountHandler({getDb: () => admin.firestore()}));
