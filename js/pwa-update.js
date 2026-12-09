/** 물때첩 — 새 배포 알림·서비스워커 동기화 */

const APP_VERSION_SEEN_KEY = "sea-app-version-seen-build";
const APP_UPDATE_COMPLETE_KEY = "sea-show-update-complete";

let registration = null;
let reloadOnControllerChange = false;
let appVersionPollId = null;
let appUpdateCompleteDialogBound = false;
let registeredTargetBuild = 0;
const watchedRegistrations = new WeakSet();
/** @type {{ cachePrefix?: string } | null} */
let pwaConfig = null;

/** 페이지를 처음 열 때 HTML에 박힌 버전(hydrate로 덮어쓰기 전) */
const embeddedDeployAtLoad = (() => {
  const v = window.SEA_DEPLOY_VERSION;
  if (!v || typeof v !== "object") return null;
  return {
    build: v.build,
    commitSha: v.commitSha || null,
    updatedAt: v.updatedAt || null,
  };
})();

function cachePrefix() {
  return pwaConfig?.cachePrefix || "sea-tide";
}

async function loadPwaConfig() {
  try {
    const res = await fetch("./pwa.config.json", { cache: "no-store" });
    if (res.ok) pwaConfig = await res.json();
  } catch {
    /* ignore */
  }
}

function markAppUpdateCompletePending() {
  try {
    sessionStorage.setItem(APP_UPDATE_COMPLETE_KEY, "1");
  } catch {
    /* ignore */
  }
}

function maybeShowAppUpdateCompleteDialog() {
  try {
    if (sessionStorage.getItem(APP_UPDATE_COMPLETE_KEY) !== "1") return;
    sessionStorage.removeItem(APP_UPDATE_COMPLETE_KEY);
  } catch {
    return;
  }
  const dialog = document.querySelector("#app-update-complete-dialog");
  const okBtn = document.querySelector("#app-update-complete-ok");
  if (!dialog || !okBtn) return;

  if (!appUpdateCompleteDialogBound) {
    appUpdateCompleteDialogBound = true;
    okBtn.addEventListener("click", () => {
      if (dialog.open) dialog.close();
    });
    dialog.addEventListener("cancel", (e) => {
      e.preventDefault();
      dialog.close();
    });
  }

  const banner = document.querySelector("#app-update-banner");
  if (banner) banner.hidden = true;

  if (typeof dialog.showModal === "function") {
    dialog.showModal();
    okBtn.focus();
  }
}

async function fetchJsonMeta(path) {
  try {
    const response = await fetch(`${path}?t=${Date.now()}`, {
      cache: "no-store",
      headers: { "Cache-Control": "no-cache" },
    });
    if (!response.ok) return null;
    const data = await response.json();
    return data?.build != null ? data : null;
  } catch {
    return null;
  }
}

/** version.json(정적)과 /api/app-version을 맞춰 빌드·updatedAt 불일치로 배너가 안 뜨는 것을 막습니다. */
async function fetchAppVersionMeta() {
  const fileMeta = await fetchJsonMeta("./version.json");
  const apiMeta = await fetchJsonMeta("/api/app-version");

  if (fileMeta && apiMeta) {
    const fileBuild = Number(fileMeta.build);
    const apiBuild = Number(apiMeta.build);
    const merged = { ...fileMeta, ...apiMeta };
    if (fileBuild !== apiBuild) {
      // SW·브라우저가 version.json만 오래된 경우가 있어 더 높은 빌드를 신뢰
      const preferApi = Number.isFinite(apiBuild) && apiBuild > fileBuild;
      merged.build = Math.max(fileBuild, apiBuild);
      if (preferApi) {
        merged.updatedAt = apiMeta.updatedAt ?? fileMeta.updatedAt;
        merged.commitSha = apiMeta.commitSha ?? fileMeta.commitSha;
      }
    }
    return merged;
  }
  return fileMeta || apiMeta;
}

function readSeenAppVersion() {
  const raw = localStorage.getItem(APP_VERSION_SEEN_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object") return parsed;
  } catch {
    /* ignore */
  }
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? { build: n } : null;
}

function writeSeenAppVersion(meta) {
  if (!meta?.build) return;
  localStorage.setItem(
    APP_VERSION_SEEN_KEY,
    JSON.stringify({
      build: meta.build,
      commitSha: meta.commitSha || null,
      updatedAt: meta.updatedAt || null,
    })
  );
}

function getLoadedPageDeployVersion() {
  return embeddedDeployAtLoad || getPageDeployVersionFromWindow();
}

function getPageDeployVersionFromWindow() {
  const v = window.SEA_DEPLOY_VERSION;
  if (!v || typeof v !== "object") return null;
  return v;
}

