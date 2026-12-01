/** 물때첩 — 포인트 목록 클라우드 동기화 (버스첩 목록 시각·로그아웃 후 수정 패턴) */

export const SEA_STORAGE_KEY = "sea-points-v1";
/** @deprecated {@link SEA_STORAGE_KEY} 내 stateUpdatedAt 사용 */
export const SEA_MUTATED_AT_KEY = "sea-points-mutated-at";
export const CLOUD_MAX_POINTS = 40;

let uploadTimer = null;
let syncInFlight = null;
/** @type {((text: string) => void) | null} */
let syncStatusCb = null;

export function setCloudSyncStatusCallback(fn) {
  syncStatusCb = fn;
}

function setSyncStatus(text) {
  syncStatusCb?.(text || "");
}

export function generatePointId() {
  try {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
      return crypto.randomUUID();
    }
  } catch {
    /* ignore */
  }
  return `sea-${Date.now()}-${Math.random().toString(36).slice(2, 11)}`;
}

/**
 * @param {unknown} points
 */
export function ensurePointIds(points) {
  if (!Array.isArray(points)) return [];
  /** @type {any[]} */
  const out = [];
  for (const p of points) {
    if (!p || typeof p !== "object") continue;
    out.push({
      ...p,
      id: p.id || generatePointId(),
      updatedAt: p.updatedAt || new Date(0).toISOString(),
    });
  }
  return out;
}

/** @returns {{ points: any[], stateUpdatedAt: string | null }} */
export function parsePersistedSeaState(raw) {
  if (!raw) return { points: [], stateUpdatedAt: null };
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return { points: ensurePointIds(parsed), stateUpdatedAt: readLegacyMutatedAt() };
    }
    if (parsed && typeof parsed === "object" && Array.isArray(parsed.points)) {
      const stateUpdatedAt =
        typeof parsed.stateUpdatedAt === "string" && parsed.stateUpdatedAt
          ? parsed.stateUpdatedAt
          : null;
      return { points: ensurePointIds(parsed.points), stateUpdatedAt };
    }
  } catch {
    /* ignore */
  }
  return { points: [], stateUpdatedAt: null };
}

function readLegacyMutatedAt() {
  try {
    const raw = localStorage.getItem(SEA_MUTATED_AT_KEY);
    return raw || null;
  } catch {
    return null;
  }
}

export function readSeaStateUpdatedAt() {
  try {
    const raw = localStorage.getItem(SEA_STORAGE_KEY);
    return parsePersistedSeaState(raw).stateUpdatedAt;
  } catch {
    return null;
  }
}

export function writeSeaPersistedState(points, stateUpdatedAt) {
  const normalized = ensurePointIds(points);
  const at =
    typeof stateUpdatedAt === "string" && stateUpdatedAt
      ? stateUpdatedAt
      : readSeaStateUpdatedAt() || new Date().toISOString();
  localStorage.setItem(
    SEA_STORAGE_KEY,
    JSON.stringify({ version: 1, points: normalized, stateUpdatedAt: at })
  );
}

/** @deprecated 로그인 중 목록 시각은 saveState에서 stateUpdatedAt으로 관리 */
export function touchLocalPointsMutatedAt() {
  try {
    localStorage.setItem(SEA_MUTATED_AT_KEY, new Date().toISOString());
  } catch {
    /* ignore */
  }
}

function mergePointRecord(local, remote) {
  const tLocal = new Date(local?.updatedAt || 0).getTime();
  const tRemote = new Date(remote?.updatedAt || 0).getTime();
  return tLocal >= tRemote ? local : remote;
}

function mergePointWhenServerListWins(local, remote) {
  const locAt = new Date(local?.updatedAt || 0).getTime();
  const remAt = new Date(remote?.updatedAt || 0).getTime();
  if (locAt > remAt) return local;
  return mergePointRecord(local, remote);
}

function pointSyncSignature(p) {
  if (!p?.id) return "";
  return `${p.name}|${p.lat}|${p.lon}|${p.address || ""}|${p.updatedAt || ""}`;
}

function remotePointIdSet(remote) {
  const ids = new Set();
  for (const p of remote || []) {
    if (p?.id) ids.add(String(p.id));
  }
  return ids;
}

