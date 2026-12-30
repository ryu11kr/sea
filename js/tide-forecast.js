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

export const TIDE_FORECAST_DAYS = 3;

/** @type {Map<string, { at: number, days: unknown[] }>} */
const tideDaysResponseCache = new Map();
const TIDE_CLIENT_CACHE_TTL_MS = 25 * 60 * 1000;
const TIDE_CLIENT_CACHE_MAX = 32;
const TIDE_DAY_PERSISTENT_CACHE_KEY = "sea_tide_day_cache_v1";
const TIDE_DAY_PERSISTENT_TTL_MS = 24 * 60 * 60 * 1000;
const TIDE_DAY_PERSISTENT_MAX = 60;

/** @param {string} sel */
function $(sel) {
  return document.querySelector(sel);
}

/**
 * @param {string} id
 * @param {string} text
 */
export function setDetailSummaryBadge(id, text) {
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

export function formatYmd(d) {
  return (
    String(d.getFullYear()) +
    String(d.getMonth() + 1).padStart(2, "0") +
    String(d.getDate()).padStart(2, "0")
  );
}

export function addDays(base, offset) {
  const d = new Date(base);
  d.setHours(12, 0, 0, 0);
  d.setDate(d.getDate() + offset);
  return d;
}

export function weekdayShort(d) {
  return ["일", "월", "화", "수", "목", "금", "토"][d.getDay()];
}

export function formatKoreanDate(d) {
  return `${d.getFullYear()}년 ${d.getMonth() + 1}월 ${d.getDate()}일`;
}

/** @param {number} index 0=오늘, 1=내일, 2=모레 */
export function relativeForecastDayLabel(index) {
  if (index === 0) return "오늘";
  if (index === 1) return "내일";
  if (index === 2) return "모레";
  return null;
}

/** @param {{ month: number, day: number } | null} lunar */
export function forecastDayTitle(index, date, lunar) {
  const rel = relativeForecastDayLabel(index);
  const detail = `${formatKoreanDate(date)}${formatLunarParen(lunar)}`;
  return rel ? `${rel} · ${detail}` : detail;
}

export function renderImmediateTideRefChart() {
  const noon = new Date();
  noon.setHours(12, 0, 0, 0);
  const lunar = solarToLunar(noon);
  renderTideRefChart(lunar?.day ?? 0);
}

export function removeGoldenTimeLoadingHint() {
  $("#tide-golden-loading")?.remove();
}

export function showGoldenTimeLoadingHint() {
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

export async function fetchTideDaysWithClientCache(lat, lon, ymds) {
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

export function renderTideRefChart(highlightLunarDay) {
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

/** @param {HTMLElement} article */
function appendGoldenToDayArticle(article, goldenDay) {
  if (!goldenDay) return;
  article.append(createGoldenDayBlock(goldenDay.windows || []));
}

export function renderTideForecast(tideResults, dates, point, goldenPayload) {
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

export function buildGoldenTimePayload(tideResults, dates, weather, fishingBatch) {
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

export async function fetchFishingGoldenBatch(lat, lon, ymds) {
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
