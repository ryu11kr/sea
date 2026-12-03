/** @typedef {{ title: string, address: string, lat: number, lon: number, kind?: string }} GeoResult */

const GEO_SEARCH_LIMIT = 30;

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
 * @param {Record<string, unknown> | null | undefined} road
 * @param {Record<string, unknown> | null | undefined} land
 */
function kakaoFormatAddressLine(road, land) {
  const roadLine = String(road?.address_name || "").trim();
  const landLine = String(land?.address_name || "").trim();
  let line = roadLine || landLine;
  const building = String(road?.building_name || "").trim();
  if (building && line && !line.includes(building)) {
    line = `${line} (${building})`;
  }
  return line;
}

/**
 * @param {string} compact
 */
function looksLikeRoadAddress(compact) {
  return /[가-힣](?:대로|로|길)\d/.test(compact) || /\d+[가-힣]*(?:대로|로|길)/.test(compact);
}

const NOMINATIM_HEADERS = { "User-Agent": "SeaTidePWA/1.0 (sea.uxpwa.com)" };

/** @param {string} line */
function nominatimLineHasRoadHint(line) {
  const t = String(line || "").replace(/\s+/g, "");
  return /[가-힣\d]*(?:대로|로|길)\d|[가-힣\d]+(?:대로|로|길)/.test(t);
}

/** @param {string} displayName */
function nominatimRoadHintFromDisplay(displayName) {
  const full = String(displayName || "").trim();
  if (!full) return "";
  const parts = full.split(",").map((s) => s.trim()).filter(Boolean);
  for (const p of parts) {
    if (nominatimLineHasRoadHint(p)) return p;
  }
  if (nominatimLineHasRoadHint(full)) return parts.slice(0, 4).join(", ");
  return "";
}

/**
 * @param {string} kakaoKey
 * @param {number} lat
 * @param {number} lon
 */
async function fetchKakaoCoord2Address(kakaoKey, lat, lon) {
  const headers = { Authorization: `KakaoAK ${kakaoKey}` };
  const r = await fetch(
    `https://dapi.kakao.com/v2/local/geo/coord2address.json?x=${lon}&y=${lat}&input_coord=WGS84`,
    { headers }
  );
  const data = await r.json();
  const doc = data.documents?.[0];
  const roadOnly = doc ? kakaoFormatAddressLine(doc.road_address, null) : "";
  const landOnly = String(doc?.address?.address_name || "").trim();
  const line = roadOnly || (doc ? kakaoFormatAddressLine(doc.road_address, doc.address) : "") || landOnly;
  return { ok: r.ok, data, doc, roadOnly, landOnly, line };
}

/**
 * 바다·갯바위 등 도로명이 없는 좌표 — 주변을 조금씩 옮겨 가장 가까운 도로명역지오
 * @param {string} kakaoKey
 * @param {number} lat
 * @param {number} lon
 */
async function kakaoNearestRoadAt(kakaoKey, lat, lon) {
  const latRad = (lat * Math.PI) / 180;
  const meterToLat = 1 / 111320;
  const meterToLon = 1 / (111320 * Math.max(0.2, Math.cos(latRad)));
  const radiiM = [25, 50, 100, 200, 400, 700];
  const dirs = 8;
  /** @type {{ road: string, km: number } | null} */
  let closest = null;

  for (const meters of radiiM) {
    const dLat = meters * meterToLat;
    const dLon = meters * meterToLon;
    for (let i = 0; i < dirs; i++) {
      const a = (i * Math.PI * 2) / dirs;
      const tLat = lat + dLat * Math.cos(a);
      const tLon = lon + dLon * Math.sin(a);
      const hit = await fetchKakaoCoord2Address(kakaoKey, tLat, tLon);
      if (!hit.roadOnly) continue;
      const km = haversineKm(lat, lon, tLat, tLon);
      if (!closest || km < closest.km) closest = { road: hit.roadOnly, km };
    }
    if (closest) break;
  }
  return closest;
}

/**
 * @param {number} lat
 * @param {number} lon
 */
async function nominatimReverseDisplay(lat, lon) {
  const rev = await fetch(
    `https://nominatim.openstreetmap.org/reverse?lat=${lat}&lon=${lon}&format=json&zoom=18&accept-language=ko`,
    { headers: NOMINATIM_HEADERS }
  );
  const nom = await rev.json();
  return String(nom.display_name || "").trim();
}

/**
 * @param {number} lat
 * @param {number} lon
 */