/** 서버에 없고 로그아웃 상태에서만 이 기기에 추가된 포인트 */
function localOnlyPoints(localPoints, remotePoints) {
  const remoteIds = remotePointIdSet(remotePoints);
  return (localPoints || []).filter((p) => p?.id && !remoteIds.has(String(p.id)));
}

function listOrderKey(points) {
  return (points || [])
    .map((p) => (p?.id ? String(p.id) : ""))
    .filter(Boolean)
    .join("\n");
}

function samePointIdMultiset(localPoints, remotePoints) {
  const count = (arr) => {
    /** @type {Map<string, number>} */
    const m = new Map();
    for (const p of arr || []) {
      if (!p?.id) continue;
      const id = String(p.id);
      m.set(id, (m.get(id) || 0) + 1);
    }
    return m;
  };
  const a = count(localPoints);
  const b = count(remotePoints);
  if (a.size !== b.size) return false;
  for (const [id, n] of a) {
    if (b.get(id) !== n) return false;
  }
  return true;
}

/** @param {Map<string, any>} byId */
function pointsInRemoteThenLocalOrder(byId, remote, local) {
  const remoteIds = remotePointIdSet(remote);
  /** @type {any[]} */
  const out = [];
  const seen = new Set();
  for (const r of remote || []) {
    if (!r?.id) continue;
    const id = String(r.id);
    const p = byId.get(id);
    if (p) {
      out.push(p);
      seen.add(id);
    }
  }
  for (const s of local || []) {
    if (!s?.id) continue;
    const id = String(s.id);
    if (remoteIds.has(id) || seen.has(id)) continue;
    const p = byId.get(id);
    if (p) out.push(p);
  }
  return out;
}

/** @param {Map<string, any>} byId */
function pointsInLocalThenRemoteOrder(byId, local, remote) {
  /** @type {any[]} */
  const out = [];
  const seen = new Set();
  for (const s of local || []) {
    if (!s?.id) continue;
    const id = String(s.id);
    const p = byId.get(id);
    if (p) {
      out.push(p);
      seen.add(id);
    }
  }
  for (const r of remote || []) {
    if (!r?.id) continue;
    const id = String(r.id);
    if (seen.has(id)) continue;
    const p = byId.get(id);
    if (p) out.push(p);
  }
  return out;
}

/** 로그아웃 중 로컬만 바뀐 뒤 재로그인 시 서버로 올려야 할 변경 */
function localLogoutEditsPendingSync(localPoints, remotePoints) {
  if (localOnlyPoints(localPoints, remotePoints).length) return true;
  if (samePointIdMultiset(localPoints, remotePoints) && listOrderKey(localPoints) !== listOrderKey(remotePoints)) {
    return true;
  }
  const remoteIds = remotePointIdSet(remotePoints);
  for (const loc of localPoints || []) {
    if (!loc?.id) continue;
    const id = String(loc.id);
    if (!remoteIds.has(id)) continue;
    const rem = (remotePoints || []).find((r) => String(r?.id) === id);
    if (!rem) continue;
    if (new Date(loc.updatedAt || 0).getTime() > new Date(rem.updatedAt || 0).getTime()) {
      return true;
    }
    if (pointSyncSignature(loc) !== pointSyncSignature(rem)) return true;
  }
  return false;
}

/**
 * 목록 단위 시각(stateUpdatedAt)으로 어느 쪽 포인트 목록이 맞는지 정함.
 * @param {any[]} localPoints
 * @param {any[]} remotePoints
 * @param {{ localListAt: number, remoteListAt: number }} listTimes
 */
