import {
  setDetailSummaryBadge,
  weekdayShort,
  relativeForecastDayLabel,
} from "./tide-forecast.js";

export const WEATHER_FORECAST_DAYS = 7;

const TMAP_PLAY_STORE =
  "https://play.google.com/store/apps/details?id=com.skt.tmap.ku&hl=ko";
const TMAP_APP_STORE = "https://apps.apple.com/app/id431589174";

/** @param {string} sel */
function $(sel) {
  return document.querySelector(sel);
}

export function escapeHtml(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** UI용 주소 꼬리말(핀 근처 도로명 등) — 카카오·티맵 검색·저장 시 제거 */
export function scrubAddressAnnotationSuffixes(text) {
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

export function navSearchLabel(point) {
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
export function haversineMeters(lat1, lon1, lat2, lon2) {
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

export function pointNavTarget(point) {
  return {
    lat: Number(point.lat),
    lon: Number(point.lon),
    label: navSearchLabel(point),
  };
}

/** @param {{ lat: number, lon: number, label: string }} target */
export function navTargetLabel(target) {
  const label = String(target.label || "").trim();
  return label.length > 80 ? `${label.slice(0, 77)}…` : label;
}

export function isAndroidUa() {
  return /Android/i.test(navigator.userAgent || "");
}

export function isIosUa() {
  return /iPhone|iPad|iPod/i.test(navigator.userAgent || "");
}

export function isPcUa() {
  return !isAndroidUa() && !isIosUa();
}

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

/**
 * @param {{ lat: number, lon: number, label: string }} target
 * @param {(msg: string) => void} [onPcHint]
 */
export function openTmapNavigation(target, onPcHint) {
  if (isAndroidUa()) {
    window.location.assign(tmapAndroidIntentUrl(target));
    return;
  }
  if (isIosUa()) {
    openIosCustomScheme(tmapIosRouteScheme(target), TMAP_APP_STORE);
    return;
  }
  window.open(TMAP_PLAY_STORE, "_blank", "noopener,noreferrer");
  onPcHint?.("PC에서는 Play 스토어 또는 카카오맵을 이용해 주세요.");
}

/** @param {{ lat: number, lon: number, label: string }} target */
export function kakaoMapHref(target) {
  const name = encodeURIComponent(String(target.label || "목적지").trim() || "목적지");
  return `https://map.kakao.com/link/to/${name},${target.lat},${target.lon}`;
}

/** @param {{ lat: number, lon: number }} parking */
export function parkingListItemKey(parking) {
  return `${Number(parking.lat).toFixed(5)},${Number(parking.lon).toFixed(5)}`;
}

export function clearParkingListActiveState() {
  document.querySelectorAll(".detail-parking-item--active").forEach((el) => {
    el.classList.remove("detail-parking-item--active");
  });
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
    95: "뇌우",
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

export function renderWeather(data) {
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

export async function fetchWeather(lat, lon) {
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
      icon: weatherEmoji(row.code),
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

export async function fetchGeocode(params, options = {}) {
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