async function nominatimNearestRoadAt(lat, lon) {
  const exact = await nominatimReverseDisplay(lat, lon);
  const exactRoad = nominatimRoadHintFromDisplay(exact);
  if (exactRoad) return { road: exactRoad, km: 0 };

  const latRad = (lat * Math.PI) / 180;
  const meterToLat = 1 / 111320;
  const meterToLon = 1 / (111320 * Math.max(0.2, Math.cos(latRad)));
  const radiiM = [40, 90, 180, 350];
  const dirs = 8;
  /** @type {{ road: string, km: number } | null} */
  let closest = null;

  for (const meters of radiiM) {
    const dLat = meters * meterToLat;
    const dLon = meters * meterToLon;
    for (let i = 0; i < dirs; i++) {
      const a = (i * Math.PI * 2) / dirs;
      const tLat = lat + dLat * Math.cos(a);
      const tLon = lon + dLon * Math.sin(a);
      const line = await nominatimReverseDisplay(tLat, tLon);
      const road = nominatimRoadHintFromDisplay(line);
      if (!road) continue;
      const km = haversineKm(lat, lon, tLat, tLon);
      if (!closest || km < closest.km) closest = { road, km };
    }
    if (closest) break;
  }
  return closest;
}

/**
 * @param {string} q
 * @returns {string[]}
 */
function buildSearchVariants(q) {
  const variants = [];
  const add = (s) => {
    const t = String(s || "").trim();
    if (t && !variants.includes(t)) variants.push(t);
  };

  add(q);
  const compact = q.replace(/\s+/g, "");
  if (compact !== q) add(compact);

  const roadNum = compact.match(/^(.+?(?:대로|로|길))(\d[\d-]*)$/);
  if (roadNum) {
    add(`${roadNum[1]} ${roadNum[2]}`);
  }

  return variants;
}

/**
 * @param {string} s
 */
function normKey(s) {
  return String(s || "")
    .replace(/\s+/g, "")
    .toLowerCase();
}

/**
 * @param {GeoResult[]} list
 * @param {string} q
 * @returns {GeoResult[]}
 */
/**
 * @param {GeoResult[]} list
 * @param {string} q
 * @param {{ originLat?: number, originLon?: number, limit?: number }} [opts]
 */
function dedupeAndRank(list, q, opts = {}) {
  const nq = normKey(q);
  const seen = new Set();
  const out = [];

  for (const r of list) {
    if (!Number.isFinite(r.lat) || !Number.isFinite(r.lon)) continue;
    const key = `${r.lat.toFixed(5)},${r.lon.toFixed(5)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(r);
  }

  const score = (r) => {
    const title = normKey(r.title);
    const addr = normKey(r.address);
    let s = 20;
    if (r.kind === "road_address") s += 35;
    if (addr === nq) s += 120;
    else if (addr.includes(nq)) s += 95;
    if (title === nq) s += 100;
    else if (title.startsWith(nq)) s += 85;
    else if (title.includes(nq)) s += 70;
    return s;
  };

  const limit = opts.limit ?? GEO_SEARCH_LIMIT;
  const originLat = opts.originLat;
  const originLon = opts.originLon;
  const hasOrigin = Number.isFinite(originLat) && Number.isFinite(originLon);

  const ranked = out.sort((a, b) => {
    const sa = score(a);
    const sb = score(b);
    if (sa - sb >= 25 || sb - sa >= 25) return sb - sa;
    if (hasOrigin) {
      const da = haversineKm(originLat, originLon, a.lat, a.lon);
      const db = haversineKm(originLat, originLon, b.lat, b.lon);
      if (da !== db) return da - db;
    }
    return sb - sa;
  });

  return ranked.slice(0, limit);
}

/**
 * @param {string} kakaoKey
 * @param {string} query
 * @returns {Promise<GeoResult[]>}
 */
/**
 * @param {Response} res
 */
async function readKakaoError(res) {
  try {
    const data = await res.json();
    return data?.message || data?.msg || `HTTP ${res.status}`;
  } catch {
    return `HTTP ${res.status}`;
  }
}

/**
 * @param {string} kakaoKey
 * @param {string} query
 * @returns {Promise<{ results: GeoResult[], errors: string[] }>}
 */
/**
 * @param {string} kakaoKey
 * @param {string} query
 * @param {{ roadFocus?: boolean }} [opts]
 */
async function kakaoSearch(kakaoKey, query, opts = {}) {
  const headers = { Authorization: `KakaoAK ${kakaoKey}` };
  const collected = /** @type {GeoResult[]} */ ([]);
  const errors = /** @type {string[]} */ ([]);
  const roadFocus = Boolean(opts.roadFocus);
  const originLat = Number(opts.originLat);
  const originLon = Number(opts.originLon);
  const hasOrigin = Number.isFinite(originLat) && Number.isFinite(originLon);

  const pushKeywordDocs = (documents) => {
    for (const d of documents || []) {
      const addr = String(d.road_address_name || d.address_name || "").trim();
      collected.push({
        title: d.place_name,
        address: addr || d.place_name,
        lat: Number(d.y),
        lon: Number(d.x),
        kind: "place",
      });
    }
  };

  const fetchKeyword = async (extraQuery = "") => {
    const url = `https://dapi.kakao.com/v2/local/search/keyword.json?query=${encodeURIComponent(query)}&size=${roadFocus ? 8 : 15}${extraQuery}`;
    const keyword = await fetch(url, { headers });
    if (keyword.ok) {
      const data = await keyword.json();
      pushKeywordDocs(data.documents);
    } else {
      errors.push(`keyword: ${await readKakaoError(keyword)}`);
    }
  };

  const pushAddressDoc = (d) => {
    const road = d.road_address;
    const land = d.address;
    const addr = kakaoFormatAddressLine(road, land);
    const lat = Number(road?.y ?? land?.y);
    const lon = Number(road?.x ?? land?.x);
    const building = String(road?.building_name || "").trim();
    const title = building || addr || query;
    if (Number.isFinite(lat) && Number.isFinite(lon) && addr) {
      collected.push({
        title,
        address: addr,
        lat,
        lon,
        kind: "road_address",
      });
    }
  };

  const analyzeTypes = roadFocus ? ["exact", "similar"] : ["similar"];
  for (const analyzeType of analyzeTypes) {
    const address = await fetch(
      `https://dapi.kakao.com/v2/local/search/address.json?query=${encodeURIComponent(query)}&size=${roadFocus ? 15 : 10}&analyze_type=${analyzeType}`,
      { headers }
    );
    if (address.ok) {
      const data = await address.json();
      for (const d of data.documents || []) pushAddressDoc(d);
    } else {
      errors.push(`address(${analyzeType}): ${await readKakaoError(address)}`);
    }
  }

  if (!roadFocus || collected.length === 0) {
    if (hasOrigin) {
      await fetchKeyword(`&x=${originLon}&y=${originLat}&sort=distance&radius=30000`);
    }
    await fetchKeyword("");
  }

  return { results: collected, errors };
}

