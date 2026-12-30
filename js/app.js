import {
  parsePersistedSeaState,
  readSeaStateUpdatedAt,
  writeSeaPersistedState,
  ensurePointIds,
  generatePointId,
  SEA_STORAGE_KEY,
  SEA_MUTATED_AT_KEY,
} from "./cloud-sync-data.js";
import { initSeaPwaUpdate, showSeaAppUpdateCompleteDialogIfNeeded } from "./pwa-update.js";
import { initSeaPwaInstall, refreshInstallButton } from "./sea-pwa-install.js";
import {
  parseSeaRoute,
  seaRouteHash,
  buildSharedSpotUrl,
  spotPointFromParams,
} from "./sea-routes.js";
import {
  solarToLunar,
  muljjeFromLunarDay,
  formatLunarParen,
  buildTideRefChart,
} from "./tide-muljje.js";
import {
  computeCastingWindowsFromTide,
  goldenWindowsFromFishingApi,
  parseSunriseSunsetMinutes,
  createGoldenDayBlock,
  createGoldenTimeFootnotes,
} from "./fishing-golden.js";
import { createFishingSpeciesPanel } from "./fishing-species.js";

const TIDE_FORECAST_DAYS = 3;
const WEATHER_FORECAST_DAYS = 7;
/** 상세 데이터 요청이 포인트 전환·재진입에 섞이지 않도록 */
let detailLoadGeneration = 0;
/** @type {{ tideRef: boolean, tide: boolean, weather: boolean, species: boolean, nav: boolean }} */
let detailPanelReady = {
  tideRef: false,
  tide: false,
  weather: false,
  species: false,
  nav: false,
};
/** @type {string | null} */
let detailDataBusyFoldId = null;

const DETAIL_FOLD_BUSY_LABELS = {
  "detail-fold-tide-ref": "물때 이름표를 불러오는 중…",
  "detail-fold-tide": "물때·간조·만조를 불러오는 중…",
  "detail-fold-weather": "날씨를 불러오는 중…",
  "detail-fold-fishing-species": "대상 어종을 불러오는 중…",
  "detail-fold-nav": "근처 주차장을 찾는 중…",
};
/** @type {Map<string, { at: number, days: unknown[] }>} */
const tideDaysResponseCache = new Map();
const TIDE_CLIENT_CACHE_TTL_MS = 25 * 60 * 1000;
const TIDE_CLIENT_CACHE_MAX = 32;
const TIDE_DAY_PERSISTENT_CACHE_KEY = "sea_tide_day_cache_v1";
const TIDE_DAY_PERSISTENT_TTL_MS = 24 * 60 * 60 * 1000;
const TIDE_DAY_PERSISTENT_MAX = 60;

/**
 * @typedef {{ id: string, name: string, lat: number, lon: number, address: string, updatedAt: string }} SeaPoint
 */

/** @type {SeaPoint[]} */
let seaPoints = [];
/** @type {string | null} */
let activePointId = null;
/** @type {L.Map | null} */
let map = null;
/** @type {L.Map | null} */
let detailMap = null;
/** @type {L.Marker | null} */
let detailMapMarker = null;
/** @type {L.Polyline | null} */
let detailWalkRouteLine = null;
/** @type {L.CircleMarker | null} */
let detailWalkParkingDot = null;
/** @type {[[number, number], [number, number]] | null} */
let detailWalkFitBounds = null;
let navParkingLoadGen = 0;
/** @type {string | null} */
let editPointId = null;
/** @type {SeaPoint | null} */
let ephemeralDetailPoint = null;
let seaRouteSync = true;

let mapCenter = { lat: 37.5665, lon: 126.978 };
/** @type {{ lat: number, lon: number } | null} */
let mapSavedCenter = null;
let addressDebounce = null;
/** @type {{ lat: number, lon: number, text: string } | null} 검색 고정 주소(역지오코딩 덮어쓰기 방지) */
let mapPinnedCenterAddress = null;
const MAP_PIN_ADDR_EPS = 0.00012;
const MAP_TILE_MAX_ZOOM = 19;
const MAP_DEFAULT_ZOOM = MAP_TILE_MAX_ZOOM;
let mapSearchInFlight = false;
let mapSearchHintBound = false;
/** @type {"search" | "point-save"} */
let mapSearchHintMode = "search";
const POINT_NAME_PLACEHOLDER = "포인트이름등록";

const $ = (sel) => document.querySelector(sel);

function isListViewVisible() {
  const view = $("#view-list");
  return Boolean(view && !view.hasAttribute("hidden"));
}

function setStatus(msg) {
  const el = $("#sea-status");
  if (!el) return;
  const text = String(msg ?? "");
  if (!isListViewVisible()) {
    if (!text) el.textContent = "";
    return;
  }
  el.textContent = text;
}

function setDetailNearbyStatus(msg) {
  const status = $("#detail-parking-nearby-status");
  if (status) status.textContent = String(msg ?? "");
}

/** 삼성 인터넷 등: 홈·목록에서 브라우저 핀치 확대 차단 (지도만 허용) */
function bindSamsungPinchGuard() {
  if (!document.body.classList.contains("sea-app")) return;

  const allowPinch = (target) =>
    target instanceof Element && Boolean(target.closest("#map-container, #detail-map-container"));

  const blockTwoFinger = (e) => {
    if (e.touches.length < 2) return;
    if (allowPinch(e.target)) return;
    e.preventDefault();
  };

  document.addEventListener("touchstart", blockTwoFinger, { passive: false, capture: true });
  document.addEventListener("touchmove", blockTwoFinger, { passive: false, capture: true });

  const blockPageGesture = (e) => {
    if (!document.body.classList.contains("sea-app")) return;
    if (allowPinch(e.target)) return;
    e.preventDefault();
  };

  ["gesturestart", "gesturechange", "gestureend"].forEach((type) => {
    document.addEventListener(type, blockPageGesture, { passive: false });
  });
}

function init() {
  if (!document.body.classList.contains("sea-app")) return;
  document.body.classList.toggle("sea-pc", isPcUa());
  bindSamsungPinchGuard();
  loadState();
  window.dispatchEvent(
    new CustomEvent("sea-points-changed", { detail: { count: seaPoints.length } })
  );
  bindUi();
  initSeaPwaUpdate().catch(() => {});
  initSeaPwaInstall({ setStatus });
  bindAppShareUi();
  exposeSeaAppApi();
  bindSeaHistory();
  const initialRoute = parseSeaRoute();
  seaRouteSync = false;
  if (initialRoute.view === "list" && !location.hash) {
    showListView({ skipRoute: true });
    commitSeaRoute({ view: "list" }, { replace: true });
  } else {
    navigateSeaRoute(initialRoute, { skipRoute: true });
    commitSeaRoute(initialRoute, { replace: true });
  }
  seaRouteSync = true;
  refreshInstallButton();
  showSeaAppUpdateCompleteDialogIfNeeded();
}

function loadState() {
  try {
    const raw = localStorage.getItem(SEA_STORAGE_KEY);
    const parsed = parsePersistedSeaState(raw);
    seaPoints = ensurePointIds(parsed.points);
    if (raw) {
      try {
        const legacy = JSON.parse(raw);
        if (Array.isArray(legacy)) {
          writeSeaPersistedState(seaPoints, parsed.stateUpdatedAt || undefined);
        }
      } catch {
        /* quota */
      }
    }
  } catch {
    seaPoints = [];
  }
}

/** 로그아웃 중 저장: 삭제는 목록 시각을 올리지 않고, 위치·이름 수정·신규는 목록 시각을 올림 (버스첩) */
function listRevisionForLoggedOutSave() {
  const prev = readSeaStateUpdatedAt();
  const prevMs = prev ? new Date(prev).getTime() : 0;
  const newestPointMs = seaPoints.reduce(
    (max, p) => Math.max(max, new Date(p?.updatedAt || 0).getTime()),
    0
  );
  if (newestPointMs > prevMs) {
    return new Date().toISOString();
  }
  if (prev) return prev;
  if (newestPointMs > 0) return new Date(newestPointMs).toISOString();
  return new Date(0).toISOString();
}

/**
 * @param {{ listOrderChanged?: boolean }} [opts]
 */
function saveState(opts = {}) {
  seaPoints = ensurePointIds(seaPoints);
  try {
    const signedIn =
      typeof window.seaAppIsCloudSignedIn === "function" && window.seaAppIsCloudSignedIn();
    let stateUpdatedAt;
    if (signedIn) {
      stateUpdatedAt = new Date().toISOString();
    } else if (opts.listOrderChanged) {
      stateUpdatedAt = new Date().toISOString();
    } else {
      stateUpdatedAt = listRevisionForLoggedOutSave();
    }
    writeSeaPersistedState(seaPoints, stateUpdatedAt);
  } catch (err) {
    console.error(err);
    const msg = "이 기기에 저장하지 못했습니다. 저장 공간을 확인해 주세요.";
    if (isListViewVisible()) setStatus(msg);
    else showPointSaveHint(msg);
    return;
  }
  if (!window.__seaCloudSyncApplying) {
    window.dispatchEvent(new Event("sea-local-state-saved"));
  }
  window.dispatchEvent(
    new CustomEvent("sea-points-changed", { detail: { count: seaPoints.length } })
  );
}

function exposeSeaAppApi() {
  window.seaAppGetLocalPoints = () => {
    try {
      const raw = localStorage.getItem(SEA_STORAGE_KEY);
      return parsePersistedSeaState(raw);
    } catch {
      return { points: [], stateUpdatedAt: null };
    }
  };
  window.seaAppApplyPoints = (points, meta) => {
    seaPoints = ensurePointIds(Array.isArray(points) ? points : []);
    const stateUpdatedAt =
      typeof meta?.stateUpdatedAt === "string" && meta.stateUpdatedAt
        ? meta.stateUpdatedAt
        : readSeaStateUpdatedAt() || new Date().toISOString();
    try {
      writeSeaPersistedState(seaPoints, stateUpdatedAt);
    } catch (err) {
      console.error(err);
    }
    renderPointList();
    window.dispatchEvent(
      new CustomEvent("sea-points-changed", { detail: { count: seaPoints.length } })
    );
    if (activePointId && !seaPoints.find((p) => p.id === activePointId)) {
      showListView();
    } else if (activePointId) {
      const point = seaPoints.find((p) => p.id === activePointId);
      if (point) {
        $("#detail-point-name").textContent = point.name;
        $("#detail-address").textContent =
          point.address || `${point.lat.toFixed(5)}, ${point.lon.toFixed(5)}`;
        renderDetailNav(point);
      }
    }
  };
  window.setSeaStatus = setStatus;
  window.seaAppClearAllLocalData = () => {
    seaPoints = [];
    activePointId = null;
    editPointId = null;
    localStorage.removeItem(SEA_STORAGE_KEY);
    try {
      localStorage.removeItem(SEA_MUTATED_AT_KEY);
    } catch {
      /* ignore */
    }
    renderPointList();
    showListView();
    setStatus("");
    window.dispatchEvent(
      new CustomEvent("sea-points-changed", { detail: { count: 0 } })
    );
  };
}

function bindUi() {
  $("#btn-new-point")?.addEventListener("click", () => startNewPointOnMap());
  $("#btn-cancel-map")?.addEventListener("click", () => {
    editPointId = null;
    mapSavedCenter = null;
    updateMapRecenterButton();
    goBackOrList();
  });
  $("#map-search-btn")?.addEventListener("click", () => runMapSearch());
  $("#map-search-input")?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      runMapSearch();
    }
  });
  $("#btn-map-recenter-saved")?.addEventListener("click", () => recenterMapToSaved());
  $("#btn-detail-map-recenter")?.addEventListener("click", () => recenterDetailMapToPoint());
  bindMapSearchHintDialog();
  bindMapSearchResultsScroll();
  $("#btn-save-point")?.addEventListener("click", () => {
    savePointFromMap().catch(() => {});
  });
  $("#point-save-form")?.addEventListener("submit", (e) => {
    e.preventDefault();
    savePointFromMap().catch(() => {});
  });
  $("#point-name-input")?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      savePointFromMap();
    }
  });
  $("#btn-back-list")?.addEventListener("click", goToPointList);
  $("#btn-back-detail-top")?.addEventListener("click", goToPointList);
  $("#btn-share-point")?.addEventListener("click", () => {
    shareActivePointLink().catch(() => {});
  });
  $("#btn-delete-point")?.addEventListener("click", deleteActivePoint);
  $("#btn-edit-point")?.addEventListener("click", () => {
    if (!activePointId) return;
    editPointId = activePointId;
    startMapView();
  });
  bindDetailNavUi();
  bindDetailDataFoldUi();
}

