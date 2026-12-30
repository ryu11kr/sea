/** 물때첩 — 새 배포 알림·서비스워커 동기화 (version.json 단일 빌드 번호 기준) */

const UPDATE_TARGET_BUILD_KEY = "sea-update-target-build";
const DISMISSED_BUILD_KEY = "sea-update-dismissed-build";
const LAST_UPDATE_CHECK_KEY = "sea_last_update_check_at";
const LAST_KNOWN_BUILD_KEY = "sea_last_known_build";
const CORE_ENTRY_ASSETS = [
  "./",
  "./index.html",
  "./css/styles.css",
  "./js/app.js",
  "./js/pwa-update.js",
  "./js/tide-forecast.js",
  "./js/weather-nav.js",
];

function stripUpdQueryFromUrl() {
  try {
    const u = new URL(window.location.href);
    if (!u.searchParams.has("_upd")) return false;
    u.searchParams.delete("_upd");
    const clean = u.pathname + (u.searchParams.toString() ? `?${u.searchParams.toString()}` : "") + u.hash;
    window.history.replaceState(null, "", clean);
    return true;
  } catch {
    return false;
  }
}

function hasPendingUpdateTarget() {
  try {
    return Boolean(sessionStorage.getItem(UPDATE_TARGET_BUILD_KEY));
  } catch {
    return false;
  }
}
const LOCAL_POLL_INTERVAL_MS = 3_000;
const PROD_CHECK_COOLDOWN_MS = 24 * 60 * 60 * 1000;

function isLocalDevHost() {
  const { hostname, protocol } = window.location;
  return protocol.startsWith("http") && (hostname === "localhost" || hostname === "127.0.0.1");
}

function readLastCheckAt() {
  try {
    const num = Number(localStorage.getItem(LAST_UPDATE_CHECK_KEY));
    return Number.isFinite(num) && num > 0 ? num : 0;
  } catch {
    return 0;
  }
}

function writeLastCheckAt(ts = Date.now()) {
  try {
    localStorage.setItem(LAST_UPDATE_CHECK_KEY, String(ts));
  } catch {
    /* ignore */
  }
}

function shouldRunAutoCheck() {
  if (isLocalDevHost()) return true;
  return Date.now() - readLastCheckAt() >= PROD_CHECK_COOLDOWN_MS;
}

function readLastKnownBuild() {
  try {
    const num = Number(localStorage.getItem(LAST_KNOWN_BUILD_KEY));
    return Number.isFinite(num) && num > 0 ? num : null;
  } catch {
    return null;
  }
}

function writeLastKnownBuild(build) {
  if (!Number.isFinite(build) || build <= 0) return;
  try {
    localStorage.setItem(LAST_KNOWN_BUILD_KEY, String(build));
  } catch {
    /* ignore */
  }
}

function getControllerBuild() {
  const script = navigator.serviceWorker?.controller?.scriptURL;
  if (!script) return null;
  try {
    const num = Number(new URL(script, location.href).searchParams.get("build"));
    return Number.isFinite(num) && num > 0 ? num : null;
  } catch {
    return null;
  }
}

let loadedBuild = null;
let latestKnownBuild = null;
let swRegistration = null;
let userRequestedReload = false;
let reloadScheduled = false;
let pollTimerId = null;
let completeDialogBound = false;
let uiBound = false;
let manualCheckInFlight = false;

function updateCheckButtonLabel() {
  const btn = document.querySelector("#app-update-check-btn");
  if (!btn) return;
  const build = loadedBuild ?? getControllerBuild() ?? readLastKnownBuild();
  btn.textContent = build ? `현재 빌드 ${build} · 최신 버전 확인` : "최신 버전 확인";
}

function setCheckStatus(message) {
  const statusEl = document.querySelector("#app-update-check-status");
  if (!statusEl) return;
  if (!message) {
    statusEl.textContent = "";
    statusEl.hidden = true;
    return;
  }
  statusEl.textContent = message;
  statusEl.hidden = false;
}

async function fetchBuildVersion() {
  try {
    const res = await fetch(`./version.json?t=${Date.now()}`, {
      cache: "no-store",
      headers: { "Cache-Control": "no-cache" },
    });
    if (!res.ok) return null;
    const data = await res.json();
    const num = Number(data?.build);
    return Number.isFinite(num) && num > 0 ? num : null;
  } catch {
    return null;
  }
}

function getDismissedBuild() {
  try {
    const n = Number(sessionStorage.getItem(DISMISSED_BUILD_KEY) || "0");
    return Number.isFinite(n) ? n : 0;
  } catch {
    return 0;
  }
}

function setDismissedBuild(build) {
  if (!Number.isFinite(build) || build <= 0) return;
  try {
    sessionStorage.setItem(DISMISSED_BUILD_KEY, String(build));
  } catch {
    /* ignore */
  }
}

