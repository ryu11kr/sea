/** PWA 설치 — iOS Safari · Android Chrome 분기 안내 */

/** 배치 확정 전까지 설치 버튼 숨김 */
const SHOW_INSTALL_BUTTON = true;

const HOME_SCREEN_MARK_KEY = "sea-pwa-home-screen-v1";
const HOME_SCREEN_APP_LABEL = "물때첩";

/** @type {BeforeInstallPromptEvent | null} */
let deferredPrompt = null;
let pwaInstallGuideDialogBound = false;
let pwaRoutedInstallDialogBound = false;

/** @type {(msg: string) => void} */
let notifyStatus = () => {};

/** @typedef {"ios-safari" | "ios-open-safari" | "android-chrome" | "desktop-chrome"} PwaRoutedInstallMode */

function isAppStandaloneInstalled() {
  return (
    window.matchMedia("(display-mode: standalone)").matches || window.navigator.standalone === true
  );
}

function markHomeScreenIfStandalone() {
  if (!isAppStandaloneInstalled()) return;
  try {
    localStorage.setItem(HOME_SCREEN_MARK_KEY, "1");
  } catch {
    /* ignore */
  }
}

function wasHomeScreenUsed() {
  try {
    return localStorage.getItem(HOME_SCREEN_MARK_KEY) === "1";
  } catch {
    return false;
  }
}

function isIosDevice() {
  return /iPhone|iPad|iPod/i.test(navigator.userAgent || "");
}

function isAndroidDevice() {
  return /Android/i.test(navigator.userAgent || "");
}

/** iOS «홈 화면에 추가» — Safari */
function isIosSafariBrowser() {
  const ua = navigator.userAgent || "";
  if (!/iPhone|iPad|iPod/i.test(ua)) return false;
  if (!/Safari/i.test(ua)) return false;
  return !/CriOS|FxiOS|EdgiOS|OPiOS|mercury|DuckDuckGo/i.test(ua);
}

/** Android — Chrome 계열(install prompt·공유 대상) */
function isAndroidChromeBrowser() {
  const ua = navigator.userAgent || "";
  if (!/Android/i.test(ua)) return false;
  if (!/Chrome\/\d+/i.test(ua)) return false;
  return !/SamsungBrowser|EdgA|OPR\/|Firefox|UCBrowser|Whale/i.test(ua);
}

/** 데스크톱 Chrome(엣지·오페라 제외) */
function isDesktopChromeBrowser() {
  const ua = navigator.userAgent || "";
  if (isIosDevice() || isAndroidDevice()) return false;
  if (!/Chrome\/\d+/i.test(ua)) return false;
  return !/Edg\/|OPR\/|Firefox/i.test(ua);
}

/**
 * @returns {PwaRoutedInstallMode | "chrome-prompt" | null}
 */
function getInstallClickFlow() {
  if (isAppStandaloneInstalled()) return null;
  if (isIosDevice()) {
    return isIosSafariBrowser() ? "ios-safari" : "ios-open-safari";
  }
  if (isAndroidDevice()) {
    if (isAndroidChromeBrowser()) return "chrome-prompt";
    return "android-chrome";
  }
  if (isDesktopChromeBrowser()) return "chrome-prompt";
  return "desktop-chrome";
}

function shouldShowInstallButton() {
  markHomeScreenIfStandalone();
  if (!SHOW_INSTALL_BUTTON || isAppStandaloneInstalled()) return false;
  if (isIosDevice() && wasHomeScreenUsed()) return false;
  if (isIosDevice() || isAndroidDevice()) return true;
  if (deferredPrompt || window.__pwaDeferredInstall) return true;
  if (isAndroidChromeBrowser() || isDesktopChromeBrowser()) return true;
  return true;
}

function updateInstallButtonVisibility() {
  const installBtn = document.querySelector("#install-btn");
  if (!installBtn) return;
  installBtn.hidden = !shouldShowInstallButton();
}

function onInstallPromptAvailable(event) {
  deferredPrompt = event || window.__pwaDeferredInstall || null;
  const installBtn = document.querySelector("#install-btn");
  if (installBtn) installBtn.disabled = false;
  updateInstallButtonVisibility();
}