/** UI용 주소 꼬리말(핀 근처 도로명 등) — 카카오·티맵 검색·저장 시 제거 */
function scrubAddressAnnotationSuffixes(text) {
  let line = String(text || "").trim();
  if (!line) return line;
  const suffixes = [
    /\s*\(핀\s*근처\s*도로명(?:\s*,\s*약\s*\d+\s*m)?\)\s*$/iu,
    /\s*\(대략\s*위치\s*[—–-]\s*도로명은\s*검색으로\s*맞춰\s*주세요\)\s*$/u,
  ];
  let prev = "";
  while (prev !== line) {
    prev = line;
    for (const re of suffixes) line = line.replace(re, "").trim();
  }
  return line;
}

function navSearchLabel(point) {
  const name = String(point.name || "").trim();
  const addr = scrubAddressAnnotationSuffixes(point.address);
  const coord = `${Number(point.lat).toFixed(5)}, ${Number(point.lon).toFixed(5)}`;
  if (name && addr && !addr.includes(name)) return `${name} · ${addr}`;
  if (name) return name;
  if (addr) return addr;
  return coord;
}

/**
 * @param {number} lat1
 * @param {number} lon1
 * @param {number} lat2
 * @param {number} lon2
 */
function haversineMeters(lat1, lon1, lat2, lon2) {
  const r = 6371000;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLon / 2) ** 2;
  return 2 * r * Math.asin(Math.sqrt(a));
}

/** @param {SeaPoint} point */
function pointNavTarget(point) {
  return {
    lat: Number(point.lat),
    lon: Number(point.lon),
    label: navSearchLabel(point),
  };
}

/** @param {{ lat: number, lon: number, label: string }} target */
function navTargetLabel(target) {
  const label = String(target.label || "").trim();
  return label.length > 80 ? `${label.slice(0, 77)}…` : label;
}

const TMAP_PLAY_STORE =
  "https://play.google.com/store/apps/details?id=com.skt.tmap.ku&hl=ko";
const TMAP_APP_STORE = "https://apps.apple.com/app/id431589174";

function isAndroidUa() {
  return /Android/i.test(navigator.userAgent || "");
}

function isIosUa() {
  return /iPhone|iPad|iPod/i.test(navigator.userAgent || "");
}

function isPcUa() {
  return !isAndroidUa() && !isIosUa();
}

/**
 * iOS: 버튼 탭(사용자 제스처) 안에서 스킴을 직접 열어야 티맵이 실행됩니다.
 * hidden iframe은 설치된 앱도 띄우지 못해 항상 스토어로만 가는 경우가 많습니다.
 * 미설치 시에는 잠깐 «유효하지 않은 주소» 알림이 뜰 수 있고, 이후 스토어로 이동합니다.
 */
function openIosCustomScheme(schemeUrl, fallbackUrl, timeoutMs = 2500) {
  let opened = false;
  const markOpened = () => {
    opened = true;
  };
  window.addEventListener("pagehide", markOpened, { once: true });
  window.addEventListener("blur", markOpened, { once: true });
  document.addEventListener(
    "visibilitychange",
    () => {
      if (document.visibilityState === "hidden") markOpened();
    },
    { once: true }
  );

  window.location.assign(schemeUrl);

  window.setTimeout(() => {
    if (
      !opened &&
      document.visibilityState === "visible" &&
      document.hasFocus()
    ) {
      window.location.assign(fallbackUrl);
    }
  }, timeoutMs);
}

/** @param {{ lat: number, lon: number, label: string }} target */
function tmapIosRouteScheme(target) {
  const name = encodeURIComponent(navTargetLabel(target));
  const x = Number(target.lon);
  const y = Number(target.lat);
  return `tmap://route?rGoName=${name}&rGoX=${x}&rGoY=${y}`;
}

/** Android Chrome — 설치 시 앱, 미설치 시 Play 스토어 */
function tmapAndroidIntentUrl(target) {
  const name = encodeURIComponent(navTargetLabel(target));
  const x = Number(target.lon);
  const y = Number(target.lat);
  const routeQuery = `referrer=com.skt.Tmap&goalx=${x}&goaly=${y}&goalname=${name}&reqCoordType=WGS84&resCoordType=WGS84`;
  const fallback = encodeURIComponent(TMAP_PLAY_STORE);
  return `intent://route?${routeQuery}#Intent;scheme=tmap;package=com.skt.tmap.ku;S.browser_fallback_url=${fallback};end`;
}

/** @param {{ lat: number, lon: number, label: string }} target */
function openTmapNavigation(target) {
  if (isAndroidUa()) {
    window.location.assign(tmapAndroidIntentUrl(target));
    return;
  }
  if (isIosUa()) {
    openIosCustomScheme(tmapIosRouteScheme(target), TMAP_APP_STORE);
    return;
  }
  window.open(TMAP_PLAY_STORE, "_blank", "noopener,noreferrer");
  setStatus("PC에서는 Play 스토어 또는 카카오맵을 이용해 주세요.");
}

/** @param {{ lat: number, lon: number, label: string }} target */
function kakaoMapHref(target) {
  const name = encodeURIComponent(String(target.label || "목적지").trim() || "목적지");
  return `https://map.kakao.com/link/to/${name},${target.lat},${target.lon}`;
}

/**
 * @param {{ lat: number, lon: number }} parking
 */
function parkingListItemKey(parking) {
  return `${Number(parking.lat).toFixed(5)},${Number(parking.lon).toFixed(5)}`;
}

function clearParkingListActiveState() {
  document.querySelectorAll(".detail-parking-item--active").forEach((el) => {
    el.classList.remove("detail-parking-item--active");
  });
}

/** @param {SeaPoint} point */
function renderDetailNav(point) {
  const target = pointNavTarget(point);
  const kakao = $("#detail-nav-kakao");
  if (kakao) kakao.href = kakaoMapHref(target);
  $("#detail-parking-nearby")?.removeAttribute("hidden");
  loadNearbyParkingLots(point);
}

/** @param {SeaPoint} point */
async function loadNearbyParkingLots(point) {
  const panel = $("#detail-parking-nearby");
  const status = $("#detail-parking-nearby-status");
  const list = $("#detail-parking-nearby-list");
  if (!panel || !status || !list) return;

  const gen = ++navParkingLoadGen;
  detailPanelReady.nav = false;
  status.textContent = "근처 주차장을 찾는 중…";
  list.replaceChildren();

  try {
    const qs = new URLSearchParams({
      lat: String(point.lat),
      lon: String(point.lon),
      radius: "500",
      limit: "5",
    });
    const res = await fetch(`/api/parking?${qs}`);
    const data = await res.json().catch(() => ({}));
    if (gen !== navParkingLoadGen) return;

    const results = Array.isArray(data.results) ? data.results : [];
    if (!results.length) {
      status.textContent =
        data.hint ||
        "500m 안에 검색되는 주차장이 없습니다. 가까운 공터·도로 끝은 포인트 가는길 네비로 확인해 주세요.";
      setDetailSummaryBadge("nav-badge", "500m 주차장 없음");
      markDetailPanelReady("detail-fold-nav");
      return;
    }

    setDetailSummaryBadge("nav-badge", `500m 주차장 ${results.length}곳`);

    status.textContent = "차는 주차장 네비로, 도보는 «도보 경로 지도에 보기»로 확인하세요.";
    list.replaceChildren(
      ...results.map((item) => {
        const li = document.createElement("li");
        li.className = "detail-parking-item";
        li.dataset.parkingKey = parkingListItemKey(item);
        const title = document.createElement("p");
        title.className = "detail-parking-item-title";
        title.textContent = item.title || "주차장";
        const meta = document.createElement("p");
        meta.className = "detail-parking-item-meta";
        const distM = Number.isFinite(item.distanceM)
          ? item.distanceM
          : Math.round(haversineMeters(point.lat, point.lon, item.lat, item.lon));
        const walkMin = Number.isFinite(item.walkMin) ? item.walkMin : Math.max(1, Math.ceil(distM / 70));
        const addr = String(item.address || "").trim();
        meta.textContent = [
          `포인트까지 약 ${distM}m · 도보 약 ${walkMin}분`,
          addr ? addr : "",
        ]
          .filter(Boolean)
          .join(" — ");

        const parkingTarget = {
          lat: item.lat,
          lon: item.lon,
          label: item.title || "주차장",
        };

        const actions = document.createElement("div");
        actions.className = "detail-parking-item-actions";

        const kakaoBtn = document.createElement("a");
        kakaoBtn.className = "big-btn secondary detail-parking-item-kakao";
        kakaoBtn.textContent = "주차장 카카오맵";
        kakaoBtn.href = kakaoMapHref(parkingTarget);
        kakaoBtn.target = "_blank";
        kakaoBtn.rel = "noopener noreferrer";

        const tmapBtn = document.createElement("button");
        tmapBtn.type = "button";
        tmapBtn.className = "big-btn primary detail-parking-item-tmap";
        tmapBtn.textContent = "주차장 T map";
        tmapBtn.addEventListener("click", () => openTmapNavigation(parkingTarget));

        const walkBtn = document.createElement("button");
        walkBtn.type = "button";
        walkBtn.className = "big-btn ghost detail-parking-walk-btn";
        walkBtn.textContent = "도보 경로 지도에 보기";
        walkBtn.addEventListener("click", () => {
          showWalkRouteFromParking(point, item, { walkBtn, listItem: li }).catch(() => {
            setDetailNearbyStatus("도보 경로를 불러오지 못했습니다.");
          });
        });

        actions.append(kakaoBtn, tmapBtn, walkBtn);

        li.append(title, meta, actions);
        return li;
      })
    );
    markDetailPanelReady("detail-fold-nav");
  } catch {
    if (gen !== navParkingLoadGen) return;
    status.textContent = "주차장 검색에 실패했습니다. 잠시 후 다시 열어 주세요.";
    markDetailPanelReady("detail-fold-nav");
  }
}

function clearDetailWalkRouteOverlay() {
  detailWalkParkingDot?.remove();
  detailWalkRouteLine?.remove();
  detailWalkParkingDot = null;
  detailWalkRouteLine = null;
  detailWalkFitBounds = null;
  clearParkingListActiveState();
  const mapLabel = $(".detail-map-label");
  if (mapLabel) mapLabel.textContent = "저장된 포인트 위치";
}

/**
 * @param {SeaPoint} point
 * @param {{ title?: string, lat: number, lon: number }} parking
 * @param {{ walkBtn?: HTMLButtonElement, listItem?: HTMLElement }} [ui]
 */
async function showWalkRouteFromParking(point, parking, ui = {}) {
  const { walkBtn, listItem } = ui;
  const prevWalkLabel = walkBtn?.textContent;
  walkBtn?.setAttribute("disabled", "");
  walkBtn?.setAttribute("aria-busy", "true");
  if (walkBtn) walkBtn.textContent = "경로 불러오는 중…";

  try {
    const qs = new URLSearchParams({
      fromLat: String(parking.lat),
      fromLon: String(parking.lon),
      toLat: String(point.lat),
      toLon: String(point.lon),
    });
    const res = await fetch(`/api/walk-route?${qs}`);
    const data = await res.json().catch(() => ({}));
    const line = Array.isArray(data.line) ? data.line : [];
    if (!line.length) {
      setDetailNearbyStatus("도보 경로를 표시할 수 없습니다.");
      return;
    }

    if (!detailMap) {
      initDetailMap(point);
    } else {
      clearDetailWalkRouteOverlay();
    }

    const isStraight = data.mode === "straight" || data.provider === "fallback";
    const parkingName = String(parking.title || "주차장").trim();

    clearParkingListActiveState();
    listItem?.classList.add("detail-parking-item--active");

    const mapLabel = $(".detail-map-label");
    if (mapLabel) mapLabel.textContent = "주차 → 포인트 도보 경로";

    detailWalkParkingDot = L.circleMarker([parking.lat, parking.lon], {
      radius: 9,
      color: "#1d6fb8",
      weight: 2,
      fillColor: "#4da3ff",
      fillOpacity: 0.95,
    }).addTo(detailMap);
    detailWalkParkingDot.bindPopup(`주차 · ${escapeHtml(parkingName)}`);

    const style = isStraight
      ? { color: "#c45c26", weight: 4, opacity: 0.85, dashArray: "8, 10" }
      : { color: "#1a8a4a", weight: 5, opacity: 0.9 };

    detailWalkRouteLine = L.polyline(line, style).addTo(detailMap);

    try {
      const bounds = L.latLngBounds(line);
      bounds.extend([point.lat, point.lon]);
      bounds.extend([parking.lat, parking.lon]);
      detailWalkFitBounds = [
        [bounds.getSouth(), bounds.getWest()],
        [bounds.getNorth(), bounds.getEast()],
      ];
      detailMap.fitBounds(bounds.pad(0.15), { maxZoom: MAP_TILE_MAX_ZOOM });
    } catch {
      detailWalkFitBounds = null;
      detailMap.setView([point.lat, point.lon], MAP_DEFAULT_ZOOM);
    }

    requestAnimationFrame(() => {
      detailMap?.invalidateSize();
      $("#detail-map-container")?.scrollIntoView({ behavior: "smooth", block: "center" });
    });
  } finally {
    walkBtn?.removeAttribute("disabled");
    walkBtn?.removeAttribute("aria-busy");
    if (walkBtn && prevWalkLabel) walkBtn.textContent = prevWalkLabel;
  }
}