function showBanner(nextBuild) {
  if (document.body?.classList.contains("sea-link-share-page")) return;
  const banner = document.querySelector("#app-update-banner");
  const textEl = document.querySelector("#app-update-banner-text");
  if (!banner) return;
  if (textEl) {
    textEl.textContent =
      Number.isFinite(nextBuild) && nextBuild > 0
        ? `새 버전이 준비되었습니다. (빌드 ${nextBuild})`
        : "새 버전이 준비되었습니다.";
  }
  banner.hidden = false;
  banner.removeAttribute("hidden");
}

function hideBanner() {
  const banner = document.querySelector("#app-update-banner");
  if (banner) banner.hidden = true;
}

function maybeShowCompleteDialog() {
  if (loadedBuild === null) return;
  let targetRaw = null;
  try {
    targetRaw = sessionStorage.getItem(UPDATE_TARGET_BUILD_KEY);
  } catch {
    return;
  }
  if (!targetRaw) return;

  const targetBuild = Number(targetRaw);
  const migratedFromShaBuild = targetBuild > 1_000_000 && loadedBuild < 1_000_000;
  if (!Number.isFinite(targetBuild) || (!migratedFromShaBuild && loadedBuild < targetBuild)) return;

  try {
    sessionStorage.removeItem(UPDATE_TARGET_BUILD_KEY);
  } catch {
    /* ignore */
  }

  const dialog = document.querySelector("#app-update-complete-dialog");
  const okBtn = document.querySelector("#app-update-complete-ok");
  if (!dialog || !okBtn) return;

  const helpEl = dialog.querySelector(".dialog-help");
  if (helpEl) {
    helpEl.textContent = `빌드 ${loadedBuild}로 업데이트되었습니다.`;
  }

  if (!completeDialogBound) {
    completeDialogBound = true;
    okBtn.addEventListener("click", () => {
      if (dialog.open) dialog.close();
    });
    dialog.addEventListener("cancel", (e) => {
      e.preventDefault();
      dialog.close();
    });
  }

  hideBanner();
  if (typeof dialog.showModal === "function" && !dialog.open) {
    dialog.showModal();
    okBtn.focus();
  }
}

async function checkForUpdates(options = {}) {
  const manual = options.manual === true;
  if (!manual && !shouldRunAutoCheck()) return null;
  if (!isLocalDevHost()) writeLastCheckAt();

  const nextBuild = await fetchBuildVersion();
  if (nextBuild === null) return null;

  writeLastKnownBuild(nextBuild);

  if (loadedBuild === null) {
    loadedBuild = nextBuild;
    latestKnownBuild = nextBuild;
    updateCheckButtonLabel();
    maybeShowCompleteDialog();
    return { status: "current", build: nextBuild };
  }

  if (latestKnownBuild === null || nextBuild > latestKnownBuild) {
    latestKnownBuild = nextBuild;
  }

  if (nextBuild > loadedBuild) {
    if (manual || getDismissedBuild() < nextBuild) {
      showBanner(nextBuild);
    }
    if (swRegistration) {
      swRegistration.update().catch(() => {});
    }
    return { status: "update", build: nextBuild };
  }

  updateCheckButtonLabel();
  return { status: "current", build: nextBuild };
}

async function manualCheckForUpdates() {
  if (manualCheckInFlight) return;
  manualCheckInFlight = true;
  const btn = document.querySelector("#app-update-check-btn");
  if (btn) btn.disabled = true;
  setCheckStatus("최신 버전을 확인하는 중...");

  try {
    writeLastCheckAt();
    const result = await checkForUpdates({ manual: true });
    if (!result) {
      setCheckStatus("버전 확인에 실패했습니다. 네트워크를 확인해 주세요.");
      return;
    }
    if (result.status === "update") {
      setCheckStatus(`새 버전(빌드 ${result.build})이 준비되었습니다. 위 배너에서 업데이트를 눌러 주세요.`);
      return;
    }
    setCheckStatus(`현재 최신 버전(빌드 ${result.build})을 사용 중입니다.`);
  } catch {
    setCheckStatus("버전 확인에 실패했습니다. 네트워크를 확인해 주세요.");
  } finally {
    manualCheckInFlight = false;
    if (btn) btn.disabled = false;
  }
}

async function purgeCaches() {
  if (!("caches" in window)) return;
  try {
    const keys = await caches.keys();
    await Promise.all(keys.map((key) => caches.delete(key)));
  } catch {
    /* ignore */
  }
}