/** 로컬 serve: deploy-version.js 캐시 꼬임 완화 (배포 사이트에서는 seen·SW 기준으로 판단) */
async function hydratePageDeployVersionFromNetwork() {
  if (!isLocalDevHost()) return;
  try {
    const res = await fetch(`./deploy-version.js?h=${Date.now()}`, {
      cache: "no-store",
      headers: { "Cache-Control": "no-cache" },
    });
    if (!res.ok) return;
    const text = await res.text();
    const eq = text.indexOf("=");
    if (eq < 0) return;
    let payload = text.slice(eq + 1).trim();
    if (payload.endsWith(";")) payload = payload.slice(0, -1);
    const parsed = JSON.parse(payload);
    if (parsed && typeof parsed === "object" && parsed.build != null) {
      window.SEA_DEPLOY_VERSION = parsed;
    }
  } catch {
    /* ignore */
  }
}

/** 지금 실행 중인 번들(HTML에 박힌 deploy-version)이 서버보다 오래됐는지 */
function pageBundleIsStale(serverMeta) {
  if (!serverMeta?.build) return false;
  const embedded = getLoadedPageDeployVersion();
  if (!embedded?.build) return false;
  const serverBuild = Number(serverMeta.build);
  const embeddedBuild = Number(embedded.build);
  if (Number.isFinite(serverBuild) && Number.isFinite(embeddedBuild) && serverBuild > embeddedBuild) {
    return true;
  }
  if (serverMeta.commitSha && embedded.commitSha) {
    return serverMeta.commitSha !== embedded.commitSha;
  }
  if (serverMeta.updatedAt && embedded.updatedAt) {
    return serverMeta.updatedAt !== embedded.updatedAt;
  }
  return serverBuild !== embeddedBuild;
}

function isLocalDevHost() {
  const { hostname, protocol } = window.location;
  return protocol.startsWith("http") && (hostname === "localhost" || hostname === "127.0.0.1");
}

/** @param {Record<string, unknown> | null | undefined} meta @param {Record<string, unknown> | null | undefined} seen */
function serverVersionIsNewer(meta, seen) {
  if (!meta?.build || !seen) return false;
  if (meta.commitSha && seen.commitSha) return meta.commitSha !== seen.commitSha;
  if (meta.updatedAt && seen.updatedAt) return meta.updatedAt !== seen.updatedAt;
  return Number(meta.build) !== Number(seen.build);
}

/** 화면에 로드된 deploy-version이 서버와 같으면 이미 최신 콘텐츠 */
function pageBundleIsCurrent(serverMeta) {
  if (!serverMeta?.build) return false;
  const embedded = getLoadedPageDeployVersion();
  if (!embedded?.build) return false;
  if (serverMeta.commitSha && embedded.commitSha && serverMeta.commitSha !== embedded.commitSha) {
    return false;
  }
  if (serverMeta.updatedAt && embedded.updatedAt && serverMeta.updatedAt !== embedded.updatedAt) {
    return false;
  }
  return Number(serverMeta.build) === Number(embedded.build);
}

function shouldPromptAppUpdate(serverMeta) {
  if (!serverMeta?.build) return false;
  const serverBuild = Number(serverMeta.build);
  const seen = readSeenAppVersion();

  // 로컬 serve는 HTML 저장 시 version.json·deploy-version을 함께 올려 pageBundle 비교만으로는 배너가 안 뜸 (버스첩과 동일하게 seen 기준)
  if (isLocalDevHost()) {
    if (!seen) return false;
    return serverVersionIsNewer(serverMeta, seen);
  }

  const controllerBuild = getControllerBuild();
  if (controllerBuild > 0 && serverBuild > controllerBuild) return true;

  if (pageBundleIsStale(serverMeta)) return true;

  if (pageBundleIsCurrent(serverMeta)) {
    return Boolean(seen && serverVersionIsNewer(serverMeta, seen));
  }

  return Boolean(seen && serverVersionIsNewer(serverMeta, seen));
}

function showAppUpdateBanner(meta) {
  const banner = document.querySelector("#app-update-banner");
  if (!banner) return;
  if (document.body.classList.contains("sea-link-share-page")) return;
  if (meta?.build != null) banner.dataset.pendingBuild = String(meta.build);
  if (meta?.commitSha) banner.dataset.pendingSha = meta.commitSha;
  banner.hidden = false;
  banner.removeAttribute("hidden");
  syncServiceWorker().catch(() => {});
}

async function bootstrapAppVersionCheck() {
  await hydratePageDeployVersionFromNetwork();
  const meta = await fetchAppVersionMeta();
  if (!meta?.build) return;
  const seen = readSeenAppVersion();

  if (isLocalDevHost()) {
    if (!seen) {
      writeSeenAppVersion(meta);
      return;
    }
    if (serverVersionIsNewer(meta, seen)) showAppUpdateBanner(meta);
    return;
  }

  if (shouldPromptAppUpdate(meta)) {
    showAppUpdateBanner(meta);
    return;
  }
  if (!shouldPromptAppUpdate(meta) && (pageBundleIsCurrent(meta) || !seen)) {
    writeSeenAppVersion(meta);
  }
}

async function checkAppVersionUpdate() {
  await hydratePageDeployVersionFromNetwork();
  const meta = await fetchAppVersionMeta();
  if (!meta?.build) return;

  if (isLocalDevHost()) {
    const seen = readSeenAppVersion();
    if (!seen) {
      writeSeenAppVersion(meta);
      return;
    }
    if (serverVersionIsNewer(meta, seen)) showAppUpdateBanner(meta);
    return;
  }

  if (shouldPromptAppUpdate(meta)) showAppUpdateBanner(meta);
}