async function copyNavText(text, okMsg) {
  const value = String(text || "").trim();
  if (!value) {
    setStatus("복사할 내용이 없습니다.");
    return;
  }
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(value);
    } else {
      const ta = document.createElement("textarea");
      ta.value = value;
      ta.setAttribute("readonly", "");
      ta.style.position = "fixed";
      ta.style.left = "-9999px";
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      ta.remove();
    }
    setStatus(okMsg);
  } catch {
    setStatus("복사에 실패했습니다. 길게 눌러 직접 복사해 주세요.");
  }
}

function bindDetailNavUi() {
  $("#detail-nav-tmap")?.addEventListener("click", () => {
    const point = getDetailPoint();
    if (!point) return;
    openTmapNavigation(pointNavTarget(point));
  });

  const navFold = $("#detail-fold-nav");
  navFold?.addEventListener("toggle", () => {
    if (!navFold.open) return;
    const point = getDetailPoint();
    if (point) loadNearbyParkingLots(point);
  });
}

function resetDetailPanelReady() {
  detailPanelReady = {
    tideRef: false,
    tide: false,
    weather: false,
    species: false,
    nav: false,
  };
}

/** @param {string} foldId */
function isDetailFoldLoading(foldId) {
  switch (foldId) {
    case "detail-fold-tide-ref":
      return !detailPanelReady.tideRef;
    case "detail-fold-tide":
      return !detailPanelReady.tide;
    case "detail-fold-weather":
      return !detailPanelReady.weather;
    case "detail-fold-fishing-species":
      return !detailPanelReady.species;
    case "detail-fold-nav":
      return !detailPanelReady.nav;
    default:
      return false;
  }
}

/** @param {string} foldId */
function markDetailPanelReady(foldId) {
  switch (foldId) {
    case "detail-fold-tide-ref":
      detailPanelReady.tideRef = true;
      break;
    case "detail-fold-tide":
      detailPanelReady.tide = true;
      break;
    case "detail-fold-weather":
      detailPanelReady.weather = true;
      break;
    case "detail-fold-fishing-species":
      detailPanelReady.species = true;
      break;
    case "detail-fold-nav":
      detailPanelReady.nav = true;
      break;
    default:
      return;
  }
  syncDetailDataBusyOverlay();
}

function syncDetailDataBusyOverlay() {
  if (!detailDataBusyFoldId) return;
  if (!isDetailFoldLoading(detailDataBusyFoldId)) {
    hideDetailDataBusy();
  }
}

/** @param {string} foldId */
function showDetailDataBusy(foldId) {
  const overlay = $("#detail-data-busy");
  const text = $("#detail-data-busy-text");
  if (!overlay || !text) return;
  detailDataBusyFoldId = foldId;
  text.textContent = DETAIL_FOLD_BUSY_LABELS[foldId] || "불러오는 중…";
  overlay.removeAttribute("hidden");
}

function hideDetailDataBusy() {
  detailDataBusyFoldId = null;
  $("#detail-data-busy")?.setAttribute("hidden", "");
}

function bindDetailDataFoldUi() {
  document.querySelectorAll(".detail-data-fold").forEach((fold) => {
    fold.addEventListener("toggle", () => {
      const el = /** @type {HTMLDetailsElement} */ (fold);
      const foldId = el.id;
      if (!foldId) return;
      if (!el.open) {
        if (detailDataBusyFoldId === foldId) hideDetailDataBusy();
        return;
      }
      if (isDetailFoldLoading(foldId)) {
        showDetailDataBusy(foldId);
      }
    });
  });
}

function collapseListPanelDetails() {
  document.querySelectorAll("#view-list details[open]").forEach((el) => {
    el.open = false;
  });
}

function collapseDetailPointManage() {
  const el = $("#detail-point-manage");
  if (el) el.open = false;
}

/** 상세 화면 진입·포인트 전환 시 데이터 접이 영역은 모두 접음 */
function resetDetailDataFolds() {
  const tideRef = $("#detail-fold-tide-ref");
  const tide = $("#detail-fold-tide");
  const weather = $("#detail-fold-weather");
  const species = $("#detail-fold-fishing-species");
  const nav = $("#detail-fold-nav");
  if (tideRef) tideRef.open = false;
  if (tide) tide.open = false;
  if (weather) weather.open = false;
  if (species) species.open = false;
  if (nav) nav.open = false;
}

function setAppTitleVisible(visible) {
  document.body.classList.toggle("sea-hide-app-title", !visible);
  const lede = $("#app-lede");
  if (!lede) return;
  if (!visible) lede.hidden = true;
  else syncHomeIntro();
}

/** @param {import("./sea-routes.js").SeaRoute} route */
function commitSeaRoute(route, { replace = false } = {}) {
  if (!seaRouteSync) return;
  const hash = seaRouteHash(route);
  const url = `${location.pathname}${location.search}${hash}`;
  if (!replace && location.hash === hash) return;
  if (replace) {
    history.replaceState({ seaRoute: route }, "", url);
  } else {
    history.pushState({ seaRoute: route }, "", url);
  }
}

function bindSeaHistory() {
  window.addEventListener("popstate", () => {
    seaRouteSync = false;
    navigateSeaRoute(parseSeaRoute(), { skipRoute: true });
    seaRouteSync = true;
  });
}

function goBackOrList() {
  if (location.hash && location.hash !== "#/") {
    history.back();
    return;
  }
  editPointId = null;
  showListView({ replaceRoute: true });
}

function goToPointList() {
  editPointId = null;
  showListView({ replaceRoute: true });
}

/** @param {import("./sea-routes.js").SeaRoute} route */
function navigateSeaRoute(route, { skipRoute = false } = {}) {
  switch (route.view) {
    case "list":
      showListView({ skipRoute, replaceRoute: true });
      break;
  case "point": {
      const p = seaPoints.find((x) => x.id === route.id);
      if (p) showDetailView(route.id, { skipRoute });
      else {
        showListView({ skipRoute, replaceRoute: true });
        setStatus("저장된 포인트를 찾을 수 없습니다.");
      }
      break;
    }
    case "spot": {
      const p = spotPointFromParams(route.params);
      if (p) showDetailView(p, { skipRoute });
      else {
        showListView({ skipRoute, replaceRoute: true });
        setStatus("공유 링크가 올바르지 않습니다.");
      }
      break;
    }
    case "map-new":
      editPointId = null;
      mapSavedCenter = null;
      updateMapRecenterButton();
      startNewPointOnMap({ skipRoute, skipGeo: false });
      break;
    case "map-edit":
      editPointId = route.id;
      startMapView({ skipRoute });
      break;
    case "app-share":
      showAppShareView({ skipRoute });
      break;
    default:
      showListView({ skipRoute, replaceRoute: true });
  }
}

function getDetailPoint() {
  if (ephemeralDetailPoint) return ephemeralDetailPoint;
  if (!activePointId) return null;
  return seaPoints.find((p) => p.id === activePointId) || null;
}

function isSeaLinkShareView() {
  if (ephemeralDetailPoint) return true;
  const route = parseSeaRoute();
  return route.view === "spot";
}

function syncDetailActionButtons(point) {
  const ephemeral = Boolean(point?._ephemeral) || isSeaLinkShareView();
  document.body.classList.toggle("sea-link-share-page", ephemeral);
  $("#view-detail")?.classList.toggle("detail-readonly", ephemeral);
  $("#btn-delete-point")?.toggleAttribute("hidden", ephemeral);
  $("#btn-edit-point")?.toggleAttribute("hidden", ephemeral);
  $("#btn-back-list")?.toggleAttribute("hidden", ephemeral);
  $("#btn-back-detail-top")?.toggleAttribute("hidden", ephemeral);
  const shareBtn = $("#btn-share-point");
  if (shareBtn) shareBtn.hidden = !point || ephemeral;
  const manage = $("#detail-point-manage");
  if (manage) manage.hidden = ephemeral;
}

async function shareActivePointLink() {
  const point = getDetailPoint();
  if (!point || point._ephemeral) return;
  const url = buildSharedSpotUrl(point, getAppPublicShareUrl());
  const title = `물때첩 — ${point.name}`;
  const text = `${point.name} 물때·날씨 보기`;
  try {
    if (navigator.share) {
      await navigator.share({ title, text, url });
      return;
    }
  } catch (err) {
    if (err?.name === "AbortError") return;
  }
  await copyNavText(url, "포인트 링크를 복사했습니다. 카톡 등에 붙여 넣으세요.");
}

/** 목록·상세는 같은 document 스크롤 — 화면 전환 시 맨 위로 */
function scrollSeaMainToTop() {
  if (document.body.classList.contains("sea-modal-scroll-lock")) {
    return;
  }
  window.scrollTo(0, 0);
}

function showListView(opts = {}) {
  const fromSubView =
    Boolean($("#view-detail") && !$("#view-detail").hasAttribute("hidden")) ||
    Boolean($("#view-app-share") && !$("#view-app-share").hasAttribute("hidden"));

  hideDetailDataBusy();
  collapseDetailPointManage();
  destroyAllMaps();
  activePointId = null;
  ephemeralDetailPoint = null;
  document.body.classList.remove("sea-link-share-page");
  $("#view-detail")?.classList.remove("detail-readonly");
  setAppTitleVisible(true);
  $("#view-list")?.removeAttribute("hidden");
  $("#view-map")?.setAttribute("hidden", "");
  $("#view-detail")?.setAttribute("hidden", "");
  $("#view-app-share")?.setAttribute("hidden", "");
  $("#app-home-divider")?.setAttribute("hidden", "");
  renderPointList();
  if (!opts.skipRoute) {
    commitSeaRoute({ view: "list" }, { replace: Boolean(opts.replaceRoute) });
  }
  if (fromSubView) scrollSeaMainToTop();
  setStatus("");
}

function showMapView(opts = {}) {
  collapseDetailPointManage();
  destroyDetailMap();
  setAppTitleVisible(false);
  $("#view-list")?.setAttribute("hidden", "");
  $("#view-map")?.removeAttribute("hidden");
  $("#view-detail")?.setAttribute("hidden", "");
  $("#view-app-share")?.setAttribute("hidden", "");
  requestAnimationFrame(() => initMapIfNeeded());
  if (!opts.skipRoute) {
    if (editPointId) commitSeaRoute({ view: "map-edit", id: editPointId });
    else commitSeaRoute({ view: "map-new" });
  }
}

/**
 * @param {string | SeaPoint} pointId
 */