function getManualInstallHint() {
  const flow = getInstallClickFlow();
  if (flow === "ios-safari") {
    return "Safari 하단 공유(↑) → «홈 화면에 추가» → «추가»를 눌러 주세요.";
  }
  if (flow === "ios-open-safari") {
    return "Safari에서 이 주소를 연 뒤 공유 → «홈 화면에 추가»를 눌러 주세요.";
  }
  if (flow === "android-chrome" || flow === "desktop-chrome") {
    return "Chrome에서 이 페이지를 연 뒤 «앱 설치하기»를 눌러 주세요.";
  }
  if (isAndroidDevice()) {
    return "Chrome 메뉴(⋮) → «앱 설치» 또는 «홈 화면에 추가»를 눌러 주세요.";
  }
  return "메뉴에서 «앱 설치» 또는 «홈 화면에 추가»를 눌러 주세요.";
}

/** @param {PwaRoutedInstallMode} mode */
function routedInstallDialogCopy(mode) {
  if (mode === "ios-safari") {
    return {
      title: "Safari에서 설치",
      body:
        "아이폰·아이패드는 <strong>Safari</strong>로 설치합니다.<br><br>" +
        "1. 하단 가운데 <strong>공유(↑)</strong> 버튼을 누릅니다.<br>" +
        "2. <strong>홈 화면에 추가</strong> → <strong>추가</strong>를 누릅니다.<br>" +
        `3. 홈 화면의 <strong>${HOME_SCREEN_APP_LABEL}</strong> 아이콘으로 실행해 주세요.`,
      primaryLabel: "확인",
      primaryAction: "close",
      showCancel: false,
    };
  }
  if (mode === "ios-open-safari") {
    return {
      title: "Safari에서 설치",
      body:
        "지금 브라우저에서는 홈 화면 설치가 제한될 수 있습니다. " +
        "<strong>Safari</strong>에서 이 페이지를 연 뒤, 하단 <strong>공유(↑)</strong> → " +
        "<strong>홈 화면에 추가</strong>를 눌러 주세요.<br><br>" +
        "Chrome 등 다른 앱이면 주소를 복사해 Safari 주소창에 붙여 넣을 수 있습니다.",
      primaryLabel: "주소 복사",
      primaryAction: "copy-link",
      showCancel: true,
    };
  }
  if (mode === "android-chrome") {
    return {
      title: "Chrome에서 설치",
      body:
        "안드로이드는 <strong>Chrome</strong>으로 설치하는 것을 권장합니다. " +
        "갤러리 <strong>공유</strong>로 사진 넣기 등도 Chrome 설치 앱에서 이용하기 쉽습니다.<br><br>" +
        "Chrome을 연 뒤 메뉴(⋮)에서 «앱 설치» 또는 «홈 화면에 추가», " +
        "또는 «앱 설치하기»를 눌러 주세요.",
      primaryLabel: "Chrome에서 열기",
      primaryAction: "open-chrome",
      showCancel: true,
    };
  }
  return {
    title: "Chrome에서 설치",
    body:
      "이 브라우저 대신 <strong>Chrome</strong>에서 설치해 주세요. " +
      "Chrome을 연 뒤 «앱 설치하기» 또는 주소 표시줄의 설치 아이콘을 이용하면 됩니다.",
    primaryLabel: "Chrome에서 열기",
    primaryAction: "open-chrome",
    showCancel: true,
  };
}