/**
 * @param {string} q
 * @returns {Promise<GeoResult[]>}
 */
async function nominatimSearch(q) {
  const nom = await fetch(
    `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(q)}&format=json&limit=10&countrycodes=kr`,
    { headers: { "User-Agent": "SeaTidePWA/1.0 (sea.uxpwa.com)" } }
  );
  const list = await nom.json();
  return (list || []).map((d) => ({
    title: d.display_name.split(",")[0],
    address: d.display_name,
    lat: Number(d.lat),
    lon: Number(d.lon),
  }));
}

/**
 * 한국 근해 bbox — 보조 검색
 * @param {string} q
 * @returns {Promise<GeoResult[]>}
 */
async function photonSearch(q) {
  const r = await fetch(
    `https://photon.komoot.io/api/?q=${encodeURIComponent(q)}&lang=ko&limit=10&bbox=124.5,33,131.5,39.5`
  );
  if (!r.ok) return [];
  const data = await r.json();
  return (data.features || [])
    .map((f) => {
      const p = f.properties || {};
      const name = p.name || p.street || p.city || p.locality || q;
      const addr = [p.state, p.city, p.street, p.housenumber].filter(Boolean).join(" ");
      const coords = f.geometry?.coordinates || [];
      return {
        title: String(name),
        address: addr || String(name),
        lat: Number(coords[1]),
        lon: Number(coords[0]),
      };
    })
    .filter((x) => Number.isFinite(x.lat) && Number.isFinite(x.lon));
}

/**
 * @param {string} q
 * @param {string} kakaoKey
 * @returns {Promise<{ provider: string, results: GeoResult[] }>}
 */