function showDetailView(pointId, opts = {}) {
  const enteringFromList = Boolean($("#view-list") && !$("#view-list").hasAttribute("hidden"));

  collapseDetailPointManage();
  resetDetailDataFolds();
  ephemeralDetailPoint = null;
  /** @type {SeaPoint | undefined} */
  let point;
  if (typeof pointId === "object" && pointId) {
    point = pointId;
    if (point._ephemeral) {
      ephemeralDetailPoint = point;
      activePointId = null;
    } else {
      activePointId = point.id;
    }
  } else {
    activePointId = pointId;
    point = seaPoints.find((p) => p.id === pointId);
  }
  setAppTitleVisible(false);
  destroyMap();
  if (!point) {
    showListView({ replaceRoute: true });
    return;
  }
  $("#view-list")?.setAttribute("hidden", "");
  $("#view-map")?.setAttribute("hidden", "");
  $("#view-app-share")?.setAttribute("hidden", "");
  $("#view-detail")?.removeAttribute("hidden");
  $("#detail-point-name").textContent = point.name;
  const addrEl = $("#detail-address");
  if (addrEl) {
    const initial = point.address?.trim();
    addrEl.textContent =
      initial && !looksLikeCoordinateAddress(initial)
        ? initial
        : pointNeedsRoadAddressResolve(point.address)
          ? "주소 확인 중…"
          : initial || `${point.lat.toFixed(5)}, ${point.lon.toFixed(5)}`;
  }
  if (point._ephemeral) {
    void fetchGeocode({ lat: point.lat, lon: point.lon })
      .then((data) => {
        if (!addrEl) return;
        const line = pickRoadFirstAddressLine(data, point.lat, point.lon);
        addrEl.textContent = looksLikeCoordinateAddress(line)
          ? point.address?.trim() || line
          : line;
      })
      .catch(() => {
        if (addrEl) {
          addrEl.textContent =
            point.address?.trim() || `${point.lat.toFixed(5)}, ${point.lon.toFixed(5)}`;
        }
      });
  } else if (point.id && pointNeedsRoadAddressResolve(point.address)) {
    void refreshPointRoadAddress(point.id, { persist: true });
  }
  syncDetailActionButtons(point);
  renderDetailNav(point);
  requestAnimationFrame(() => initDetailMap(point));
  loadDetailData(point);
  if (!opts.skipRoute) {
    const replaceRoute = Boolean(opts.replaceRoute);
    if (ephemeralDetailPoint) {
      const q = new URLSearchParams();
      q.set("lat", String(Number(point.lat).toFixed(5)));
      q.set("lon", String(Number(point.lon).toFixed(5)));
      q.set("n", point.name);
      if (point.address) q.set("a", point.address);
      commitSeaRoute({ view: "spot", params: q }, { replace: replaceRoute });
    } else if (activePointId) {
      commitSeaRoute({ view: "point", id: activePointId }, { replace: replaceRoute });
    }
  }
  if (enteringFromList) scrollSeaMainToTop();
}

function syncHomeIntro() {
  const lede = $("#app-lede");
  if (lede) lede.hidden = seaPoints.length > 0;
}

function shiftPointOrder(pointId, delta) {
  const from = seaPoints.findIndex((p) => p.id === pointId);
  const to = from + delta;
  if (from < 0 || to < 0 || to >= seaPoints.length) return;
  const next = [...seaPoints];
  [next[from], next[to]] = [next[to], next[from]];
  seaPoints = next;
  saveState({ listOrderChanged: true });
  renderPointList();
}

function renderPointList() {
  const empty = $("#point-empty");
  const list = $("#point-list");
  if (!empty || !list) return;

  syncHomeIntro();

  if (seaPoints.length === 0) {
    empty.hidden = false;
    list.hidden = true;
    list.replaceChildren();
    return;
  }

  const showOrder = seaPoints.length > 1;
  const lastIndex = seaPoints.length - 1;

  empty.hidden = true;
  list.hidden = false;
  list.replaceChildren(
    ...seaPoints.map((p, index) => {
      const li = document.createElement("li");
      li.className = "point-list-item";
      li.dataset.pointId = p.id;

      const card = document.createElement("div");
      card.className = "point-list-card";

      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "point-list-btn";
      btn.innerHTML = `<strong>${escapeHtml(p.name)}</strong><span>${escapeHtml(p.address)}</span>`;
      btn.addEventListener("click", () => showDetailView(p.id));
      card.append(btn);

      if (showOrder) {
        const order = document.createElement("div");
        order.className = "point-list-order";

        const up = document.createElement("button");
        up.type = "button";
        up.className = "point-list-order-btn";
        up.setAttribute("aria-label", `${p.name} 목록에서 위로`);
        up.textContent = "▲";
        up.disabled = index === 0;
        up.addEventListener("click", (e) => {
          e.stopPropagation();
          shiftPointOrder(p.id, -1);
        });

        const down = document.createElement("button");
        down.type = "button";
        down.className = "point-list-order-btn";
        down.setAttribute("aria-label", `${p.name} 목록에서 아래로`);
        down.textContent = "▼";
        down.disabled = index === lastIndex;
        down.addEventListener("click", (e) => {
          e.stopPropagation();
          shiftPointOrder(p.id, 1);
        });

        order.append(up, down);
        card.append(order);
      }

      li.append(card);
      return li;
    })
  );
}

function mapSearchResultsPanel() {
  return $("#map-search-results-panel");
}

function setMapSearchResultsVisible(visible) {
  const panel = mapSearchResultsPanel();
  if (!panel) return;
  if (visible) panel.removeAttribute("hidden");
  else {
    panel.setAttribute("hidden", "");
    panel.classList.remove("map-search-results-panel--scrollable", "map-search-results-panel--at-end");
  }
}

function syncMapSearchResultsChrome() {
  const list = $("#map-search-results");
  const panel = mapSearchResultsPanel();
  const summary = $("#map-search-results-summary");
  if (!list || !panel) return;
  const count = list.childElementCount;
  if (summary) {
    if (count === 0) summary.textContent = "";
    else {
      const scrollable = list.scrollHeight > list.clientHeight + 2;
      summary.textContent = scrollable
        ? `검색 결과 ${count}곳 · 목록을 아래로 밀어 더 보세요`
        : `검색 결과 ${count}곳`;
    }
  }
  const scrollable = count > 0 && list.scrollHeight > list.clientHeight + 2;
  panel.classList.toggle("map-search-results-panel--scrollable", scrollable);
  const atEnd = list.scrollHeight <= list.clientHeight + list.scrollTop + 6;
  panel.classList.toggle("map-search-results-panel--at-end", atEnd);
}

let mapSearchResultsScrollBound = false;

function bindMapSearchResultsScroll() {
  if (mapSearchResultsScrollBound) return;
  mapSearchResultsScrollBound = true;
  $("#map-search-results")?.addEventListener(
    "scroll",
    () => syncMapSearchResultsChrome(),
    { passive: true }
  );
}

function resetMapSearchUi() {
  const input = $("#map-search-input");
  if (input) input.value = "";
  const resultsEl = $("#map-search-results");
  resultsEl?.replaceChildren();
  const summary = $("#map-search-results-summary");
  if (summary) summary.textContent = "";
  setMapSearchResultsVisible(false);
}

function startNewPointOnMap(opts = {}) {
  editPointId = null;
  mapSavedCenter = null;
  updateMapRecenterButton();
  const nameInput = $("#point-name-input");
  if (nameInput) {
    nameInput.value = "";
    nameInput.placeholder = POINT_NAME_PLACEHOLDER;
  }
  resetMapSearchUi();
  startMapView(opts);
  if (opts.skipGeo) return;
  if (!navigator.geolocation) return;
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      mapCenter = { lat: pos.coords.latitude, lon: pos.coords.longitude };
      if (map) {
        map.setView([mapCenter.lat, mapCenter.lon], MAP_DEFAULT_ZOOM);
        refreshCenterAddress();
      }
    },
    () => {},
    { enableHighAccuracy: false, timeout: 10_000, maximumAge: 600_000 }
  );
}

function startMapView(opts = {}) {
  showMapView(opts);
  if (editPointId) {
    const p = seaPoints.find((x) => x.id === editPointId);
    if (p) {
      mapCenter = { lat: p.lat, lon: p.lon };
      mapSavedCenter = { lat: p.lat, lon: p.lon };
      $("#point-name-input").value = p.name;
    }
  } else {
    mapSavedCenter = null;
  }
  updateMapRecenterButton();
  if (map) {
    map.setView([mapCenter.lat, mapCenter.lon], MAP_DEFAULT_ZOOM);
    refreshCenterAddress();
  }
}

function updateMapRecenterButton() {
  const btn = $("#btn-map-recenter-saved");
  if (!btn) return;
  if (mapSavedCenter && Number.isFinite(mapSavedCenter.lat)) {
    btn.removeAttribute("hidden");
  } else {
    btn.setAttribute("hidden", "");
  }
}

function recenterMapToSaved() {
  if (!mapSavedCenter || !map) return;
  mapCenter = { lat: mapSavedCenter.lat, lon: mapSavedCenter.lon };
  map.setView([mapSavedCenter.lat, mapSavedCenter.lon], MAP_DEFAULT_ZOOM);
  refreshCenterAddress();
  setMapSearchResultsVisible(false);
}

function recenterDetailMapToPoint() {
  const point = getDetailPoint();
  if (!point || !detailMap) return;
  if (detailWalkFitBounds) {
    try {
      const b = L.latLngBounds(detailWalkFitBounds);
      detailMap.fitBounds(b.pad(0.12), { maxZoom: MAP_TILE_MAX_ZOOM });
      return;
    } catch {
      /* fall through */
    }
  }
  detailMap.setView([point.lat, point.lon], MAP_DEFAULT_ZOOM);
  detailMapMarker?.setLatLng([point.lat, point.lon]);
  detailMapMarker?.openPopup();
}

function yieldForMapSearchUi() {
  return new Promise((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(resolve));
  });
}

function setMapSearchBusy(busy) {
  mapSearchInFlight = busy;
  const overlay = $("#map-search-busy");
  const overlayText = $("#map-search-busy-text");
  const btn = $("#map-search-btn");
  const input = $("#map-search-input");
  const row = document.querySelector(".map-search-row");
  if (overlay) {
    if (busy) {
      if (overlayText) overlayText.textContent = "주소 검색 중…";
      overlay.removeAttribute("hidden");
    } else {
      overlay.setAttribute("hidden", "");
    }
  }
  if (btn) btn.disabled = busy;
  if (input) input.setAttribute("aria-busy", busy ? "true" : "false");
  row?.setAttribute("aria-busy", busy ? "true" : "false");
}

function initMapIfNeeded() {
  const el = $("#map-container");
  if (!el || map) {
    map?.invalidateSize();
    return;
  }
  map = L.map(el, { zoomControl: true, attributionControl: true }).setView(
    [mapCenter.lat, mapCenter.lon],
    MAP_DEFAULT_ZOOM
  );
  L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: MAP_TILE_MAX_ZOOM,
    attribution: "&copy; OpenStreetMap"
  }).addTo(map);

  map.on("moveend", () => {
    const c = map.getCenter();
    mapCenter = { lat: c.lat, lon: c.lng };
    scheduleAddressLookup();
  });

  refreshCenterAddress();
}

function destroyMap() {
  if (map) {
    map.remove();
    map = null;
  }
}

function destroyDetailMap() {
  clearDetailWalkRouteOverlay();
  if (detailMap) {
    detailMap.remove();
    detailMap = null;
    detailMapMarker = null;
  }
}

function destroyAllMaps() {
  destroyMap();
  destroyDetailMap();
}

function initDetailMap(point) {
  const el = $("#detail-map-container");
  if (!el) return;
  clearDetailWalkRouteOverlay();
  destroyDetailMap();
  detailMap = L.map(el, {
    zoomControl: true,
    attributionControl: true,
    scrollWheelZoom: true
  }).setView([point.lat, point.lon], MAP_DEFAULT_ZOOM);
  L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: MAP_TILE_MAX_ZOOM,
    attribution: "&copy; OpenStreetMap"
  }).addTo(detailMap);
  detailMapMarker = L.marker([point.lat, point.lon]).addTo(detailMap);
  detailMapMarker.bindPopup(escapeHtml(point.name)).openPopup();
  requestAnimationFrame(() => detailMap?.invalidateSize());
}

function scheduleAddressLookup() {
  clearTimeout(addressDebounce);
  addressDebounce = setTimeout(refreshCenterAddress, 400);
}

function looksLikeCoordinateAddress(text) {
  const t = String(text || "").trim();
  if (!t || t === "주소 확인 중…") return true;
  return /^-?\d+\.\d+\s*,\s*-?\d+\.\d+$/.test(t.replace(/\s/g, " "));
}

/** @param {Record<string, unknown>} data @param {number} lat @param {number} lon */
function pinMapCenterAddress(lat, lon, text) {
  const line = String(text || "").trim();
  if (!line || looksLikeCoordinateAddress(line)) return;
  mapPinnedCenterAddress = { lat, lon, text: line };
}

function pinnedMapCenterAddressFor(lat, lon) {
  const pin = mapPinnedCenterAddress;
  if (!pin) return null;
  if (Math.abs(lat - pin.lat) > MAP_PIN_ADDR_EPS || Math.abs(lon - pin.lon) > MAP_PIN_ADDR_EPS) {
    mapPinnedCenterAddress = null;
    return null;
  }
  return pin.text;
}

