/** 포인트 주변 주차장 검색 (카카오 로컬 · 한국) */

/**
 * @param {number} lat1
 * @param {number} lon1
 * @param {number} lat2
 * @param {number} lon2
 */
function haversineM(lat1, lon1, lat2, lon2) {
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

/**
 * @param {Record<string, unknown>} d
 * @param {string} fallbackTitle
 */
function docToParking(d, fallbackTitle) {
  const plat = Number(d.y);
  const plon = Number(d.x);
  if (!Number.isFinite(plat) || !Number.isFinite(plon)) return null;
  const addr = String(d.road_address_name || d.address_name || "").trim();
  const title = String(d.place_name || fallbackTitle || "주차장").trim() || "주차장";
  return {
    id: String(d.id || `${plon},${plat}`),
    title,
    address: addr || title,
    lat: plat,
    lon: plon,
  };
}

/**
 * @param {string} kakaoKey
 * @param {number} lat
 * @param {number} lon
 * @param {number} radiusM
 */
async function kakaoParkingSearch(kakaoKey, lat, lon, radiusM) {
  const headers = { Authorization: `KakaoAK ${kakaoKey}` };
  const radius = Math.min(Math.max(Math.round(radiusM), 500), 20000);
  /** @type {Map<string, { title: string, address: string, lat: number, lon: number }>} */
  const byId = new Map();

  const push = (row) => {
    if (!row) return;
    const key = row.id || `${row.lon},${row.lat}`;
    if (!byId.has(key)) byId.set(key, row);
  };

  const keywordUrl = (q) =>
    `https://dapi.kakao.com/v2/local/search/keyword.json?query=${encodeURIComponent(q)}&x=${lon}&y=${lat}&radius=${radius}&sort=distance&size=15`;
  const categoryUrl = `https://dapi.kakao.com/v2/local/search/category.json?category_group_code=PK7&x=${lon}&y=${lat}&radius=${radius}&sort=distance&size=15`;

  const [catRes, ...kwRes] = await Promise.all([
    fetch(categoryUrl, { headers }),
    fetch(keywordUrl("주차장"), { headers }),
    fetch(keywordUrl("공영주차장"), { headers }),
  ]);

  if (catRes.ok) {
    const data = await catRes.json();
    for (const d of data.documents || []) {
      const row = docToParking(d, "주차장");
      if (row) push(row);
    }
  }

  for (const res of kwRes) {
    if (!res.ok) continue;
    const data = await res.json();
    for (const d of data.documents || []) {
      const row = docToParking(d, "주차장");
      if (row) push(row);
    }
  }

  return [...byId.values()];
}

export default async function handler(req, res) {
  if (req.method !== "GET") {
    res.status(405).json({ error: "method_not_allowed" });
    return;
  }

  const lat = Number(req.query.lat);
  const lon = Number(req.query.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
    res.status(400).json({ error: "need_lat_lon" });
    return;
  }

  const radiusM = Number(req.query.radius) || 500;
  const limit = Math.min(Math.max(Number(req.query.limit) || 5, 1), 8);
  const kakaoKey = (process.env.KAKAO_REST_KEY || "").trim();

  try {
    if (!kakaoKey) {
      res.status(200).json({
        provider: "none",
        results: [],
        hint: "주변 주차장 검색은 서버에 KAKAO_REST_KEY가 있을 때 제공됩니다.",
      });
      return;
    }

    const raw = await kakaoParkingSearch(kakaoKey, lat, lon, radiusM);
    const results = raw
      .map((p) => {
        const distanceM = Math.round(haversineM(lat, lon, p.lat, p.lon));
        const walkMin = Math.max(1, Math.ceil(distanceM / 70));
        return { ...p, distanceM, walkMin };
      })
      .filter((p) => p.distanceM <= radiusM)
      .sort((a, b) => a.distanceM - b.distanceM)
      .slice(0, limit);

    res.status(200).json({ provider: "kakao", results, radiusM });
  } catch (err) {
    res.status(502).json({ error: "parking_search_failed", message: String(err?.message || err) });
  }
}