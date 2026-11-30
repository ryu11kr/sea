/**
 * 국립해양조사원 바다낚시지수 (GetFcstFishingApiServicev2) 프록시
 * 공공데이터포털 「바다낚시지수」 활용신청 + KHOA_SERVICE_KEY (조석과 동일 키 가능)
 */

import {
  fetchDataGoJson,
  normalizeServiceKey,
} from "./_lib/data-go-khoa.js";

const FISHING_ENDPOINT =
  "https://apis.data.go.kr/1192136/fcstFishingv2/GetFcstFishingApiServicev2";

/** @type {{ at: number, gubun: string, places: Map<string, { name: string, lat: number, lon: number }> } | null} */
let placeCatalogCache = null;
const PLACE_CATALOG_TTL_MS = 6 * 60 * 60 * 1000;

export default async function handler(req, res) {
  if (req.method !== "GET") {
    res.status(405).json({ error: "method_not_allowed" });
    return;
  }

  const q = mergeRequestQuery(req);
  const lat = parseCoord(q, ["lat", "latitude", "y"]);
  const lon = parseCoord(q, ["lon", "longitude", "lot", "x"]);
  const gubun = String(queryFirst(q.gubun) || "갯바위").trim() || "갯바위";
  const reqDate = String(queryFirst(q.date) || "").replace(/-/g, "");
  const datesParam = String(queryFirst(q.dates) || "").trim();

  if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
    res.status(400).json({
      error: "invalid_params",
      need: "lat, lon",
      hint: "위도·경도는 반드시 숫자(소수 가능)입니다. 예: lat=35.158&lon=129.160",
      example:
        "/api/fishing-golden?lat=35.158&lon=129.160&dates=20251130,20251201,20251202",
      received: {
        lat: queryFirst(q.lat) ?? null,
        lon: queryFirst(q.lon) ?? null,
      },
    });
    return;
  }

  const serviceKey = normalizeServiceKey(
    process.env.KHOA_SERVICE_KEY || process.env.DATA_GO_KR_SERVICE_KEY || ""
  );

  if (!serviceKey) {
    res.status(200).json({
      configured: false,
      message:
        "KHOA_SERVICE_KEY 설정 후, 공공데이터포털 「바다낚시지수」 활용승인이 있으면 지수 기반 황금시간을 표시합니다.",
      days: [],
    });
    return;
  }

  const dateList = datesParam
    ? datesParam
        .split(",")
        .map((d) => String(d).trim().replace(/-/g, ""))
        .filter((d) => d.length === 8)
        .slice(0, 3)
    : reqDate.length === 8
      ? [reqDate]
      : [formatYmdSeoul(new Date())];

  const fishingDates = normalizeFishingDateList(dateList);

  try {
    const catalog = await loadPlaceCatalog(serviceKey, gubun);
    if (!catalog.ok) {
      res.status(200).json({
        configured: true,
        message: fishingApiUserMessage(catalog.resultMsg, catalog.resultCode),
        upstream: { code: catalog.resultCode, http: catalog.httpStatus },
        days: [],
        hint:
          "조석(/api/tide)과 달리 바다낚시지수는 오늘부터 약 7일 예보만 조회됩니다. 날짜는 YYYYMMDD 숫자 8자리.",
      });
      return;
    }

    const place = pickNearestPlace(catalog.places, lat, lon);
    if (!place) {
      res.status(200).json({
        configured: true,
        message: "가까운 바다낚시지수 명소를 찾지 못했습니다. 조석·일출 추천만 표시됩니다.",
        days: [],
        upstream: { sampleKeys: catalog.sampleKeys },
      });
      return;
    }

    const days = [];
    for (const ymd of fishingDates) {
      const dayPayload = await fetchSlotsForPlace(serviceKey, gubun, place.name, ymd);
      days.push({
        date: ymd,
        slots: dayPayload.slots,
        upstream: dayPayload.slots.length
          ? undefined
          : { code: dayPayload.resultCode, msg: dayPayload.resultMsg, sampleKeys: dayPayload.sampleKeys },
      });
    }

    res.status(200).json({
      configured: true,
      place,
      gubun,
      source: "data.go.kr/fcstFishingv2",
      sourceLabel: "국립해양조사원 바다낚시지수",
      days,
    });
  } catch (err) {
    res.status(502).json({
      error: "fetch_failed",
      message: String(err?.message || err),
      configured: true,
      days: [],
    });
  }
}