export function mergePointsWithListRevision(localPoints, remotePoints, listTimes) {
  const localListAt = listTimes.localListAt || 0;
  const remoteListAt = listTimes.remoteListAt || 0;
  const local = localPoints || [];
  const remote = remotePoints || [];
  /** @type {Map<string, any>} */
  const byId = new Map();

  if (remoteListAt >= localListAt) {
    const needsCloudPush = localLogoutEditsPendingSync(local, remote);
    for (const r of remote) {
      if (!r?.id) continue;
      const id = String(r.id);
      const loc = local.find((s) => String(s.id) === id);
      byId.set(id, loc ? mergePointWhenServerListWins(loc, r) : r);
    }
    const remoteIds = remotePointIdSet(remote);
    for (const s of local) {
      if (!s?.id) continue;
      const id = String(s.id);
      if (!remoteIds.has(id)) byId.set(id, s);
    }
    const points = pointsInRemoteThenLocalOrder(byId, remote, local).slice(0, CLOUD_MAX_POINTS);
    return {
      points,
      stateUpdatedAt: needsCloudPush
        ? new Date().toISOString()
        : new Date(Math.max(remoteListAt, localListAt) || Date.now()).toISOString(),
      needsCloudPush,
    };
  }

  if (localListAt > remoteListAt) {
    for (const s of local) {
      if (s?.id) byId.set(String(s.id), s);
    }
    for (const r of remote) {
      if (!r?.id) continue;
      const id = String(r.id);
      const prev = byId.get(id);
      if (!prev) {
        const rAt = new Date(String(r.updatedAt || 0)).getTime();
        if (rAt > localListAt) byId.set(id, r);
        continue;
      }
      byId.set(id, mergePointRecord(prev, r));
    }
    return {
      points: pointsInLocalThenRemoteOrder(byId, local, remote).slice(0, CLOUD_MAX_POINTS),
      stateUpdatedAt: new Date(localListAt).toISOString(),
      needsCloudPush: true,
    };
  }

  return {
    points: [],
    stateUpdatedAt: new Date().toISOString(),
    needsCloudPush: false,
  };
}

function localListRevisionMs(localState, localPoints) {
  if (localState?.stateUpdatedAt) {
    return new Date(String(localState.stateUpdatedAt)).getTime();
  }
  return (localPoints || []).reduce(
    (max, p) => Math.max(max, new Date(p?.updatedAt || 0).getTime()),
    0
  );
}

function readLocalPoints() {
  const getter = window.seaAppGetLocalPoints;
  if (typeof getter === "function") {
    const state = getter();
    return {
      points: ensurePointIds(Array.isArray(state.points) ? state.points : []),
      stateUpdatedAt:
        typeof state.stateUpdatedAt === "string" && state.stateUpdatedAt
          ? state.stateUpdatedAt
          : null,
    };
  }
  try {
    const parsed = parsePersistedSeaState(localStorage.getItem(SEA_STORAGE_KEY));
    return { points: parsed.points, stateUpdatedAt: parsed.stateUpdatedAt };
  } catch {
    return { points: [], stateUpdatedAt: null };
  }
}

function storagePointCount() {
  try {
    return parsePersistedSeaState(localStorage.getItem(SEA_STORAGE_KEY)).points.length;
  } catch {
    return 0;
  }
}

/**
 * @param {any[]} points
 * @param {{ stateUpdatedAt?: string }} [meta]
 */
function applyLocal(points, meta) {
  const normalized = ensurePointIds(points);
  if (normalized.length === 0 && storagePointCount() > 0 && !window.__seaCloudSyncAllowEmpty) {
    console.warn("blocked empty applyLocal over stored points");
    return;
  }
  const apply = window.seaAppApplyPoints;
  if (typeof apply === "function") {
    apply(normalized, meta);
    return;
  }
  const stateUpdatedAt =
    meta?.stateUpdatedAt || readSeaStateUpdatedAt() || new Date().toISOString();
  writeSeaPersistedState(normalized, stateUpdatedAt);
}

export function getLocalPointCount() {
  return readLocalPoints().points.length;
}