async function searchPlaces(q, kakaoKey, geoOpts = {}) {
  const variants = buildSearchVariants(q);
  const compact = q.replace(/\s+/g, "");
  const roadFocus = looksLikeRoadAddress(compact);
  let provider = kakaoKey ? "kakao" : "nominatim";
  const merged = /** @type {GeoResult[]} */ ([]);
  /** @type {string[]} */
  const kakaoErrors = [];

  if (kakaoKey) {
    const orderedVariants = roadFocus
      ? [...new Set([variants.find((v) => v.includes(" ")) || variants[0], ...variants])]
      : variants;
    for (const variant of orderedVariants) {
      const { results: part, errors } = await kakaoSearch(kakaoKey, variant, {
        roadFocus: roadFocus && variant === orderedVariants[0],
        originLat: geoOpts.originLat,
        originLon: geoOpts.originLon,
      });
      merged.push(...part);
      if (errors.length) kakaoErrors.push(...errors);
      if (roadFocus && merged.length >= 5) break;
    }
  }

  if (!kakaoKey || merged.length === 0) {
    for (const variant of variants) {
      const part = await nominatimSearch(variant);
      merged.push(...part);
      if (merged.length >= 8) break;
    }
    if (merged.length === 0) {
      const photon = await photonSearch(q);
      merged.push(...photon);
      if (photon.length && !kakaoKey) provider = "photon";
    }
    if (kakaoKey && merged.length > 0) provider = "kakao+fallback";
  }

  const results = dedupeAndRank(merged, q, geoOpts);
  const uniqueErrors = [...new Set(kakaoErrors)].slice(0, 3);
  return { provider, results, kakaoErrors: uniqueErrors.length ? uniqueErrors : undefined };
}