/** 바다낚시지수용: 오늘~6일만 (조석과 달리 장기·과거 날짜 불가) */
function normalizeFishingDateList(dateList) {
  const today = formatYmdSeoul(new Date());
  const allowed = (dateList || []).filter((d) => isYmdWithinFishingWindow(d, today));
  if (allowed.length) return allowed.slice(0, 3);
  return [today, addYmdDays(today, 1), addYmdDays(today, 2)];
}

function isYmdWithinFishingWindow(ymd, todayYmd) {
  if (!/^\d{8}$/.test(String(ymd))) return false;
  const diff = ymdDiffDays(todayYmd, ymd);
  return diff >= 0 && diff <= 6;
}

function ymdDiffDays(fromYmd, toYmd) {
  const a = ymdToDate(fromYmd);
  const b = ymdToDate(toYmd);
  if (!a || !b) return 999;
  return Math.round((b - a) / 86400000);
}

function ymdToDate(ymd) {
  const s = String(ymd);
  if (s.length !== 8) return null;
  const y = Number(s.slice(0, 4));
  const m = Number(s.slice(4, 6));
  const d = Number(s.slice(6, 8));
  return new Date(Date.UTC(y, m - 1, d));
}

function addYmdDays(ymd, days) {
  const dt = ymdToDate(ymd);
  if (!dt) return ymd;
  dt.setUTCDate(dt.getUTCDate() + days);
  const y = dt.getUTCFullYear();
  const m = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const d = String(dt.getUTCDate()).padStart(2, "0");
  return `${y}${m}${d}`;
}

function fishingApiUserMessage(resultMsg, resultCode) {
  const msg = String(resultMsg || "").trim();
  if (/NODATA|NO_DATA|03/.test(`${msg}${resultCode}`)) {
    return "바다낚시지수: 해당 날짜·조건에 데이터가 없습니다. 오늘~7일·갯바위 기준이며 조석 API와 날짜 범위가 다릅니다.";
  }
  if (msg) return msg;
  return "바다낚시지수 목록을 가져오지 못했습니다.";
}

function formatYmdSeoul(d) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Seoul",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(d);
  const y = parts.find((p) => p.type === "year")?.value;
  const m = parts.find((p) => p.type === "month")?.value;
  const day = parts.find((p) => p.type === "day")?.value;
  return `${y}${m}${day}`;
}

/**
 * @param {number} lat1
 * @param {number} lon1
 * @param {number} lat2
 * @param {number} lon2
 */
