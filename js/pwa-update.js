/** 물때첩 — 새 배포 알림·서비스워커 동기화 (version.json 단일 빌드 번호 기준) */

const UPDATE_TARGET_BUILD_KEY = "sea-update-target-build";
const DISMISSED_BUILD_KEY = "sea-update-dismissed-build";
const LOCAL_POLL_INTERVAL_MS = 3_000;
const PROD_POLL_INTERVAL_MS = 5 * 60 * 1000;
const MIN_CHECK_GAP_MS = 60 * 1000;
let lastCheckAt = 0;

function isLocalDevHost() {
  const { hostname, protocol } = window.location;
  return protocol.startsWith("http") && (hostname === "localhost" || hostname === "127.0.0.1");
}

let loadedBuild = null;
let latestKnownBuild = null;
let swRegistration = null;
let userRequestedReload = false;
let reloadScheduled = false;
let pollTimerId = null;
let completeDialogBound = false;
let uiBound = false;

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
  if (!Number.isFinite(targetBuild) || loadedBuild < targetBuild) return;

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

async function checkForUpdates() {
  const nextBuild = await fetchBuildVersion();
  if (nextBuild === null) return;

  if (loadedBuild === null) {
    loadedBuild = nextBuild;
    maybeShowCompleteDialog();
    return;
  }

  if (latestKnownBuild === null || nextBuild > latestKnownBuild) {
    latestKnownBuild = nextBuild;
  }

  if (nextBuild > loadedBuild) {
    if (getDismissedBuild() < nextBuild) {
      showBanner(nextBuild);
    }
    if (swRegistration) {
      swRegistration.update().catch(() => {});
    }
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

function triggerReload() {
  if (reloadScheduled) return;
  reloadScheduled = true;
  window.location.reload();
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

  if (swRegistration) {
    try {
      await swRegistration.update();
    } catch {
      /* ignore */
    }
  }

  if (swRegistration?.waiting) {
    swRegistration.waiting.postMessage({ type: "SKIP_WAITING" });
    window.setTimeout(() => {
      triggerReload();
    }, 1000);
    return;
  }

  triggerReload();
}

async function registerServiceWorker() {
  if (!("serviceWorker" in navigator)) return;
  if (window.location.protocol === "file:") return;

  try {
    const swUrl = loadedBuild !== null ? `./sw.js?build=${loadedBuild}` : "./sw.js";
    swRegistration = await navigator.serviceWorker.register(swUrl, {
      scope: "./",
      updateViaCache: "none",
    });
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      if (userRequestedReload) {
        triggerReload();
      }
    });
    await swRegistration.update().catch(() => {});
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

  const gatedCheck = () => {
    if (document.visibilityState !== "visible") return;
    if (!isLocalDevHost() && Date.now() - lastCheckAt < MIN_CHECK_GAP_MS) return;
    lastCheckAt = Date.now();
    checkForUpdates().catch(() => {});
  };
  document.addEventListener("visibilitychange", gatedCheck);
  window.addEventListener("focus", gatedCheck);
  window.addEventListener("pageshow", gatedCheck);
  window.addEventListener("online", gatedCheck);

  const pollMs = isLocalDevHost() ? LOCAL_POLL_INTERVAL_MS : PROD_POLL_INTERVAL_MS;
  if (pollTimerId) clearInterval(pollTimerId);
  pollTimerId = window.setInterval(() => {
    if (document.visibilityState === "visible") {
      checkForUpdates().catch(() => {});
    }
  }, pollMs);
}

/** 화면 초기화가 끝난 뒤 업데이트 완료 모달 표시 */
export function showSeaAppUpdateCompleteDialogIfNeeded() {
  maybeShowCompleteDialog();
}

export async function initSeaPwaUpdate() {
  bindAppUpdateUi();
  await checkForUpdates();
  await registerServiceWorker();
}