export default async function handler(req, res) {
  if (req.method !== "GET") {
    res.status(405).json({ error: "method_not_allowed" });
    return;
  }

  const q = String(req.query.q || "").trim();
  const lat = req.query.lat;
  const lon = req.query.lon;

  const kakaoKey = (process.env.KAKAO_REST_KEY || "").trim();

  if (req.query.selftest === "1") {
    const looksWrong = /^sk_(live|test)_/i.test(kakaoKey) || /^rk_/i.test(kakaoKey);
    /** @type {{ search: string, reverse: string, reverseSample?: string }} */
    const tests = { search: "skip", reverse: "skip" };
    if (!kakaoKey) {
      res.status(200).json({
        kakaoKeyConfigured: false,
        kakaoKeyLooksInvalid: false,
        hint: "Vercel에 KAKAO_REST_KEY를 추가한 뒤 Redeploy 하세요.",
        tests,
      });
      return;
    }
    try {
      const { results: searchHits } = await kakaoSearch(kakaoKey, "서울역");
      tests.search = searchHits.length ? "ok" : "empty";
    } catch {
      tests.search = "error";
    }
    try {
      const probeLat = 37.5665;
      const probeLon = 126.978;
      const r = await fetch(
        `https://dapi.kakao.com/v2/local/geo/coord2address.json?x=${probeLon}&y=${probeLat}&input_coord=WGS84`,
        { headers: { Authorization: `KakaoAK ${kakaoKey}` } }
      );
      const data = await r.json();
      const doc = data.documents?.[0];
      const sample = kakaoFormatAddressLine(doc?.road_address, doc?.address);
      if (doc && sample) {
        tests.reverse = "ok";
        tests.reverseSample = sample;
      } else {
        tests.reverse = r.ok ? "empty" : `http_${r.status}`;
        if (data?.message) tests.reverse = String(data.message).slice(0, 80);
      }
    } catch {
      tests.reverse = "error";
    }
    res.status(200).json({
      kakaoKeyConfigured: true,
      keyPrefix: `${kakaoKey.slice(0, 6)}…`,
      kakaoKeyLooksInvalid: looksWrong,
      invalidKeyHint: looksWrong
        ? "REST API 키는 보통 32자 영숫자입니다. sk_live/sk_test는 Stripe 등 다른 서비스 키 형식입니다."
        : null,
      tests,
      hint:
        tests.search === "ok" && tests.reverse === "ok"
          ? "카카오 검색·역지오코딩 모두 정상입니다."
          : tests.search === "ok" && tests.reverse !== "ok"
            ? "키는 있으나 역지오코딩이 비어 있습니다. 앱에서 '로컬'·'좌표→주소' API 권한과 키 종류(REST)를 확인하세요."
            : "키 또는 카카오 앱 설정을 확인하세요.",
    });
    return;
  }

  const suggest =
    req.query.suggest === "1" ||
    req.query.suggest === "true" ||
    req.query.suggest === "yes";

  try {
    if (q && suggest) {
      let provider = kakaoKey ? "kakao" : "nominatim";
      let results = /** @type {GeoResult[]} */ ([]);

      if (kakaoKey) {
        const { results: part } = await kakaoSearch(kakaoKey, q);
        results = dedupeAndRank(part, q).slice(0, 10);
      } else {
        const part = await nominatimSearch(q);
        results = dedupeAndRank(part, q).slice(0, 10);
        if (results.length === 0) {
          results = dedupeAndRank(await photonSearch(q), q).slice(0, 10);
          if (results.length) provider = "photon";
        }
      }

      res.status(200).json({ provider, results, suggest: true });
      return;
    }

    if (q) {
      const originLat = Number(req.query.originLat);
      const originLon = Number(req.query.originLon);
      const geoOpts = {
        limit: GEO_SEARCH_LIMIT,
        ...(Number.isFinite(originLat) && Number.isFinite(originLon)
          ? { originLat, originLon }
          : {})
      };
      const { provider, results, kakaoErrors } = await searchPlaces(q, kakaoKey, geoOpts);
      const body = { provider, results, limit: GEO_SEARCH_LIMIT };
      if (kakaoErrors?.length) body.kakaoErrors = kakaoErrors;
      if (kakaoKey && results.length === 0) {
        body.hint =
          "카카오 키는 설정됐지만 결과가 없습니다. developers.kakao.com 앱의 REST API 키인지, 유료 API·할당량을 확인해 주세요.";
      }
      res.status(200).json(body);
      return;
    }

    if (lat != null && lon != null) {
      const latN = Number(lat);
      const lonN = Number(lon);

      if (kakaoKey) {
        const hit = await fetchKakaoCoord2Address(kakaoKey, latN, lonN);
        let roadOnly = hit.roadOnly;
        let nearestMeta = /** @type {Record<string, unknown>} */ ({});

        if (!roadOnly) {
          const near = await kakaoNearestRoadAt(kakaoKey, latN, lonN);
          if (near) {
            roadOnly = near.road;
            nearestMeta = {
              nearestRoadApprox: true,
              nearestRoadMeters: Math.max(1, Math.round(near.km * 1000)),
            };
          }
        }

        const landOnly = hit.landOnly;
        const kakaoLine = roadOnly || hit.line;
        if (kakaoLine || landOnly) {
          res.status(200).json({
            provider: "kakao",
            address: kakaoLine || landOnly,
            roadAddress: roadOnly || null,
            landAddress: landOnly || null,
            ...nearestMeta,
          });
          return;
        }

        const kakaoFail = !hit.ok
          ? `http_${hit.data?.code || "fail"}`
          : hit.data?.message
            ? String(hit.data.message).slice(0, 120)
            : "no_documents";
        const nomAddr = await nominatimReverseDisplay(latN, lonN);
        let nomRoad = nominatimRoadHintFromDisplay(nomAddr);
        const nearNom = nomRoad ? null : await nominatimNearestRoadAt(latN, lonN);
        if (!nomRoad && nearNom) {
          nomRoad = nearNom.road;
          nearestMeta = {
            nearestRoadApprox: true,
            nearestRoadMeters: Math.max(1, Math.round(nearNom.km * 1000)),
          };
        }
        res.status(200).json({
          provider: "nominatim",
          address: nomAddr || `${latN}, ${lonN}`,
          roadAddress: nomRoad || null,
          landAddress: null,
          kakaoReverseFailed: kakaoFail,
          ...nearestMeta,
          hint: nomRoad
            ? null
            : "카카오·OSM 모두 도로명을 찾지 못했습니다. 검색으로 고른 도로명은 저장 시 그대로 씁니다.",
        });
        return;
      }

      const nomAddr = await nominatimReverseDisplay(latN, lonN);
      let roadOnly = nominatimRoadHintFromDisplay(nomAddr);
      /** @type {Record<string, unknown>} */
      let nearestMeta = {};
      if (!roadOnly) {
        const near = await nominatimNearestRoadAt(latN, lonN);
        if (near) {
          roadOnly = near.road;
          nearestMeta = {
            nearestRoadApprox: true,
            nearestRoadMeters: Math.max(1, Math.round(near.km * 1000)),
          };
        }
      }
      res.status(200).json({
        provider: "nominatim",
        address: nomAddr || `${latN}, ${lonN}`,
        roadAddress: roadOnly || null,
        ...nearestMeta,
        hint: roadOnly
          ? "도로명은 핀 근처(OSM·카카오 없음) 추정입니다. Vercel KAKAO_REST_KEY로 더 정확히 표시할 수 있습니다."
          : "도로명주소는 카카오 연동(서버 KAKAO_REST_KEY)이 있을 때 정확합니다.",
      });
      return;
    }

    res.status(400).json({ error: "need q or lat+lon" });
  } catch (err) {
    res.status(502).json({ error: "geocode_failed", message: String(err?.message || err) });
  }
}