function haversineKm(lat1, lon1, lat2, lon2) {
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

/**
 * @param {string} serviceKey
 * @param {string} gubun
 */
async function loadPlaceCatalog(serviceKey, gubun) {
  const now = Date.now();
  if (
    placeCatalogCache &&
    placeCatalogCache.gubun === gubun &&
    now - placeCatalogCache.at < PLACE_CATALOG_TTL_MS
  ) {
    return { ok: true, places: placeCatalogCache.places, sampleKeys: placeCatalogCache.sampleKeys };
  }

  const catalogYmd = formatYmdSeoul(new Date());
  /** @type {Record<string, string>[]} */
  const paramSets = [
    { type: "json", gubun, reqDate: catalogYmd, pageNo: "1", numOfRows: "120", include: "lat,lot" },
    { type: "json", gubun, reqDate: catalogYmd, pageNo: "1", numOfRows: "120" },
    { type: "json", gubun, reqDate: catalogYmd, pageNo: "1", numOfRows: "50", include: "lat,lot" },
  ];

  let last = {
    ok: false,
    resultCode: "",
    resultMsg: "",
    httpStatus: 0,
    rows: [],
  };

  for (const params of paramSets) {
    const result = await fetchDataGoJson(FISHING_ENDPOINT, serviceKey, params);
    last = result;
    if (!result.ok) continue;

    /** @type {Map<string, { name: string, lat: number, lon: number }>} */
    const places = placesFromRows(result.rows);
    if (places.size > 0) {
      const sampleKeys = result.rows[0] ? Object.keys(result.rows[0]) : [];
      placeCatalogCache = { at: now, gubun, places, sampleKeys };
      return { ok: true, places, sampleKeys };
    }
  }

  return {
    ok: false,
    places: new Map(),
    resultCode: last.resultCode,
    resultMsg: last.resultMsg,
    httpStatus: last.httpStatus,
    sampleKeys: last.rows[0] ? Object.keys(last.rows[0]) : [],
  };
}

/**
 * @param {Record<string, unknown>[]} rows
 */
function placesFromRows(rows) {
  /** @type {Map<string, { name: string, lat: number, lon: number }>} */
  const places = new Map();
  for (const row of rows) {
    const coords = placeCoordsFromRow(row);
    const name = placeNameFromRow(row);
    if (!coords || !name) continue;
    if (!places.has(name)) {
      places.set(name, { name, lat: coords.lat, lon: coords.lon });
    }
  }
  return places;
}

/**
 * @param {Map<string, { name: string, lat: number, lon: number }>} places
 */
function pickNearestPlace(places, lat, lon) {
  let best = null;
  let bestKm = Infinity;
  for (const p of places.values()) {
    const km = haversineKm(lat, lon, p.lat, p.lon);
    if (km < bestKm) {
      bestKm = km;
      best = {
        name: p.name,
        lat: p.lat,
        lon: p.lon,
        distanceKm: Math.round(km * 10) / 10,
      };
    }
  }
  return best;
}

/**
 * @param {string} serviceKey
 * @param {string} gubun
 * @param {string} placeName
 * @param {string} ymd
 */
async function fetchSlotsForPlace(serviceKey, gubun, placeName, ymd) {
  const params = {
    type: "json",
    gubun,
    reqDate: ymd,
    placeName,
    pageNo: "1",
    numOfRows: "300",
  };

  const result = await fetchDataGoJson(FISHING_ENDPOINT, serviceKey, params);
  if (!result.ok) {
    return {
      slots: [],
      resultCode: result.resultCode,
      resultMsg: result.resultMsg,
      sampleKeys: [],
    };
  }

  const sampleKeys = result.rows[0] ? Object.keys(result.rows[0]) : [];
  const slots = aggregateSlots(result.rows);

  return {
    slots,
    resultCode: result.resultCode,
    resultMsg: result.resultMsg,
    sampleKeys,
  };
}

/**
 * 어종별 행이 여러 줄일 수 있어 시간대별 최고 지수만 유지
 * @param {Record<string, unknown>[]} rows
 */
function aggregateSlots(rows) {
  /** @type {Map<string, { timeLabel: string, score: number, startMin: number | null, endMin: number | null, indexLabel: string, fish: string }>} */
  const byKey = new Map();

  for (const row of rows) {
    const slot = mapRowToSlot(row);
    if (!slot || !Number.isFinite(slot.score)) continue;
    const key = `${slot.timeLabel}|${slot.startMin ?? ""}|${slot.endMin ?? ""}`;
    const prev = byKey.get(key);
    if (!prev || slot.score > prev.score) {
      byKey.set(key, slot);
    }
  }

  return [...byKey.values()].sort((a, b) => (a.startMin ?? 0) - (b.startMin ?? 0));
}

/**
 * @param {Record<string, unknown>} row
 */
function mapRowToSlot(row) {
  const score = toNumber(
    pickField(row, [
      "fishingScore",
      "FISHING_SCORE",
      "fishing_score",
      "score",
      "fishingIndex",
      "FISHING_INDEX",
      "index",
      "idx",
    ])
  );
  const timeLabel = String(
    pickField(row, [
      "timeZone",
      "time_zone",
      "TIME_ZONE",
      "timeNm",
      "time_nm",
      "TIME_NM",
      "time",
      "TIME",
      "fcstTime",
      "TM",
    ]) || ""
  ).trim();

  const startHour = toNumber(
    pickField(row, ["startHour", "bgngHour", "stHour", "start_hr", "bgng_hr", "BEGIN_HOUR"])
  );
  const endHour = toNumber(
    pickField(row, ["endHour", "edHour", "end_hr", "END_HOUR", "endH"])
  );

  let startMin = null;
  let endMin = null;
  if (Number.isFinite(startHour) && Number.isFinite(endHour)) {
    startMin = Math.round(startHour * 60);
    endMin = Math.round(endHour * 60);
  } else {
    const fromLabel = parseTimeBandFromLabel(timeLabel);
    if (fromLabel) {
      startMin = fromLabel.start;
      endMin = fromLabel.end;
    }
    const code = pickField(row, ["timeCd", "time_cd", "TIME_CD", "timeCode"]);
    if (startMin == null && code != null) {
      const block = threeHourBlockFromCode(code);
      if (block) {
        startMin = block[0];
        endMin = block[1];
      }
    }
  }

  const indexLabel = String(
    pickField(row, ["index", "indexNm", "INDEX", "fishingIndex", "fishing_index"]) || ""
  ).trim();
  const fish = String(
    pickField(row, ["fish", "fishName", "fishNm", "FISH", "species", "fishKnd", "fish_knd"]) || ""
  ).trim();

  return {
    timeLabel: timeLabel || (startMin != null ? formatBand(startMin, endMin) : ""),
    score: score ?? NaN,
    startMin,
    endMin,
    indexLabel,
    fish,
  };
}

function formatBand(startMin, endMin) {
  const fmt = (m) => {
    const h = Math.floor(m / 60);
    const min = m % 60;
    return `${String(h).padStart(2, "0")}:${String(min).padStart(2, "0")}`;
  };
  if (endMin != null && endMin > startMin) return `${fmt(startMin)}~${fmt(endMin)}`;
  return fmt(startMin);
}

/**
 * @param {Record<string, unknown>} row
 */
function placeNameFromRow(row) {
  return String(
    pickField(row, ["placeName", "place_name", "PLC_NM", "plcNm", "name", "spotName"]) || ""
  ).trim();
}

/**
 * @param {Record<string, unknown>} row
 */
function placeCoordsFromRow(row) {
  const lat = toNumber(pickField(row, ["lat", "LAT", "latitude", "wdLat", "wd_lat"]));
  const lon = toNumber(
    pickField(row, ["lot", "lon", "LOT", "LON", "longitude", "wdLot", "wd_lot"])
  );
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  return { lat, lon };
}

function pickField(row, keys) {
  for (const k of keys) {
    if (row[k] != null && row[k] !== "") return row[k];
  }
  return undefined;
}

function toNumber(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/** @returns {[number, number] | null} */
function threeHourBlockFromCode(code) {
  const n = Number(code);
  const blocks = [
    [0, 180],
    [180, 360],
    [360, 540],
    [540, 720],
    [720, 900],
    [900, 1080],
    [1080, 1260],
    [1260, 1440],
  ];
  if (Number.isInteger(n) && n >= 1 && n <= 8) return blocks[n - 1];
  return null;
}

/**
 * @param {string} text
 */
/**
 * @param {import("http").IncomingMessage & { query?: Record<string, string | string[] | undefined>; url?: string }} req
 */
function mergeRequestQuery(req) {
  /** @type {Record<string, string | string[] | undefined>} */
  const out = { ...(req.query || {}) };
  const rawUrl = req.url || "";
  try {
    const path = rawUrl.startsWith("http") ? rawUrl : `http://127.0.0.1${rawUrl}`;
    const u = new URL(path);
    u.searchParams.forEach((value, key) => {
      if (out[key] == null || out[key] === "") out[key] = value;
    });
  } catch {
    /* ignore */
  }
  return out;
}

function queryFirst(v) {
  if (v == null || v === "") return undefined;
  if (Array.isArray(v)) return v[0];
  return String(v);
}

/**
 * @param {Record<string, string | string[] | undefined>} q
 * @param {string[]} keys
 */
function parseCoord(q, keys) {
  for (const key of keys) {
    const raw = queryFirst(q[key]);
    if (raw == null || raw === "") continue;
    const n = Number(String(raw).trim().replace(/,/g, ""));
    if (Number.isFinite(n)) return n;
  }
  return NaN;
}

function parseTimeBandFromLabel(text) {
  if (!text) return null;
  const s = String(text).trim();
  const range = s.match(/(\d{1,2}):(\d{2})\s*[-~]\s*(\d{1,2}):(\d{2})/);
  if (range) {
    const a = Number(range[1]) * 60 + Number(range[2]);
    const b = Number(range[3]) * 60 + Number(range[4]);
    if (b > a) return { start: a, end: b };
  }
  const kor = s.match(/(\d{1,2})\s*시\s*[~\-–]\s*(\d{1,2})\s*시/);
  if (kor) {
    const a = Number(kor[1]) * 60;
    const b = Number(kor[2]) * 60;
    if (b > a) return { start: a, end: b };
  }
  const single = s.match(/^(\d{1,2}):(\d{2})$/);
  if (single) {
    const a = Number(single[1]) * 60 + Number(single[2]);
    return { start: a, end: Math.min(a + 3 * 60, 24 * 60) };
  }
  return null;
}