function pickRoadFirstAddressLine(data, lat, lon) {
  const road = String(data?.roadAddress ?? "").trim();
  if (road) return road;
  const line = String(data?.address ?? "").trim();
  if (line && !looksLikeCoordinateAddress(line)) {
    if (data?.provider === "nominatim") {
      return `${line} (대략 위치 — 도로명은 검색으로 맞춰 주세요)`;
    }
    return line;
  }
  const land = String(data?.landAddress ?? "").trim();
  if (land) return land;
  return `${Number(lat).toFixed(5)}, ${Number(lon).toFixed(5)}`;
}

function pointNeedsRoadAddressResolve(address) {
  const line = String(address || "").trim();
  return !line || looksLikeCoordinateAddress(line);
}

async function resolveMapCenterAddressForSave() {
  const pinned = pinnedMapCenterAddressFor(mapCenter.lat, mapCenter.lon);
  if (pinned) return scrubAddressAnnotationSuffixes(pinned);
  const addrEl = $("#map-center-address");
  const pending = addrEl?.textContent?.trim() || "";
  if (pending && pending !== "주소 확인 중…" && !looksLikeCoordinateAddress(pending)) {
    return scrubAddressAnnotationSuffixes(pending);
  }
  try {
    const data = await fetchGeocode({ lat: mapCenter.lat, lon: mapCenter.lon });
    const line = pickRoadFirstAddressLine(data, mapCenter.lat, mapCenter.lon);
    applyMapCenterAddress(line);
    return scrubAddressAnnotationSuffixes(line);
  } catch {
    const fallback =
      pending && !looksLikeCoordinateAddress(pending)
        ? pending
        : `${mapCenter.lat.toFixed(5)}, ${mapCenter.lon.toFixed(5)}`;
    return scrubAddressAnnotationSuffixes(fallback);
  }
}

async function refreshPointRoadAddress(pointId, { persist = true } = {}) {
  const point = seaPoints.find((p) => p.id === pointId);
  if (!point || !pointNeedsRoadAddressResolve(point.address)) return;
  const addrEl = $("#detail-address");
  const showOnDetail = addrEl && (activePointId === pointId || editPointId === pointId);
  try {
    const data = await fetchGeocode({ lat: point.lat, lon: point.lon });
    const line = pickRoadFirstAddressLine(data, point.lat, point.lon);
    const stored = scrubAddressAnnotationSuffixes(line);
    const display = looksLikeCoordinateAddress(line)
      ? point.address?.trim() || line
      : line;
    if (showOnDetail) addrEl.textContent = display;
    if (persist && !looksLikeCoordinateAddress(stored) && stored !== point.address) {
      const idx = seaPoints.findIndex((p) => p.id === pointId);
      if (idx >= 0) {
        seaPoints[idx] = { ...seaPoints[idx], address: stored };
        saveState();
        renderPointList();
      }
    }
  } catch {
    if (showOnDetail) {
      addrEl.textContent =
        point.address?.trim() || `${point.lat.toFixed(5)}, ${point.lon.toFixed(5)}`;
    }
  }
}

async function refreshCenterAddress() {
  const addrEl = $("#map-center-address");
  const pinned = pinnedMapCenterAddressFor(mapCenter.lat, mapCenter.lon);
  if (pinned) {
    applyMapCenterAddress(pinned);
    return;
  }
  if (addrEl) addrEl.textContent = "주소 확인 중…";
  try {
    const data = await fetchGeocode({ lat: mapCenter.lat, lon: mapCenter.lon });
    if (!addrEl) return;
    addrEl.textContent = pickRoadFirstAddressLine(data, mapCenter.lat, mapCenter.lon);
  } catch {
    if (addrEl) addrEl.textContent = `${mapCenter.lat.toFixed(5)}, ${mapCenter.lon.toFixed(5)}`;
  }
}

function applyMapCenterAddress(text) {
  const addrEl = $("#map-center-address");
  if (addrEl && text) addrEl.textContent = text;
}

function setMapSearchHintMode(mode) {
  mapSearchHintMode = mode;
  const ok = $("#map-search-hint-ok");
  const title = $("#map-search-hint-title");
  if (mode === "point-save") {
    if (title) title.textContent = "포인트 저장";
    if (ok) ok.textContent = "확인";
    return;
  }
  if (title) title.textContent = "검색 결과 없음";
  if (ok) ok.textContent = "다시 검색";
}

function focusAfterMapSearchHintClose() {
  if (mapSearchHintMode === "point-save") {
    const input = $("#point-name-input");
    input?.focus();
    input?.select();
    setMapSearchHintMode("search");
    return;
  }
  const input = $("#map-search-input");
  if (input) {
    input.focus();
    const end = input.value.length;
    if (typeof input.setSelectionRange === "function") {
      input.setSelectionRange(end, end);
    }
  }
}

function bindMapSearchHintDialog() {
  if (mapSearchHintBound) return;
  mapSearchHintBound = true;
  const dialog = $("#map-search-hint-dialog");
  $("#map-search-hint-ok")?.addEventListener("click", () => {
    dialog?.close();
    focusAfterMapSearchHintClose();
  });
  dialog?.addEventListener("cancel", (e) => {
    e.preventDefault();
    dialog.close();
    focusAfterMapSearchHintClose();
  });
}

function mapSearchPrimaryLine(r) {
  const addr = String(r.address || "").trim();
  const title = String(r.title || "").trim();
  if (r.kind === "road_address" || !title) return addr || title || "장소";
  if (!addr) return title;
  const compactAddr = addr.replace(/\s+/g, "");
  const compactTitle = title.replace(/\s+/g, "");
  if (compactAddr.includes(compactTitle) && compactAddr.length > compactTitle.length + 2) {
    return addr;
  }
  return addr;
}

function mapSearchSecondaryLine(r) {
  const addr = String(r.address || "").trim();
  const title = String(r.title || "").trim();
  if (!title || r.kind === "road_address") return "";
  const primary = mapSearchPrimaryLine(r);
  if (primary === title || primary.includes(title)) return "";
  return title;
}

function selectMapSearchResult(r) {
  mapCenter = { lat: r.lat, lon: r.lon };
  map?.setView([r.lat, r.lon], MAP_DEFAULT_ZOOM);
  setMapSearchResultsVisible(false);
  const line = mapSearchPrimaryLine(r) || String(r.address || r.title || "").trim();
  pinMapCenterAddress(r.lat, r.lon, line);
  if (line) applyMapCenterAddress(line);
  else refreshCenterAddress();
}

function resolveMapSearchOrigin() {
  return new Promise((resolve) => {
    if (!navigator.geolocation) {
      resolve({ lat: mapCenter.lat, lon: mapCenter.lon });
      return;
    }
    const useMapCenter = () => resolve({ lat: mapCenter.lat, lon: mapCenter.lon });
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        mapCenter = { lat: pos.coords.latitude, lon: pos.coords.longitude };
        if (map) map.setView([mapCenter.lat, mapCenter.lon], map.getZoom() || MAP_DEFAULT_ZOOM);
        resolve(mapCenter);
      },
      () => useMapCenter(),
      { enableHighAccuracy: true, timeout: 5000, maximumAge: 120_000 }
    );
  });
}

function renderMapSearchResults(results) {
  const resultsEl = $("#map-search-results");
  if (!resultsEl) return;
  const usedKeys = new Set();
  const ordered = results;
  resultsEl.replaceChildren(
    ...ordered.map((r) => {
      const primary = mapSearchPrimaryLine(r);
      const secondary = mapSearchSecondaryLine(r);
      let key = `${primary}|${secondary}`;
      if (usedKeys.has(key)) {
        key = `${key}|${r.lat.toFixed(5)}`;
      }
      usedKeys.add(key);
      const li = document.createElement("li");
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "map-search-hit";
      const main = document.createElement("span");
      main.className = "map-search-hit-main";
      main.textContent = primary;
      btn.append(main);
      if (secondary) {
        const sub = document.createElement("span");
        sub.className = "map-search-hit-sub";
        sub.textContent = secondary;
        btn.append(sub);
      }
      btn.addEventListener("click", () => selectMapSearchResult(r));
      li.append(btn);
      return li;
    })
  );
}

function showMapSearchNoResultsDialog(query) {
  const dialog = $("#map-search-hint-dialog");
  const body = $("#map-search-hint-body");
  if (!dialog || !body) {
    setStatus("검색 결과가 없습니다. 다른 이름으로 다시 검색해 주세요.");
    return;
  }
  setMapSearchHintMode("search");
  body.textContent =
    `「${query}」에 대한 검색 결과가 없습니다.\n\n` +
    "이름·도로명·항구 이름을 조금 더 넣어 보시거나, 띄어쓰기를 바꿔 다시 검색해 보세요.";
  if (typeof dialog.showModal === "function" && !dialog.open) {
    dialog.showModal();
  }
}

async function runMapSearch() {
  const q = $("#map-search-input")?.value?.trim();
  const resultsEl = $("#map-search-results");
  if (!q || !resultsEl || mapSearchInFlight) return;
  setMapSearchBusy(true);
  setMapSearchResultsVisible(false);
  await yieldForMapSearchUi();
  try {
    const origin = await resolveMapSearchOrigin();
    const geoParams = { q };
    if (Number.isFinite(origin.lat) && Number.isFinite(origin.lon)) {
      geoParams.originLat = String(origin.lat);
      geoParams.originLon = String(origin.lon);
    }
    const data = await fetchGeocode(geoParams);
    const results = data.results || [];
    renderMapSearchResults(results);
    setMapSearchResultsVisible(results.length > 0);
    if (results.length) {
      requestAnimationFrame(() => requestAnimationFrame(() => syncMapSearchResultsChrome()));
    } else {
      showMapSearchNoResultsDialog(q);
    }
  } catch {
    showMapSearchNoResultsDialog(q);
  } finally {
    setMapSearchBusy(false);
  }
}

function showPointSaveHint(message) {
  const dialog = $("#map-search-hint-dialog");
  const body = $("#map-search-hint-body");
  if (!dialog || !body) {
    setStatus(message);
    return;
  }
  setMapSearchHintMode("point-save");
  body.textContent = message;
  if (typeof dialog.showModal === "function" && !dialog.open) dialog.showModal();
}

async function savePointFromMap() {
  const name = $("#point-name-input")?.value?.trim();
  if (!name) {
    showPointSaveHint("포인트 이름을 입력한 뒤 «포인트 저장하기»를 눌러 주세요.");
    $("#point-name-input")?.focus();
    return;
  }
  if (!Number.isFinite(mapCenter.lat) || !Number.isFinite(mapCenter.lon)) {
    showPointSaveHint("지도에서 위치를 먼저 정해 주세요.");
    return;
  }
  const address = await resolveMapCenterAddressForSave();
  const now = new Date().toISOString();

  if (editPointId) {
    const idx = seaPoints.findIndex((p) => p.id === editPointId);
    if (idx >= 0) {
      seaPoints[idx] = {
        ...seaPoints[idx],
        name,
        lat: mapCenter.lat,
        lon: mapCenter.lon,
        address,
        updatedAt: now
      };
      saveState();
      showDetailView(editPointId, { replaceRoute: true });
      editPointId = null;
      return;
    }
  }

  const point = {
    id: generatePointId(),
    name,
    lat: mapCenter.lat,
    lon: mapCenter.lon,
    address,
    updatedAt: now
  };
  seaPoints.unshift(point);
  saveState();
  renderPointList();
  showDetailView(point.id, { replaceRoute: true });
}

function deleteActivePoint() {
  if (!activePointId) return;
  if (!confirm("이 포인트를 삭제할까요?")) return;
  seaPoints = seaPoints.filter((p) => p.id !== activePointId);
  saveState();
  activePointId = null;
  showListView();
}

function isDetailLoadActive(gen, point) {
  if (gen !== detailLoadGeneration) return false;
  const onScreen = getDetailPoint();
  if (!onScreen || !point) return false;
  if (point.id && onScreen.id) return point.id === onScreen.id;
  return (
    Math.abs(Number(point.lat) - Number(onScreen.lat)) < 1e-5 &&
    Math.abs(Number(point.lon) - Number(onScreen.lon)) < 1e-5
  );
}

function renderImmediateTideRefChart() {
  const noon = new Date();
  noon.setHours(12, 0, 0, 0);
  const lunar = solarToLunar(noon);
  renderTideRefChart(lunar?.day ?? 0);
}