async function unregisterAllServiceWorkers() {
  if (!("serviceWorker" in navigator)) return;
  try {
    const regs = await navigator.serviceWorker.getRegistrations();
    await Promise.all(regs.map((reg) => reg.unregister().catch(() => false)));
  } catch {
    /* ignore */
  }
}

async function revalidateCoreAssets() {
  await Promise.all(
    CORE_ENTRY_ASSETS.map((url) =>
      fetch(url, { cache: "reload" }).catch(() => null)
    )
  );
}

function triggerCacheBustingReplace() {
  if (reloadScheduled) return;
  reloadScheduled = true;
  try {
    const u = new URL(window.location.href);
    u.searchParams.set("_upd", String(Date.now()));
    window.location.replace(u.toString());
  } catch {
    window.location.reload();
  }
}

async function applyAppUpdate() {
  userRequestedReload = true;
  const targetBuild = latestKnownBuild ?? loadedBuild;
  if (targetBuild !== null) {
    try {
      sessionStorage.setItem(UPDATE_TARGET_BUILD_KEY, String(targetBuild));
    } catch {
      /* ignore */
    }
  }

  hideBanner();
  await purgeCaches();
  await unregisterAllServiceWorkers();
  await revalidateCoreAssets();
  triggerCacheBustingReplace();
}

async function registerServiceWorker(options = {}) {
  const skipUpdate = options.skipUpdate === true;
  if (!("serviceWorker" in navigator)) return;
  if (window.location.protocol === "file:") return;

  try {
    if (skipUpdate) {
      const existing = await navigator.serviceWorker.getRegistration("./");
      if (existing) {
        swRegistration = existing;
        return;
      }
    }
    const buildForUrl = loadedBuild ?? getControllerBuild() ?? readLastKnownBuild();
    const swUrl = buildForUrl !== null ? `./sw.js?build=${buildForUrl}` : "./sw.js";
    swRegistration = await navigator.serviceWorker.register(swUrl, {
      scope: "./",
      updateViaCache: "none",
    });
    if (!skipUpdate) {
      await swRegistration.update().catch(() => {});
    }
  } catch {
    /* ignore */
  }
}

function bindAppUpdateUi() {
  if (uiBound) return;
  uiBound = true;

  document.querySelector("#app-update-apply")?.addEventListener("click", () => {
    applyAppUpdate();
  });

  document.querySelector("#app-update-dismiss")?.addEventListener("click", () => {
    if (latestKnownBuild !== null) {
      setDismissedBuild(latestKnownBuild);
    }
    hideBanner();
  });

  document.querySelector("#app-update-check-btn")?.addEventListener("click", () => {
    manualCheckForUpdates();
  });

  updateCheckButtonLabel();

  if (pollTimerId) {
    clearInterval(pollTimerId);
    pollTimerId = null;
  }

  if (isLocalDevHost()) {
    const localCheck = () => {
      if (document.visibilityState !== "visible") return;
      checkForUpdates().catch(() => {});
    };
    document.addEventListener("visibilitychange", localCheck);
    window.addEventListener("focus", localCheck);
    window.addEventListener("pageshow", localCheck);
    window.addEventListener("online", localCheck);
    pollTimerId = window.setInterval(localCheck, LOCAL_POLL_INTERVAL_MS);
    return;
  }

  const prodCheck = () => {
    if (document.visibilityState !== "visible") return;
    if (!shouldRunAutoCheck()) return;
    checkForUpdates().catch(() => {});
  };
  document.addEventListener("visibilitychange", prodCheck);
  window.addEventListener("online", prodCheck);
}

/** 화면 초기화가 끝난 뒤 업데이트 완료 모달 표시 */
export function showSeaAppUpdateCompleteDialogIfNeeded() {
  maybeShowCompleteDialog();
}

export async function initSeaPwaUpdate() {
  const fromUpdateReload = stripUpdQueryFromUrl();
  const pendingTarget = hasPendingUpdateTarget();
  bindAppUpdateUi();

  if (fromUpdateReload || pendingTarget || shouldRunAutoCheck()) {
    const freshBuild = await fetchBuildVersion();
    if (freshBuild !== null) {
      loadedBuild = freshBuild;
      latestKnownBuild = freshBuild;
      writeLastKnownBuild(freshBuild);
      if (!isLocalDevHost()) writeLastCheckAt();
      const ctrlBuild = getControllerBuild();
      if (ctrlBuild !== null && ctrlBuild !== freshBuild) {
        await purgeCaches();
        await unregisterAllServiceWorkers();
      }
      updateCheckButtonLabel();
      maybeShowCompleteDialog();
      await registerServiceWorker();
      return;
    }
  }

  loadedBuild = getControllerBuild() ?? readLastKnownBuild();
  updateCheckButtonLabel();
  maybeShowCompleteDialog();
  await registerServiceWorker({ skipUpdate: true });
}
