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
  TIDE_FORECAST_DAYS,
  setDetailSummaryBadge,
  formatYmd,
  addDays,
  renderImmediateTideRefChart,
  removeGoldenTimeLoadingHint,
  showGoldenTimeLoadingHint,
  fetchTideDaysWithClientCache,
  renderTideRefChart,
  renderTideForecast,
  buildGoldenTimePayload,
  fetchFishingGoldenBatch,
} from "./tide-forecast.js";
import {
  escapeHtml,
  scrubAddressAnnotationSuffixes,
  haversineMeters,
  pointNavTarget,
  isPcUa,
  openTmapNavigation,
  kakaoMapHref,
  parkingListItemKey,
  clearParkingListActiveState,
  renderWeather,
  fetchWeather,
  fetchGeocode,
} from "./weather-nav.js";
import { createFishingSpeciesPanel } from "./fishing-species.js";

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
const DETAIL_MAP_DEFAULT_ZOOM = MAP_TILE_MAX_ZOOM - 2;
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
        tmapBtn.addEventListener("click", () => openTmapNavigation(parkingTarget, setStatus));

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
      detailMap.setView([point.lat, point.lon], DETAIL_MAP_DEFAULT_ZOOM);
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
    openTmapNavigation(pointNavTarget(point), setStatus);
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
  detailMap.setView([point.lat, point.lon], DETAIL_MAP_DEFAULT_ZOOM);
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
  }).setView([point.lat, point.lon], DETAIL_MAP_DEFAULT_ZOOM);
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