function openCurrentPageInChrome() {
  const url = location.href;
  if (isAndroidDevice()) {
    const path = url.replace(/^https?:\/\//, "");
    location.href = `intent://${path}#Intent;scheme=https;package=com.android.chrome;S.browser_fallback_url=${encodeURIComponent(url)};end`;
    return;
  }
  window.location.href = `googlechrome://navigate?url=${encodeURIComponent(url)}`;
}

async function copyCurrentPageUrl() {
  const url = location.href;
  try {
    await navigator.clipboard.writeText(url);
    notifyStatus("주소를 복사했습니다. Safari 주소창에 붙여 넣어 주세요.");
  } catch {
    notifyStatus(url);
  }
}

async function waitForInstallPrompt(maxMs) {
  if (deferredPrompt) return deferredPrompt;
  if ("serviceWorker" in navigator) {
    try {
      await navigator.serviceWorker.ready;
    } catch {
      /* ignore */
    }
  }
  const deadline = Date.now() + maxMs;
  while (!deferredPrompt && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 120));
    if (window.__pwaDeferredInstall) {
      onInstallPromptAvailable(window.__pwaDeferredInstall);
    }
  }
  return deferredPrompt;
}

/** @returns {Promise<"accepted" | "dismissed" | "unavailable">} */
async function triggerPwaInstall() {
  await waitForInstallPrompt(3500);
  if (!deferredPrompt) return "unavailable";
  deferredPrompt.prompt();
  const { outcome } = await deferredPrompt.userChoice;
  deferredPrompt = null;
  window.__pwaDeferredInstall = null;
  updateInstallButtonVisibility();
  const installBtn = document.querySelector("#install-btn");
  if (outcome === "accepted" && installBtn) installBtn.disabled = true;
  else if (installBtn) installBtn.disabled = false;
  if (outcome === "accepted") return "accepted";
  return "dismissed";
}

function bindPwaInstallGuideDialog() {
  const dialog = document.querySelector("#pwa-install-guide-dialog");
  const okBtn = document.querySelector("#pwa-install-guide-ok");
  if (!dialog || !okBtn || pwaInstallGuideDialogBound) return;
  pwaInstallGuideDialogBound = true;
  okBtn.addEventListener("click", () => {
    dialog.dataset.confirmed = "1";
    if (dialog.open) dialog.close();
  });
  dialog.addEventListener("cancel", (event) => {
    event.preventDefault();
    if (dialog.open) dialog.close();
  });
}

function showPwaInstallGuideDialog() {
  return new Promise((resolve) => {
    const dialog = document.querySelector("#pwa-install-guide-dialog");
    const okBtn = document.querySelector("#pwa-install-guide-ok");
    if (!dialog || !okBtn) {
      resolve(true);
      return;
    }
    bindPwaInstallGuideDialog();
    delete dialog.dataset.confirmed;
    const onClose = () => {
      dialog.removeEventListener("close", onClose);
      resolve(dialog.dataset.confirmed === "1");
      delete dialog.dataset.confirmed;
    };
    dialog.addEventListener("close", onClose);
    if (typeof dialog.showModal === "function") {
      dialog.showModal();
      okBtn.focus();
    } else {
      resolve(
        window.confirm("앱을 설치하신 경우에는 설치된 앱에서 서비스를 이용하시길 권장합니다.")
      );
    }
  });
}

function bindPwaRoutedInstallDialog() {
  const dialog = document.querySelector("#pwa-routed-install-dialog");
  const cancelBtn = document.querySelector("#pwa-routed-install-cancel");
  if (!dialog || !cancelBtn || pwaRoutedInstallDialogBound) return;
  pwaRoutedInstallDialogBound = true;
  cancelBtn.addEventListener("click", () => {
    dialog.dataset.confirmed = "0";
    if (dialog.open) dialog.close();
  });
  dialog.addEventListener("cancel", (event) => {
    event.preventDefault();
    dialog.dataset.confirmed = "0";
    if (dialog.open) dialog.close();
  });
}

/**
 * @param {PwaRoutedInstallMode} mode
 * @returns {Promise<boolean>}
 */