export async function pullAndMergeCloudState(client, userId) {
  const { data, error } = await client
    .from("sea_user_data")
    .select("points, updated_at")
    .eq("user_id", userId)
    .maybeSingle();

  if (error) throw error;

  const getLocal = window.seaAppGetLocalPoints;
  if (typeof getLocal !== "function") return;

  const localState = getLocal();
  const localPoints = ensurePointIds(localState.points || []);
  const localListAt = localListRevisionMs(localState, localPoints);

  if (!data) {
    if (localPoints.length) scheduleCloudPush(client, userId, 400);
    return;
  }

  const remoteListAt = new Date(data.updated_at || 0).getTime();
  const remotePoints = ensurePointIds(Array.isArray(data.points) ? data.points : []);

  if (!remotePoints.length) {
    if (remoteListAt >= localListAt) {
      if (localPoints.length) {
        window.__seaCloudSyncApplying = true;
        try {
          applyLocal(localPoints, { stateUpdatedAt: new Date().toISOString() });
        } finally {
          window.__seaCloudSyncApplying = false;
        }
        scheduleCloudPush(client, userId, 400);
        return;
      }
      window.__seaCloudSyncApplying = true;
      try {
        applyLocal([], { stateUpdatedAt: new Date(remoteListAt || Date.now()).toISOString() });
      } finally {
        window.__seaCloudSyncApplying = false;
      }
      return;
    }
    if (localPoints.length) scheduleCloudPush(client, userId, 400);
    return;
  }

  const { points: merged, stateUpdatedAt, needsCloudPush } = mergePointsWithListRevision(
    localPoints,
    remotePoints,
    { localListAt, remoteListAt }
  );

  window.__seaCloudSyncApplying = true;
  try {
    applyLocal(merged, { stateUpdatedAt });
  } finally {
    window.__seaCloudSyncApplying = false;
  }

  if (needsCloudPush) scheduleCloudPush(client, userId, 400);
}

export async function pushLocalStateToCloud(client, userId) {
  if (window.__seaCloudSyncApplying) return;
  const localState = readLocalPoints();
  let points = ensurePointIds(Array.isArray(localState.points) ? [...localState.points] : []);

  if (points.length === 0 && !window.__seaCloudSyncAllowEmpty) {
    return;
  }

  if (points.length > CLOUD_MAX_POINTS) {
    points = points.slice(0, CLOUD_MAX_POINTS);
    setSyncStatus(`포인트는 클라우드에 최대 ${CLOUD_MAX_POINTS}개까지 저장됩니다.`);
  }

  const stateUpdatedAt =
    typeof localState.stateUpdatedAt === "string" && localState.stateUpdatedAt
      ? localState.stateUpdatedAt
      : new Date().toISOString();

  const { error } = await client.from("sea_user_data").upsert({
    user_id: userId,
    points,
    schema_version: 1,
    updated_at: stateUpdatedAt,
  });
  if (error) throw error;
  setSyncStatus("클라우드에 저장했습니다.");
}

export function scheduleCloudPush(client, userId, delayMs = 1500) {
  if (uploadTimer) clearTimeout(uploadTimer);
  uploadTimer = window.setTimeout(() => {
    uploadTimer = null;
    if (window.__seaCloudSyncApplying) return;
    pushLocalStateToCloud(client, userId).catch((err) => {
      console.error(err);
      setSyncStatus("클라우드 저장에 실패했습니다. 이 기기에는 저장돼 있습니다.");
    });
  }, delayMs);
}

export async function flushCloudPush(client, userId) {
  if (uploadTimer) {
    clearTimeout(uploadTimer);
    uploadTimer = null;
  }
  if (window.__seaCloudSyncApplying) return;
  try {
    await pushLocalStateToCloud(client, userId);
  } catch (err) {
    console.error(err);
  }
}

export async function runFullCloudSync(client, userId) {
  if (syncInFlight) return syncInFlight;
  syncInFlight = (async () => {
    if (!navigator.onLine) {
      setSyncStatus("오프라인입니다. 이 기기 데이터만 보여 줍니다.");
      return;
    }
    setSyncStatus("클라우드에서 불러오는 중…");
    try {
      await pullAndMergeCloudState(client, userId);
      setSyncStatus("포인트를 안전하게 보관 중입니다.");
    } catch (err) {
      console.error(err);
      setSyncStatus("클라우드를 불러오지 못했습니다. Supabase SQL 설정을 확인해 주세요.");
    }
  })().finally(() => {
    syncInFlight = null;
  });
  return syncInFlight;
}

export function bindCloudSaveListener(client, userId, enabled) {
  window.addEventListener("sea-local-state-saved", () => {
    if (!enabled || !userId) return;
    if (typeof window.seaAppIsCloudSignedIn === "function" && !window.seaAppIsCloudSignedIn()) {
      return;
    }
    scheduleCloudPush(client, userId);
  });
}