function removeGoldenTimeLoadingHint() {
  $("#tide-golden-loading")?.remove();
}

function showGoldenTimeLoadingHint() {
  const container = $("#tide-forecast-days");
  if (!container || $("#tide-golden-loading")) return;
  const p = document.createElement("p");
  p.id = "tide-golden-loading";
  p.className = "forecast-loading data-note";
  p.setAttribute("role", "status");
  p.textContent = "캐스팅 참고 시간을 맞추는 중…";
  container.append(p);
}

function pruneTideClientCache() {
  if (tideDaysResponseCache.size <= TIDE_CLIENT_CACHE_MAX) return;
  const entries = [...tideDaysResponseCache.entries()].sort((a, b) => a[1].at - b[1].at);
  for (const [key] of entries) {
    if (tideDaysResponseCache.size <= TIDE_CLIENT_CACHE_MAX) break;
    tideDaysResponseCache.delete(key);
  }
}

function clientTideCacheKey(lat, lon, ymds) {
  const la = Number(lat).toFixed(4);
  const lo = Number(lon).toFixed(4);
  return `${la},${lo}:${ymds.join(",")}`;
}

function persistentTideDayKey(lat, lon, ymd) {
  const la = Number(lat).toFixed(4);
  const lo = Number(lon).toFixed(4);
  return `${la},${lo}:${ymd}`;
}

