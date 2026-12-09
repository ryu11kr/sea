/**
 * 국립해양조사원 바다낚시지수 (GetFcstFishingApiServicev2) 프록시
 * 공공데이터포털 「바다낚시지수」 활용신청 + KHOA_SERVICE_KEY (조석과 동일 키 가능)
 */

import {
  fetchDataGoJson,
  normalizeServiceKey,
} from "./_lib/data-go-khoa.js";
import { nearestFishingIndexPlace } from "./_lib/fishing-places.js";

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
      species: { date: null, items: [] },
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
  const debugMode = queryFirst(q.debug) === "1";

  try {
    if (debugMode) {
      const catalogYmd = formatYmdSeoul(new Date());
      const probe = await fetchDataGoJson(FISHING_ENDPOINT, serviceKey, {
        type: "json",
        gubun,
        reqDate: catalogYmd,
        pageNo: "1",
        numOfRows: "5",
        include: "lat,lot",
      });
      const sample = probe.rows.slice(0, 2).map((row) => redactRow(row));
      res.status(200).json({
        configured: true,
        debug: true,
        upstream: { code: probe.resultCode, msg: probe.resultMsg, http: probe.httpStatus, rowCount: probe.rows.length },
        sampleKeys: probe.rows[0] ? Object.keys(probe.rows[0]) : [],
        sample,
        placesParsed: [...placesFromRows(probe.rows).keys()],
      });
      return;
    }

    const place =
      nearestFishingIndexPlace(lat, lon, gubun === "선상" ? "선상" : "갯바위") ||
      pickNearestPlace((await loadPlaceCatalog(serviceKey, gubun)).places, lat, lon);

    if (!place) {
      res.status(200).json({
        configured: true,
        message: "가까운 바다낚시지수 명소를 찾지 못했습니다. 조석·일출 추천만 표시됩니다.",
        days: [],
        species: { date: null, items: [] },
      });
      return;
    }

    const dayPayloads = await Promise.all(
      fishingDates.map((ymd) => fetchSlotsForPlace(serviceKey, gubun, place.name, ymd))
    );
    const days = [];
    /** @type {{ date: string, items: { name: string, todayMaxScore: number | null }[] } | null} */
    let species = null;
    for (let i = 0; i < fishingDates.length; i++) {
      const ymd = fishingDates[i];
      const dayPayload = dayPayloads[i];
      days.push({
        date: ymd,
        slots: dayPayload.slots,
        upstream: dayPayload.slots.length
          ? undefined
          : {
              code: dayPayload.resultCode,
              msg: dayPayload.resultMsg,
              sampleKeys: dayPayload.sampleKeys,
              rowCount: dayPayload.rowCount,
            },
      });
      if (!species?.items?.length && dayPayload.speciesItems.length) {
        species = { date: ymd, items: dayPayload.speciesItems };
      }
    }

    res.status(200).json({
      configured: true,
      place,
      gubun,
      source: "data.go.kr/fcstFishingv2",
      sourceLabel: "국립해양조사원 바다낚시지수",
      species: species || { date: fishingDates[0] || null, items: [] },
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
    { type: "json", gubun, reqDate: catalogYmd, pageNo: "1", numOfRows: "300", include: "lat,lot" },
    { type: "json", gubun, reqDate: catalogYmd, pageNo: "1", numOfRows: "300" },
    { type: "json", gubun, reqDate: catalogYmd, pageNo: "1", numOfRows: "100", include: "lat,lot" },
  ];

  let last = {
    ok: false,
    resultCode: "",
    resultMsg: "",
    httpStatus: 0,
    rows: [],
  };

  /** @type {Record<string, unknown>[]} */
  let bestRows = [];

  for (const params of paramSets) {
    const result = await fetchDataGoJson(FISHING_ENDPOINT, serviceKey, params);
    last = { ...result, ok: result.ok, rows: result.rows };
    if (!result.ok) continue;
    if (result.rows.length > bestRows.length) bestRows = result.rows;

    let places = placesFromRows(result.rows);
    if (places.size > 0) {
      const sampleKeys = result.rows[0] ? Object.keys(result.rows[0]) : [];
      placeCatalogCache = { at: now, gubun, places, sampleKeys };
      return { ok: true, places, sampleKeys };
    }
  }

  if (bestRows.length > 0) {
    const places = await placesFromNamesOnly(serviceKey, gubun, catalogYmd, bestRows);
    if (places.size > 0) {
      const sampleKeys = bestRows[0] ? Object.keys(bestRows[0]) : [];
      placeCatalogCache = { at: now, gubun, places, sampleKeys };
      return { ok: true, places, sampleKeys };
    }
  }

  const rowCount = bestRows.length || last.rows?.length || 0;
  return {
    ok: false,
    places: new Map(),
    resultCode: last.resultCode,
    resultMsg: last.resultMsg,
    httpStatus: last.httpStatus,
    sampleKeys: bestRows[0] ? Object.keys(bestRows[0]) : last.rows[0] ? Object.keys(last.rows[0]) : [],
    rowCount,
    emptyRows: rowCount > 0,
  };
}

/**
 * 목록 응답에 좌표가 없을 때: placeName만 모아 1건 조회해 lat/lot 확보
 * @param {Record<string, unknown>[]} rows
 */
async function placesFromNamesOnly(serviceKey, gubun, catalogYmd, rows) {
  /** @type {Map<string, { name: string, lat: number, lon: number }>} */
  const places = new Map();
  const names = [];
  for (const row of rows) {
    const name = placeNameFromRow(row);
    if (name && !names.includes(name)) names.push(name);
  }

  const tryNames = names.slice(0, 24);
  const BATCH = 4;
  for (let i = 0; i < tryNames.length; i += BATCH) {
    const chunk = tryNames.slice(i, i + BATCH);
    await Promise.all(
      chunk.map(async (name) => {
        const probe = await fetchDataGoJson(FISHING_ENDPOINT, serviceKey, {
          type: "json",
          gubun,
          reqDate: catalogYmd,
          placeName: name,
          pageNo: "1",
          numOfRows: "5",
          include: "lat,lot",
        });
        if (!probe.ok || !probe.rows.length) return;

        for (const row of probe.rows) {
          const coords = placeCoordsFromRow(row);
          const rowName = placeNameFromRow(row) || name;
          if (coords && rowName && !places.has(rowName)) {
            places.set(rowName, { name: rowName, lat: coords.lat, lon: coords.lon });
          }
        }
      })
    );
    if (places.size >= 30) break;
  }
  return places;
}

/** @param {Record<string, unknown>} row */
function redactRow(row) {
  /** @type {Record<string, unknown>} */
  const out = {};
  for (const [k, v] of Object.entries(row)) {
    out[k] = v;
  }
  return out;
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
      speciesItems: [],
      resultCode: result.resultCode,
      resultMsg: result.resultMsg,
      sampleKeys: [],
      rowCount: 0,
    };
  }

  const sampleKeys = result.rows[0] ? Object.keys(result.rows[0]) : [];
  const slots = aggregateSlots(result.rows);
  const speciesItems = aggregateSpeciesFromRows(result.rows);

  return {
    slots,
    speciesItems,
    resultCode: result.resultCode,
    resultMsg: result.resultMsg,
    sampleKeys,
    rowCount: result.rows.length,
  };
}