async function purgeInstalledAppCaches() {
  if (!("caches" in window)) return;
  const prefix = cachePrefix();
  try {
    const keys = await caches.keys();
    await Promise.all(
      keys
        .filter((key) => key === prefix || key.startsWith(`${prefix}-`) || key.startsWith("sea-"))
        .map((key) => caches.delete(key))
    );
  } catch (err) {
    console.error(err);
  }
  try {
    const reg = await navigator.serviceWorker?.ready;
    reg?.active?.postMessage({ type: "PURGE_CACHES" });
  } catch {
    /* ignore */
  }
}

async function unregisterAllServiceWorkers() {
  if (!navigator.serviceWorker?.getRegistrations) return;
  try {
    const regs = await navigator.serviceWorker.getRegistrations();
    await Promise.all(regs.map((reg) => reg.unregister()));
  } catch (err) {
    console.error(err);
  }
}

async function applyAppUpdate() {
  markAppUpdateCompletePending();

  const banner = document.querySelector("#app-update-banner");
  const pending = banner?.dataset.pendingBuild;
  const pendingSha = banner?.dataset.pendingSha;
  if (banner) banner.hidden = true;

  await purgeInstalledAppCaches();

  const finish = async () => {
    const meta = await fetchAppVersionMeta();
    if (meta) writeSeenAppVersion(meta);
    else if (pending || pendingSha) {
      writeSeenAppVersion({
        build: pending ? Number(pending) : 0,
        commitSha: pendingSha || null,
      });
    }
    markAppUpdateCompletePending();
    await unregisterAllServiceWorkers();
    const url = new URL(location.href);
    const hash = url.hash;
    url.search = "";
    const buildParam = meta?.build ?? pending ?? String(Date.now());
    url.searchParams.set("v", String(buildParam));
    url.searchParams.set("fresh", "1");
    url.hash = hash;
    location.replace(url.href);
  };

  if (registration) {
    try {
      await registration.update();
    } catch {
      /* ignore */
    }
  }
  if (registration?.waiting) {
    reloadOnControllerChange = false;
    registration.waiting.postMessage({ type: "SKIP_WAITING" });
    window.setTimeout(() => finish(), 400);
    return;
  }
  await finish();
}

function getControllerBuild() {
  const script = navigator.serviceWorker.controller?.scriptURL;
  if (!script) return 0;
  const build = new URL(script, location.href).searchParams.get("build");
  return build ? Number(build) : 0;
}

function watchUpdates(reg) {
  if (watchedRegistrations.has(reg)) return;
  watchedRegistrations.add(reg);

  if (reg.waiting && navigator.serviceWorker.controller) {
    fetchAppVersionMeta().then((info) => {
      if (info && shouldPromptAppUpdate(info)) showAppUpdateBanner(info);
    });
  }

  reg.addEventListener("updatefound", () => {
    const worker = reg.installing;
    if (!worker) return;
    worker.addEventListener("statechange", () => {
      if (worker.state === "installed" && navigator.serviceWorker.controller) {
        syncServiceWorker().catch(() => {});
      }
    });
  });
}

async function syncServiceWorker() {
  const versionInfo = await fetchAppVersionMeta();
  const serverBuild = versionInfo?.build ?? 0;
  const controllerBuild = getControllerBuild();

  if (versionInfo && shouldPromptAppUpdate(versionInfo)) {
    showAppUpdateBanner(versionInfo);
  }

  if (!("serviceWorker" in navigator)) return;
  if (!versionInfo?.build) return;

  const swUrl = `./sw.js?build=${serverBuild}`;
  const shouldRegister =
    !registration || (serverBuild > controllerBuild && serverBuild > registeredTargetBuild);

  if (shouldRegister) {
    registration = await navigator.serviceWorker.register(swUrl, { scope: "./" });
    registeredTargetBuild = serverBuild;
    watchUpdates(registration);
  }

  await registration?.update();
  if (registration) await navigator.serviceWorker.ready;
}

/** 버스첩처럼 화면 초기화가 끝난 뒤 호출 */
export function showSeaAppUpdateCompleteDialogIfNeeded() {
  maybeShowAppUpdateCompleteDialog();
}

function bindAppUpdateUi() {
  document.querySelector("#app-update-apply")?.addEventListener("click", () => {
    applyAppUpdate();
  });
  bootstrapAppVersionCheck().catch(() => {});
  if (appVersionPollId) clearInterval(appVersionPollId);
  const pollMs = isLocalDevHost() ? 3_000 : 20_000;
  appVersionPollId = window.setInterval(() => {
    checkAppVersionUpdate().catch(() => {});
    syncServiceWorker().catch(() => {});
  }, pollMs);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
      checkAppVersionUpdate().catch(() => {});
      syncServiceWorker().catch(() => {});
    }
  });
}

export async function initSeaPwaUpdate() {
  await loadPwaConfig();
  bindAppUpdateUi();
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      if (reloadOnControllerChange) location.reload();
    });
  }
  await syncServiceWorker();
}