/** @returns {Record<string, { at: number, day: Record<string, unknown> }>} */
function loadTidePersistentStore() {
  try {
    const raw = localStorage.getItem(TIDE_DAY_PERSISTENT_CACHE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

/** @param {Record<string, { at: number, day: Record<string, unknown> }>} store */
function saveTidePersistentStore(store) {
  try {
    const todayYmd = formatYmd(new Date());
    const now = Date.now();
    const validEntries = Object.entries(store).filter(([key, entry]) => {
      if (!entry || typeof entry !== "object") return false;
      if (!Number.isFinite(entry.at) || now - entry.at > TIDE_DAY_PERSISTENT_TTL_MS) return false;
      const ymd = key.split(":")[1] || "";
      if (ymd && ymd < todayYmd) return false;
      return true;
    });
    if (validEntries.length > TIDE_DAY_PERSISTENT_MAX) {
      validEntries.sort((a, b) => a[1].at - b[1].at);
      validEntries.splice(0, validEntries.length - TIDE_DAY_PERSISTENT_MAX);
    }
    localStorage.setItem(TIDE_DAY_PERSISTENT_CACHE_KEY, JSON.stringify(Object.fromEntries(validEntries)));
  } catch {
    /* ignore storage quota / private mode */
  }
}

function readTideDaysPersistentCache(lat, lon, ymds) {
  const store = loadTidePersistentStore();
  const todayYmd = formatYmd(new Date());
  const now = Date.now();
  /** @type {Map<string, Record<string, unknown>>} */
  const hits = new Map();
  let dirty = false;

  for (const ymd of ymds) {
    const key = persistentTideDayKey(lat, lon, ymd);
    const entry = store[key];
    if (!entry || typeof entry !== "object") continue;
    if (!Number.isFinite(entry.at) || now - entry.at > TIDE_DAY_PERSISTENT_TTL_MS || ymd < todayYmd) {
      delete store[key];
      dirty = true;
      continue;
    }
    const day = entry.day;
    if (day && typeof day === "object" && Array.isArray(day.items) && day.items.length > 0) {
      hits.set(ymd, day);
    }
  }
  if (dirty) saveTidePersistentStore(store);
  return hits;
}

/** @param {unknown[]} days */
function writeTideDaysPersistentCache(lat, lon, ymds, days) {
  if (!Array.isArray(days) || !days.length) return;
  const store = loadTidePersistentStore();
  const now = Date.now();
  let wrote = false;
  ymds.forEach((ymd, i) => {
    const day = days[i];
    if (!day || typeof day !== "object") return;
    if (day.configured === false || day.error) return;
    if (!Array.isArray(day.items) || day.items.length === 0) return;
    store[persistentTideDayKey(lat, lon, ymd)] = { at: now, day };
    wrote = true;
  });
  if (wrote) saveTidePersistentStore(store);
}

function readTideDaysClientCache(lat, lon, ymds) {
  const key = clientTideCacheKey(lat, lon, ymds);
  const hit = tideDaysResponseCache.get(key);
  if (!hit) return null;
  if (Date.now() - hit.at > TIDE_CLIENT_CACHE_TTL_MS) {
    tideDaysResponseCache.delete(key);
    return null;
  }
  return hit.days;
}

/** @param {unknown[]} days */
function writeTideDaysClientCache(lat, lon, ymds, days) {
  if (!Array.isArray(days) || !days.length) return;
  if (!days.every((d) => d && typeof d === "object")) return;
  const cacheable = days.some((d) => {
    if (d.configured === false) return true;
    return Array.isArray(d.items) && d.items.length > 0;
  });
  if (!cacheable) return;
  tideDaysResponseCache.set(clientTideCacheKey(lat, lon, ymds), {
    at: Date.now(),
    days,
  });
  pruneTideClientCache();
}

function showDetailLoadingPlaceholders() {
  const tideEl = $("#tide-forecast-days");
  if (tideEl) {
    tideEl.replaceChildren();
    const p = document.createElement("p");
    p.className = "forecast-loading";
    p.setAttribute("role", "status");
    p.textContent = "물때·간조·만조를 불러오는 중…";
    tideEl.append(p);
  }
  const cur = $("#weather-current");
  if (cur) {
    cur.replaceChildren();
    const p = document.createElement("p");
    p.className = "forecast-loading";
    p.setAttribute("role", "status");
    p.textContent = "날씨 정보를 불러오는 중…";
    cur.append(p);
  }
  $("#weather-hourly")?.replaceChildren();
  const weekEl = $("#weather-forecast-days");
  if (weekEl) {
    weekEl.replaceChildren();
    const p = document.createElement("p");
    p.className = "forecast-loading";
    p.textContent = "주간 날씨를 불러오는 중…";
    weekEl.append(p);
  }
  const speciesHost = $("#fishing-species-host");
  if (speciesHost) {
    speciesHost.replaceChildren();
    const p = document.createElement("p");
    p.className = "forecast-loading";
    p.setAttribute("role", "status");
    p.textContent = "대상 어종 정보를 불러오는 중…";
    speciesHost.append(p);
  }
}

async function loadDetailData(point) {
  const gen = ++detailLoadGeneration;
  hideDetailDataBusy();
  resetDetailPanelReady();
  clearDetailPanels();
  showDetailLoadingPlaceholders();
  renderImmediateTideRefChart();
  markDetailPanelReady("detail-fold-tide-ref");

  const tideDates = Array.from({ length: TIDE_FORECAST_DAYS }, (_, i) => addDays(new Date(), i));
  const ymds = tideDates.map((d) => formatYmd(d));

  /** @type {unknown[] | null} */
  let tideResults = null;
  /** @type {Awaited<ReturnType<typeof fetchWeather>> | null | undefined} */
  let weather = undefined;
  /** @type {Record<string, unknown> | null | undefined} */
  let fishingBatch = undefined;

  const tryRenderGoldenTime = () => {
    if (!isDetailLoadActive(gen, point)) return;
    if (!tideResults) return;
    if (weather === undefined) return;
    if (fishingBatch === undefined) return;
    removeGoldenTimeLoadingHint();
    const goldenPayload = buildGoldenTimePayload(tideResults, tideDates, weather, fishingBatch);
    renderTideForecast(tideResults, tideDates, point, goldenPayload);
  };

  const onTideReady = (results) => {
    if (!isDetailLoadActive(gen, point)) return;
    tideResults = results;
    removeGoldenTimeLoadingHint();
    renderTideForecast(tideResults, tideDates, point, null);
    markDetailPanelReady("detail-fold-tide");
    if (weather === undefined || fishingBatch === undefined) {
      showGoldenTimeLoadingHint();
    }
    tryRenderGoldenTime();
  };

  void fetchTideDaysWithClientCache(point.lat, point.lon, ymds)
    .then((results) => onTideReady(results))
    .catch(() => {
      if (!isDetailLoadActive(gen, point)) return;
      onTideReady([]);
    });

  void fetchWeather(point.lat, point.lon)
    .catch(() => null)
    .then((data) => {
      if (!isDetailLoadActive(gen, point)) return;
      weather = data;
      renderWeather(weather);
      markDetailPanelReady("detail-fold-weather");
      tryRenderGoldenTime();
    });

  void fetchFishingGoldenBatch(point.lat, point.lon, ymds)
    .catch(() => null)
    .then((data) => {
      if (!isDetailLoadActive(gen, point)) return;
      fishingBatch = data;
      renderFishingSpecies(fishingBatch);
      markDetailPanelReady("detail-fold-fishing-species");
      tryRenderGoldenTime();
    });
}

async function fetchTideDaysWithClientCache(lat, lon, ymds) {
  const cached = readTideDaysClientCache(lat, lon, ymds);
  if (cached) return cached;

  const persistentHits = readTideDaysPersistentCache(lat, lon, ymds);
  const missingYmds = ymds.filter((ymd) => !persistentHits.has(ymd));

  if (missingYmds.length === 0) {
    const resolved = ymds.map((ymd) => persistentHits.get(ymd) ?? null);
    writeTideDaysClientCache(lat, lon, ymds, resolved);
    return resolved;
  }

  const fetchedMissing = await fetchTideDays(lat, lon, missingYmds);
  writeTideDaysPersistentCache(lat, lon, missingYmds, fetchedMissing);

  const fetchedByYmd = new Map();
  missingYmds.forEach((ymd, idx) => {
    const item = fetchedMissing[idx] ?? null;
    if (item) fetchedByYmd.set(ymd, item);
  });

  const merged = ymds.map((ymd) => persistentHits.get(ymd) ?? fetchedByYmd.get(ymd) ?? null);
  writeTideDaysClientCache(lat, lon, ymds, merged);
  return merged;
}

/**
 * @param {Record<string, unknown> | null | undefined} fishingBatch
 */
function renderFishingSpecies(fishingBatch) {
  const host = $("#fishing-species-host");
  if (!host) return;
  const items = fishingBatch?.species?.items || [];
  if (items.length === 1 && items[0]?.name) {
    setDetailSummaryBadge("fishing-species-badge", items[0].name);
  } else if (items.length > 1 && items[0]?.name) {
    setDetailSummaryBadge("fishing-species-badge", `${items[0].name} 외 ${items.length - 1}종`);
  } else {
    setDetailSummaryBadge("fishing-species-badge", "");
  }
  host.replaceChildren(
    createFishingSpeciesPanel({
      configured: Boolean(fishingBatch?.configured),
      place: fishingBatch?.place || null,
      gubun: fishingBatch?.gubun,
      species: fishingBatch?.species || null,
      sourceLabel: fishingBatch?.sourceLabel,
    })
  );
}

function setDetailSummaryBadge(id, text) {
  const el = document.getElementById(id);
  if (!el) return;
  const clean = String(text || "").trim();
  if (!clean) {
    el.textContent = "";
    el.setAttribute("hidden", "");
  } else {
    el.textContent = clean;
    el.removeAttribute("hidden");
  }
}

function clearDetailPanels() {
  setDetailSummaryBadge("tide-ref-badge", "");
  setDetailSummaryBadge("tide-badge", "");
  setDetailSummaryBadge("weather-badge", "");
  setDetailSummaryBadge("fishing-species-badge", "");
  setDetailSummaryBadge("nav-badge", "");
  $("#tide-ref-chart-host")?.replaceChildren();
  $("#tide-forecast-days")?.replaceChildren();
  $("#fishing-species-host")?.replaceChildren();
  $("#weather-current")?.replaceChildren();
  $("#weather-hourly")?.replaceChildren();
  $("#weather-forecast-days")?.replaceChildren();
}

function formatYmd(d) {
  return (
    String(d.getFullYear()) +
    String(d.getMonth() + 1).padStart(2, "0") +
    String(d.getDate()).padStart(2, "0")
  );
}

function addDays(base, offset) {
  const d = new Date(base);
  d.setHours(12, 0, 0, 0);
  d.setDate(d.getDate() + offset);
  return d;
}

function tidePhaseLabel(data) {
  const items = data?.items || [];
  const highs = items.filter((i) => i.type === "high");
  const lows = items.filter((i) => i.type === "low");
  const range =
    highs.length && lows.length
      ? Math.max(...highs.map((h) => h.levelCm || 0)) - Math.min(...lows.map((l) => l.levelCm || 0))
      : 0;
  if (!items.length) return "";
  return range >= 400 ? "사리 (대조)" : range >= 250 ? "조금 (중조)" : "조금 (소조)";
}

function buildTideStationNote(data, point, isFirstDay) {
  if (!isFirstDay) return "";
  const st = data?.station;
  let note = st ? `기준 관측소: ${st.name} (${st.code}) · 약 ${data.distanceKm ?? "?"}km` : "";
  if (point && (data?.distanceKm ?? 0) > 80) {
    note += ` · 저장 좌표가 멀 수 있습니다. 「위치 다시 잡기」로 맞춰 주세요.`;
  }
  if (!data?.configured) {
    note += (note ? " · " : "") + (data?.message || "Vercel에 KHOA_SERVICE_KEY를 설정하세요.");
  } else if (data?.error && !(data.items || []).length) {
    note +=
      (note ? " · " : "") +
      (data.message || "마이페이지 일반 인증키를 Vercel에 넣고 Redeploy 해 보세요.");
  }
  return note;
}

function tideSummaryLine(data, lunarDay) {
  const mj = muljjeFromLunarDay(lunarDay);
  const phase = tidePhaseLabel(data);
  const bits = [];
  if (mj.kor && mj.kor !== "—") bits.push(mj.kor);
  if (phase) bits.push(phase);
  return bits.length ? bits.join(" · ") : "물때";
}

function makeTideSlotLi(row) {
  const li = document.createElement("li");
  li.className = "tide-slot";
  const kind = document.createElement("span");
  kind.className = "tide-slot-kind";
  kind.textContent = row.type === "high" ? "만조" : row.type === "low" ? "간조" : "조석";
  const time = document.createElement("span");
  time.className = "tide-slot-time";
  time.textContent = row.time || "—";
  li.append(kind, time);
  if (row.levelCm != null) {
    const cm = document.createElement("span");
    cm.className = "tide-slot-cm";
    cm.textContent = `${row.levelCm}cm`;
    li.append(cm);
  }
  return li;
}

function renderTideRefChart(highlightLunarDay) {
  const host = $("#tide-ref-chart-host");
  if (!host) return;
  if (highlightLunarDay > 0) {
    const mj = muljjeFromLunarDay(highlightLunarDay);
    if (mj?.kor && mj.kor !== "—") {
      setDetailSummaryBadge("tide-ref-badge", mj.num != null ? `${mj.num}물 · ${mj.kor}` : mj.kor);
    }
  }
  host.replaceChildren(buildTideRefChart(highlightLunarDay));
}

function renderTideForecast(tideResults, dates, point, goldenPayload) {
  const container = $("#tide-forecast-days");
  if (!container) return;

  const todayLunar = solarToLunar(dates[0]);
  renderTideRefChart(todayLunar?.day ?? 0);
  setDetailSummaryBadge("tide-badge", "오늘 · 내일 · 모레");
  removeGoldenTimeLoadingHint();
  const nodes = [];
  const goldenDays = goldenPayload?.days || [];

  for (let index = 0; index < tideResults.length; index++) {
    const data = tideResults[index];
    const article = document.createElement("article");
    article.className = "forecast-day";

    const lunar = solarToLunar(dates[index]);

    const heading = document.createElement("h4");
    heading.className = "forecast-day-title";
    heading.textContent = forecastDayTitle(index, dates[index], lunar);
    article.append(heading);

    const phase = document.createElement("p");
    phase.className = "tide-phase";

    if (!data) {
      phase.textContent = "물때 정보를 불러오지 못했습니다.";
      article.append(phase);
      appendGoldenToDayArticle(article, goldenDays[index]);
      nodes.push(article);
      continue;
    }

    if (!data.configured) {
      phase.textContent = "조석 API 키 미설정";
      article.append(phase);
    } else if (data.error && !(data.items || []).length) {
      phase.textContent = "물때 조회 실패";
      article.append(phase);
    } else {
      const lunarDay = lunar?.day ?? 0;
      phase.textContent = tideSummaryLine(data, lunarDay);
      article.append(phase);

      const list = document.createElement("ul");
      list.className = "tide-times";
      const items = data.items || [];
      list.replaceChildren(...items.slice(0, 8).map((row) => makeTideSlotLi(row)));
      article.append(list);
    }

    const note = buildTideStationNote(data, point, index === 0);
    if (note) {
      const noteEl = document.createElement("p");
      noteEl.className = "data-note";
      noteEl.textContent = note;
      article.append(noteEl);
    }

    appendGoldenToDayArticle(article, goldenDays[index]);
    nodes.push(article);
  }

  container.replaceChildren(...nodes);
  const footnotes = createGoldenTimeFootnotes(
    goldenPayload?.sourceNote,
    goldenPayload?.placeNote
  );
  if (footnotes) container.append(footnotes);
}

/** @param {HTMLElement} article */
function appendGoldenToDayArticle(article, goldenDay) {
  if (!goldenDay) return;
  article.append(createGoldenDayBlock(goldenDay.windows || []));
}

function buildGoldenTimePayload(tideResults, dates, weather, fishingBatch) {
  const batchDays = fishingBatch?.days || [];
  const refPlace = fishingBatch?.place;
  const configured = Boolean(fishingBatch?.configured);
  const apiHits = batchDays.filter((d) => (d?.slots || []).length);
  const anyApi = apiHits.length > 0;
  const upstreamOkButEmpty = batchDays.some(
    (d) =>
      !d?.slots?.length &&
      (d?.upstream?.code === "00" || /NORMAL/i.test(String(d?.upstream?.msg || ""))) &&
      (d?.upstream?.rowCount ?? 0) > 0
  );
  const anySlotWithScore = apiHits.some((d) =>
    (d.slots || []).some((s) => Number(s?.score) >= 4)
  );

  /** @type {{ windows: import("./fishing-golden.js").GoldenWindow[] }[]} */
  const days = [];

  for (let index = 0; index < dates.length; index++) {
    const date = dates[index];
    const ymd = formatYmd(date);
    const iso = ymd.replace(/^(\d{4})(\d{2})(\d{2})$/, "$1-$2-$3");
    const sunRow = weather?.sunByDay?.[index];
    const sun = parseSunriseSunsetMinutes(iso, sunRow?.sunrise, sunRow?.sunset);
    const fishingDay =
      batchDays[index] || batchDays.find((d) => String(d?.date) === ymd) || null;
    let windows = [];
    if (fishingDay?.slots?.length) {
      windows = goldenWindowsFromFishingApi(fishingDay.slots, sun);
    }
    if (!windows.length) {
      windows = computeCastingWindowsFromTide(tideResults[index]?.items || [], sun);
    }
    days.push({ windows });
  }

  let sourceNote = anyApi && anySlotWithScore
    ? "바다낚시지수는 국립해양조사원 API의 새벽·오전·오후(대략 6시간 띠)입니다. 아래 시각은 지수 4 이상 띠를 일출·일몰 안에서 잘라 낸 참고 구간이며, 정확한 ‘몇 시’보다 어느 띠가 유리한지 보는 용도입니다."
    : anyApi && !anySlotWithScore
      ? "바다낚시지수는 연결되었으나 이 명소·날짜에 지수 4 이상(좋음 이상) 구간이 없어 조석·일출 참고 시간을 표시합니다. 파고·날씨에 따라 좋음 이상이 드물 수 있습니다."
      : configured && upstreamOkButEmpty
        ? "바다낚시지수 원본은 받았으나 해석에 실패했습니다. 앱 업데이트·재배포 후 다시 확인해 주세요. 지금은 조석·일출 참고 시간을 표시합니다."
        : configured
          ? "바다낚시지수는 연결되었으나 이 명소·날짜 데이터가 없어 조석·일출 참고 시간을 표시합니다."
          : "등록 좌표 기준 조석(만조·간조)과 일출·일몰 참고 시간입니다. Vercel KHOA 키·바다낚시지수 승인 후 지수가 표시됩니다.";

  let placeNote = "";
  if (refPlace?.name) {
    const dist = refPlace.distanceKm ?? "?";
    placeNote = `바다낚시지수 기준 명소: ${refPlace.name} (약 ${dist}km)`;
    if (Number(refPlace.distanceKm) > 50) {
      placeNote += " · 등록 위치와 멀 수 있으니 명소 거리를 확인하세요.";
    }
  }

  return { days, sourceNote, placeNote };
}

async function fetchFishingGoldenBatch(lat, lon, ymds) {
  const plat = Number(lat);
  const plon = Number(lon);
  if (!Number.isFinite(plat) || !Number.isFinite(plon)) return null;
  const dates = (ymds || []).filter(Boolean).slice(0, TIDE_FORECAST_DAYS);
  if (!dates.length) return null;
  const qs = new URLSearchParams({
    lat: String(plat),
    lon: String(plon),
    dates: dates.join(","),
  });
  try {
    const res = await fetch(`/api/fishing-golden?${qs}`);
    return await res.json().catch(() => null);
  } catch {
    return null;
  }
}

function renderWeather(data) {
  const cur = $("#weather-current");
  const hourly = $("#weather-hourly");
  const weekEl = $("#weather-forecast-days");
  if (!data || !cur || !hourly) {
    setDetailSummaryBadge("weather-badge", "");
    cur && (cur.textContent = "날씨 정보를 불러오지 못했습니다.");
    return;
  }

  if (data.current?.temp != null) {
    const waveText = data.marine?.wave != null ? ` · 파고 ${data.marine.wave}m` : "";
    setDetailSummaryBadge("weather-badge", `${data.current.temp}°C${waveText}`);
  }

  const today = data.daily?.[0];
  const rows = [
    ["기온", `${data.current.temp}°C · ${data.current.label}`],
    ["오늘 최고/최저", today ? `${today.max}°C / ${today.min}°C` : "—"],
    ["강수 확률", today ? `${today.precipProb}%` : "—"],
    ["풍속", `${data.current.wind} m/s`],
    ["파고", data.marine.wave != null ? `${data.marine.wave} m` : "—"],
    ["습도", data.current.humidity != null ? `${data.current.humidity}%` : "—"],
  ];
  cur.replaceChildren(
    ...rows.map(([k, v]) => {
      const p = document.createElement("p");
      p.innerHTML = `<strong>${escapeHtml(k)}</strong><br>${escapeHtml(v)}`;
      return p;
    })
  );

  hourly.replaceChildren(
    ...(data.hourly || []).slice(0, 12).map((h) => {
      const li = document.createElement("li");
      li.innerHTML = `${escapeHtml(h.time)}<br>${h.temp}°<br>${escapeHtml(h.icon)}`;
      return li;
    })
  );

  if (!weekEl) return;
  weekEl.replaceChildren(
    ...(data.daily || []).map((day, index) => {
      const card = document.createElement("article");
      card.className = "forecast-day weather-day-card";
      const title = document.createElement("h4");
      title.className = "forecast-day-title";
      const rel = relativeForecastDayLabel(index);
      title.textContent = rel ? `${rel} · ${day.label}` : day.label;
      card.append(title);

      const body = document.createElement("p");
      body.className = "weather-day-summary";
      body.innerHTML = `${escapeHtml(day.icon)} <strong>${day.max}°</strong> / ${day.min}° · 강수 ${day.precipProb}%`;
      card.append(body);
      return card;
    })
  );
}

function looksLikeRoadAddressClient(compact) {
  return /[가-힣](?:대로|로|길)\d/.test(compact) || /\d+[가-힣]*(?:대로|로|길)/.test(compact);
}

function buildClientSearchVariants(q) {
  const variants = [];
  const add = (s) => {
    const t = String(s || "").trim();
    if (t && !variants.includes(t)) variants.push(t);
  };
  add(q);
  const compact = q.replace(/\s+/g, "");
  if (compact !== q) add(compact);
  const roadNum = compact.match(/^(.+?(?:대로|로|길))(\d[\d-]*)$/);
  if (roadNum) add(`${roadNum[1]} ${roadNum[2]}`);
  return variants;
}

function haversineKmClient(lat1, lon1, lat2, lon2) {
  const r = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLon / 2) ** 2;
  return 2 * r * Math.asin(Math.sqrt(a));
}

function rankClientGeocodeResults(list, q, origin) {
  const nq = q.replace(/\s+/g, "").toLowerCase();
  const seen = new Set();
  const uniq = [];
  for (const r of list) {
    if (!Number.isFinite(r.lat) || !Number.isFinite(r.lon)) continue;
    const key = `${r.lat.toFixed(5)},${r.lon.toFixed(5)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    uniq.push(r);
  }
  const score = (r) => {
    const title = String(r.title || "")
      .replace(/\s+/g, "")
      .toLowerCase();
    const addr = String(r.address || "")
      .replace(/\s+/g, "")
      .toLowerCase();
    if (addr === nq) return 120;
    if (addr.includes(nq)) return 95;
    if (title.includes(nq)) return 70;
    return 10;
  };
  const hasOrigin =
    origin && Number.isFinite(origin.lat) && Number.isFinite(origin.lon);
  return uniq
    .sort((a, b) => {
      const sa = score(a);
      const sb = score(b);
      if (sa - sb >= 25 || sb - sa >= 25) return sb - sa;
      if (hasOrigin) {
        const da = haversineKmClient(origin.lat, origin.lon, a.lat, a.lon);
        const db = haversineKmClient(origin.lat, origin.lon, b.lat, b.lon);
        if (da !== db) return da - db;
      }
      return sb - sa;
    })
    .slice(0, 30);
}

async function fetchGeocode(params, options = {}) {
  const qs = new URLSearchParams(params);
  const init = options.signal ? { signal: options.signal } : {};
  try {
    const res = await fetch(`/api/geocode?${qs}`, init);
    if (res.ok) return res.json();
  } catch (err) {
    if (err?.name === "AbortError") throw err;
    /* static/local — no serverless */
  }
  return fallbackGeocode(params, options);
}

async function fallbackGeocode(params, options = {}) {
  const headers = { "User-Agent": "SeaTidePWA/1.0 (sea.uxpwa.com)" };
  const fetchInit = options.signal ? { headers, signal: options.signal } : { headers };
  if (params.q) {
    const isSuggest = params.suggest === "1" || params.suggest === 1;
    const variants = isSuggest ? [params.q] : buildClientSearchVariants(params.q);
    const merged = [];
    for (const variant of variants) {
      const url = `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(variant)}&format=json&limit=8&countrycodes=kr`;
      const list = await fetch(url, fetchInit).then((r) => r.json());
      for (const d of list || []) {
        merged.push({
          title: d.display_name.split(",")[0],
          address: d.display_name,
          lat: Number(d.lat),
          lon: Number(d.lon),
        });
      }
      if (merged.length >= 8 || isSuggest) break;
    }
    if (merged.length === 0) {
      const photonUrl = `https://photon.komoot.io/api/?q=${encodeURIComponent(params.q)}&lang=ko&limit=8&bbox=124.5,33,131.5,39.5`;
      const photon = await fetch(photonUrl, fetchInit).then((r) => r.json());
      for (const f of photon.features || []) {
        const p = f.properties || {};
        const coords = f.geometry?.coordinates || [];
        const title = p.name || p.street || params.q;
        const address = [p.state, p.city, p.street].filter(Boolean).join(" ");
        merged.push({
          title: String(title),
          address: address || String(title),
          lat: Number(coords[1]),
          lon: Number(coords[0]),
        });
      }
    }
    const origin =
      Number.isFinite(Number(params.originLat)) && Number.isFinite(Number(params.originLon))
        ? { lat: Number(params.originLat), lon: Number(params.originLon) }
        : null;
    const results = rankClientGeocodeResults(merged, params.q, origin);
    return { results: isSuggest ? results.slice(0, 10) : results };
  }
  const url = `https://nominatim.openstreetmap.org/reverse?lat=${params.lat}&lon=${params.lon}&format=json&zoom=18&accept-language=ko`;
  const data = await fetch(url, { headers }).then((r) => r.json());
  return {
    provider: "nominatim",
    address: data.display_name || `${params.lat}, ${params.lon}`,
    hint: "도로명주소는 서버에 KAKAO_REST_KEY가 있을 때 표시됩니다.",
  };
}