function showRoutedInstallDialog(mode) {
  return new Promise((resolve) => {
    const dialog = document.querySelector("#pwa-routed-install-dialog");
    const titleEl = document.querySelector("#pwa-routed-install-title");
    const bodyEl = document.querySelector("#pwa-routed-install-body");
    const primaryBtn = document.querySelector("#pwa-routed-install-primary");
    const cancelBtn = document.querySelector("#pwa-routed-install-cancel");
    if (!dialog || !titleEl || !bodyEl || !primaryBtn || !cancelBtn) {
      resolve(false);
      return;
    }
    bindPwaRoutedInstallDialog();
    const copy = routedInstallDialogCopy(mode);
    titleEl.textContent = copy.title;
    bodyEl.innerHTML = copy.body;
    primaryBtn.textContent = copy.primaryLabel;
    cancelBtn.hidden = !copy.showCancel;

    const onPrimary = async () => {
      if (copy.primaryAction === "open-chrome") {
        dialog.dataset.confirmed = "1";
        if (dialog.open) dialog.close();
        return;
      }
      if (copy.primaryAction === "copy-link") {
        await copyCurrentPageUrl();
        dialog.dataset.confirmed = "1";
        if (dialog.open) dialog.close();
        return;
      }
      dialog.dataset.confirmed = "1";
      if (dialog.open) dialog.close();
    };

    const onClose = () => {
      dialog.removeEventListener("close", onClose);
      primaryBtn.removeEventListener("click", onPrimary);
      const confirmed = dialog.dataset.confirmed === "1";
      resolve(copy.primaryAction === "open-chrome" ? confirmed : true);
      delete dialog.dataset.confirmed;
    };

    delete dialog.dataset.confirmed;
    dialog.addEventListener("close", onClose);
    primaryBtn.addEventListener("click", onPrimary);

    if (typeof dialog.showModal === "function") {
      dialog.showModal();
      primaryBtn.focus();
    } else {
      resolve(window.confirm(copy.title));
    }
  });
}

/** @param {PwaRoutedInstallMode} mode */
async function runRoutedInstall(mode) {
  const proceed = await showRoutedInstallDialog(mode);
  if (!proceed) return;
  if (mode === "ios-safari") return;
  if (mode === "ios-open-safari") return;
  if (mode === "android-chrome" || mode === "desktop-chrome") {
    notifyStatus("Chrome에서 열고 있습니다…");
    try {
      openCurrentPageInChrome();
      notifyStatus("Chrome에서 «앱 설치하기»를 눌러 주세요.");
    } catch (error) {
      notifyStatus(getManualInstallHint());
      console.error(error);
    }
  }
}

async function runChromePromptInstall() {
  const proceed = await showPwaInstallGuideDialog();
  if (!proceed) return;
  notifyStatus("앱 설치를 준비하는 중…");
  try {
    const result = await triggerPwaInstall();
    notifyStatus("");
    if (result === "unavailable") {
      notifyStatus(getManualInstallHint());
    }
  } catch (error) {
    notifyStatus("");
    console.error(error);
  }
}

function bindInstallUi() {
  window.addEventListener("pwa-install-available", () => {
    onInstallPromptAvailable(window.__pwaDeferredInstall);
  });
  window.addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault();
    window.__pwaDeferredInstall = event;
    onInstallPromptAvailable(event);
  });
  if (window.__pwaDeferredInstall) {
    onInstallPromptAvailable(window.__pwaDeferredInstall);
  }

  document.querySelector("#install-btn")?.addEventListener("click", async () => {
    const flow = getInstallClickFlow();
    if (!flow) return;
    if (flow === "ios-safari") {
      await runRoutedInstall("ios-safari");
      return;
    }
    if (flow === "ios-open-safari") {
      await runRoutedInstall("ios-open-safari");
      return;
    }
    if (flow === "android-chrome") {
      await runRoutedInstall("android-chrome");
      return;
    }
    if (flow === "desktop-chrome") {
      await runRoutedInstall("desktop-chrome");
      return;
    }
    await runChromePromptInstall();
  });

  window.addEventListener("appinstalled", () => {
    deferredPrompt = null;
    window.__pwaDeferredInstall = null;
    updateInstallButtonVisibility();
  });

  updateInstallButtonVisibility();
}

/** @param {{ setStatus?: (msg: string) => void }} [opts] */
export function initSeaPwaInstall(opts = {}) {
  if (opts.setStatus) notifyStatus = opts.setStatus;
  bindInstallUi();
}

export function refreshInstallButton() {
  updateInstallButtonVisibility();
}