/**
 * 명소별 대상 어종 목록 (오늘 예보 raw 행 기준)
 * @param {Record<string, unknown>[]} rows
 */
function aggregateSpeciesFromRows(rows) {
  /** @type {Map<string, { name: string, todayMaxScore: number | null }>} */
  const byName = new Map();
  for (const row of rows) {
    const name = String(
      pickField(row, [
        "seafsTgfshNm",
        "seafs_tgfsh_nm",
        "fish",
        "fishName",
        "fishNm",
        "FISH",
        "species",
      ]) || ""
    ).trim();
    if (!name || name === "-" || name === "—") continue;
    const score = parseFishingScore(
      pickField(row, ["totalIndex", "TOTAL_INDEX", "fishingScore", "score", "fishingIndex"])
    );
    const prev = byName.get(name);
    const todayMaxScore = Number.isFinite(score) ? score : null;
    if (!prev) {
      byName.set(name, { name, todayMaxScore });
      continue;
    }
    if (todayMaxScore != null && (prev.todayMaxScore == null || todayMaxScore > prev.todayMaxScore)) {
      byName.set(name, { name, todayMaxScore });
    }
  }
  return [...byName.values()].sort((a, b) => {
    const sa = a.todayMaxScore ?? 0;
    const sb = b.todayMaxScore ?? 0;
    if (sb !== sa) return sb - sa;
    return a.name.localeCompare(b.name, "ko");
  });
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
    const key =
      slot.startMin != null && slot.endMin != null
        ? `${slot.startMin}|${slot.endMin}`
        : `${slot.timeLabel}|${slot.startMin ?? ""}|${slot.endMin ?? ""}`;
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
  const score = parseFishingScore(
    pickField(row, [
      "totalIndex",
      "TOTAL_INDEX",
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
  const noonCd = String(
    pickField(row, ["predcNoonSeCd", "predc_noon_se_cd", "PRED_NOON_SE_CD"]) || ""
  ).trim();
  let timeLabel = String(
    pickField(row, [
      "tdlvHrCn",
      "TDLV_HR_CN",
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
  const tideNote =
    timeLabel && !parseTimeBandFromLabel(timeLabel) && /물|조기|간조|만조/.test(timeLabel)
      ? timeLabel
      : "";
  if (noonCd) {
    const bandLabel = noonSeCdToLabel(noonCd);
    if (bandLabel) {
      timeLabel = tideNote ? `${bandLabel} · ${tideNote}` : bandLabel;
    }
  }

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
    if (startMin == null && noonCd) {
      const block = noonSeCdToBlock(noonCd);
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
    pickField(row, [
      "seafsTgfshNm",
      "seafs_tgfsh_nm",
      "fish",
      "fishName",
      "fishNm",
      "FISH",
      "species",
      "fishKnd",
      "fish_knd",
    ]) || ""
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
function noonSeCdToLabel(cd) {
  const key = normalizeNoonPeriodKey(cd);
  if (!key) return "";
  const labels = ["새벽", "오전", "오후", "저녁", "밤"];
  return labels[key - 1] || "";
}

/** @returns {[number, number] | null} predcNoonSeCd → 대략적 시각(분) */
function noonSeCdToBlock(cd) {
  const key = normalizeNoonPeriodKey(cd);
  if (!key) return null;
  const blocks = [
    [0, 360],
    [360, 720],
    [720, 1080],
    [1080, 1260],
    [1260, 1440],
  ];
  return blocks[key - 1] || null;
}

/**
 * API는 1~5 코드 또는 한글(오전·오후 등)을 섞어 내려옴
 * @param {unknown} cd
 * @returns {number | null} 1~5
 */
function normalizeNoonPeriodKey(cd) {
  const raw = String(cd ?? "").trim();
  if (!raw) return null;
  if (/^[1-5]$/.test(raw)) return Number(raw);
  const aliases = {
    일: 1,
    이: 2,
    삼: 3,
    사: 4,
    오: 5,
    새벽: 1,
    오전: 2,
    오후: 3,
    저녁: 4,
    밤: 5,
  };
  return aliases[raw] ?? null;
}

function placeNameFromRow(row) {
  const direct = pickField(row, [
    "seafsPstnNm",
    "seafs_pstn_nm",
    "placeName",
    "place_name",
    "PLC_NM",
    "plcNm",
    "plcName",
    "spotName",
    "name",
    "fishingPlace",
    "fishing_place",
    "장소명",
    "지명",
    "포인트명",
  ]);
  if (direct) return String(direct).trim();
  return pickFieldByKeyHint(row, ["place", "plc", "spot", "name", "장소", "지명", "명소"], (k) =>
    /score|index|fish|time|date|gubun|구분|어종|시간|지수|점수/i.test(k)
  );
}

/**
 * @param {Record<string, unknown>} row
 */
function placeCoordsFromRow(row) {
  let lat = toNumber(
    pickField(row, [
      "lat",
      "LAT",
      "latitude",
      "Latitude",
      "wdLat",
      "wd_lat",
      "wgsLat",
      "wgs_lat",
      "위도",
    ])
  );
  let lon = toNumber(
    pickField(row, [
      "lot",
      "lon",
      "LOT",
      "LON",
      "longitude",
      "Longitude",
      "wdLot",
      "wd_lot",
      "wgsLon",
      "wgs_lon",
      "경도",
    ])
  );

  if (!Number.isFinite(lat)) {
    lat = toNumber(pickFieldByKeyHint(row, ["lat", "위도"], () => false));
  }
  if (!Number.isFinite(lon)) {
    lon = toNumber(
      pickFieldByKeyHint(row, ["lon", "lot", "lng", "경도"], (k) => /plat|flat|isolat/i.test(k))
    );
  }

  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  return { lat, lon };
}

function pickField(row, keys) {
  for (const k of keys) {
    if (row[k] != null && row[k] !== "") return row[k];
  }
  const lower = Object.fromEntries(
    Object.keys(row).map((key) => [key.toLowerCase(), key])
  );
  for (const k of keys) {
    const hit = lower[String(k).toLowerCase()];
    if (hit && row[hit] != null && row[hit] !== "") return row[hit];
  }
  return undefined;
}

/**
 * @param {Record<string, unknown>} row
 * @param {string[]} hints
 * @param {(key: string) => boolean} [rejectKey]
 */
function pickFieldByKeyHint(row, hints, rejectKey = () => false) {
  for (const [key, val] of Object.entries(row)) {
    if (val == null || val === "") continue;
    if (rejectKey(key)) continue;
    const kl = key.toLowerCase();
    if (hints.some((h) => kl.includes(String(h).toLowerCase()))) {
      return val;
    }
  }
  return undefined;
}

function toNumber(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/** @param {unknown} raw */
function parseFishingScore(raw) {
  if (raw == null || raw === "") return NaN;
  const n = toNumber(raw);
  if (n != null) {
    if (n >= 1 && n <= 5) return Math.round(n);
    if (n > 5 && n <= 10) return Math.round(n);
    if (n > 10 && n <= 100) return Math.min(5, Math.max(1, Math.round(n / 20)));
  }
  const s = String(raw).replace(/\s+/g, "");
  const gradeMap = [
    ["매우좋음", 5],
    ["매우나쁨", 1],
    ["좋음", 4],
    ["보통", 3],
    ["나쁨", 2],
  ];
  for (const [word, val] of gradeMap) {
    if (s.includes(word)) return val;
  }
  return NaN;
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