async function fetchTide(lat, lon, ymd) {
  const qs = new URLSearchParams({ lat: String(lat), lon: String(lon), date: ymd });
  try {
    const res = await fetch(`/api/tide?${qs}`);
    const data = await res.json().catch(() => null);
    if (data) return data;
  } catch {
    /* ignore */
  }
  return { configured: false, items: [], message: "로컬 미리보기 — Vercel 배포 후 조석 API 사용" };
}

async function fetchTideDays(lat, lon, ymds) {
  const dates = (ymds || []).filter(Boolean).slice(0, TIDE_FORECAST_DAYS);
  if (!dates.length) return [];
  const qs = new URLSearchParams({
    lat: String(lat),
    lon: String(lon),
    dates: dates.join(","),
  });
  try {
    const res = await fetch(`/api/tide?${qs}`);
    const data = await res.json().catch(() => null);
    if (data?.days?.length) {
      return dates.map((d, i) => data.days[i] ?? data.days.find((x) => x.date === d) ?? null);
    }
  } catch {
    /* fallback */
  }
  return Promise.all(dates.map((ymd) => fetchTide(lat, lon, ymd).catch(() => null)));
}

async function fetchWeather(lat, lon) {
  const url = new URL("https://api.open-meteo.com/v1/forecast");
  url.searchParams.set("latitude", String(lat));
  url.searchParams.set("longitude", String(lon));
  url.searchParams.set("timezone", "Asia/Seoul");
  url.searchParams.set(
    "current",
    "temperature_2m,relative_humidity_2m,weather_code,wind_speed_10m"
  );
  url.searchParams.set(
    "daily",
    "weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,sunrise,sunset"
  );
  url.searchParams.set("hourly", "temperature_2m,weather_code");
  url.searchParams.set("forecast_days", String(WEATHER_FORECAST_DAYS));

  const marineUrl = new URL("https://marine-api.open-meteo.com/v1/marine");
  marineUrl.searchParams.set("latitude", String(lat));
  marineUrl.searchParams.set("longitude", String(lon));
  marineUrl.searchParams.set("timezone", "Asia/Seoul");
  marineUrl.searchParams.set("current", "wave_height");

  const [wRes, mRes] = await Promise.all([fetch(url), fetch(marineUrl)]);
  const w = await wRes.json();
  const m = await mRes.json();

  const code = w.current?.weather_code ?? 0;
  const hours = w.hourly?.time || [];
  const temps = w.hourly?.temperature_2m || [];
  const codes = w.hourly?.weather_code || [];
  const nowHour = new Date().getHours();

  const hourly = hours
    .map((t, i) => ({ t, temp: temps[i], code: codes[i] }))
    .filter((row) => {
      const h = new Date(row.t).getHours();
      return h >= nowHour && h < nowHour + 12;
    })
    .map((row) => ({
      time: String(new Date(row.t).getHours()).padStart(2, "0") + ":00",
      temp: Math.round(row.temp),
      icon: weatherEmoji(row.code)
    }));

  const dailyTimes = w.daily?.time || [];
  const sunrises = w.daily?.sunrise || [];
  const sunsets = w.daily?.sunset || [];
  const sunByDay = dailyTimes.map((t, i) => ({
    sunrise: sunrises[i],
    sunset: sunsets[i],
  }));
  const daily = dailyTimes.map((t, i) => {
    const d = new Date(t);
    const codeDay = w.daily?.weather_code?.[i] ?? 0;
    return {
      label: `${d.getMonth() + 1}/${d.getDate()} (${weekdayShort(d)})`,
      max: Math.round(w.daily?.temperature_2m_max?.[i] ?? 0),
      min: Math.round(w.daily?.temperature_2m_min?.[i] ?? 0),
      precipProb: w.daily?.precipitation_probability_max?.[i] ?? 0,
      icon: weatherEmoji(codeDay),
    };
  });

  return {
    current: {
      temp: Math.round(w.current?.temperature_2m ?? 0),
      label: weatherLabel(code),
      wind: Math.round((w.current?.wind_speed_10m ?? 0) * 10) / 10,
      humidity: w.current?.relative_humidity_2m,
    },
    sunByDay,
    daily,
    marine: {
      wave: m.current?.wave_height != null ? Math.round(m.current.wave_height * 10) / 10 : null,
    },
    hourly,
  };
}

function weekdayShort(d) {
  return ["일", "월", "화", "수", "목", "금", "토"][d.getDay()];
}

function formatKoreanDate(d) {
  return `${d.getFullYear()}년 ${d.getMonth() + 1}월 ${d.getDate()}일`;
}

/** @param {number} index 0=오늘, 1=내일, 2=모레 */
function relativeForecastDayLabel(index) {
  if (index === 0) return "오늘";
  if (index === 1) return "내일";
  if (index === 2) return "모레";
  return null;
}

/** @param {{ month: number, day: number } | null} lunar */
function forecastDayTitle(index, date, lunar) {
  const rel = relativeForecastDayLabel(index);
  const detail = `${formatKoreanDate(date)}${formatLunarParen(lunar)}`;
  return rel ? `${rel} · ${detail}` : detail;
}

function weatherLabel(code) {
  const map = {
    0: "맑음",
    1: "대체로 맑음",
    2: "구름 조금",
    3: "흐림",
    45: "안개",
    48: "안개",
    51: "이슬비",
    61: "비",
    71: "눈",
    80: "소나기",
    95: "뇌우"
  };
  return map[code] || "흐림";
}

function weatherEmoji(code) {
  if (code === 0) return "☀️";
  if (code <= 3) return "⛅";
  if (code >= 61 && code <= 67) return "🌧";
  if (code >= 71 && code <= 77) return "❄️";
  if (code >= 95) return "⛈";
  return "☁️";
}

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function getAppPublicShareUrl() {
  const canonical = document.querySelector('link[rel="canonical"]')?.href?.trim();
  if (canonical) return canonical;
  const metaUrl = document.querySelector('meta[property="og:url"]')?.content?.trim();
  if (metaUrl) return metaUrl;
  const u = new URL(location.href);
  u.search = "";
  u.hash = "";
  return u.href;
}

async function shareAppPublicLink() {
  const url = getAppPublicShareUrl();
  const title = "물때첩 — 낚시 포인트 물때·날씨";
  const text = "바다 포인트 물때·날씨를 확인하는 앱";
  setStatus("");
  try {
    if (navigator.share) {
      await navigator.share({ title, text, url });
      return;
    }
  } catch (err) {
    if (err?.name === "AbortError") return;
  }
  await copyNavText(url, "앱 주소 링크를 복사했습니다. 카톡 등에 붙여 넣으세요.");
}

function qrCodeImageUrl(text, size = 512) {
  return `https://api.qrserver.com/v1/create-qr-code/?size=${size}x${size}&margin=14&data=${encodeURIComponent(text)}`;
}

function formatAppShareUrlDisplay(absoluteUrl) {
  try {
    const host = new URL(absoluteUrl).hostname;
    if (host) return host;
  } catch {
    /* ignore */
  }
  return absoluteUrl.replace(/^https?:\/\//i, "").replace(/\/+$/, "");
}

function renderAppSharePage() {
  const url = getAppPublicShareUrl();
  const displayUrl = formatAppShareUrlDisplay(url);
  const hostEl = $("#app-share-url-host");
  const qrImg = $("#app-share-qr");
  const shareBtn = $("#app-share-url-btn");
  if (hostEl) hostEl.textContent = displayUrl;
  if (shareBtn) shareBtn.setAttribute("aria-label", `${displayUrl} 주소 링크 공유`);
  if (qrImg) {
    qrImg.src = qrCodeImageUrl(url, 512);
    qrImg.alt = `물때첩 앱 주소 QR 코드 — ${displayUrl}`;
  }
}

function showAppShareView(opts = {}) {
  collapseListPanelDetails();
  setAppTitleVisible(true);
  $("#view-list")?.setAttribute("hidden", "");
  $("#view-map")?.setAttribute("hidden", "");
  $("#view-detail")?.setAttribute("hidden", "");
  $("#view-app-share")?.removeAttribute("hidden");
  renderAppSharePage();
  window.scrollTo({ top: 0, behavior: "smooth" });
  if (!opts.skipRoute) commitSeaRoute({ view: "app-share" });
}

function bindAppShareUi() {
  $("#app-share-btn")?.addEventListener("click", () => {
    showAppShareView();
  });
  $("#app-share-url-btn")?.addEventListener("click", () => {
    shareAppPublicLink().catch(() => {});
  });
  $("#btn-back-from-app-share")?.addEventListener("click", () => {
    setStatus("");
    goBackOrList();
  });
}

init();
