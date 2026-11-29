/** 주차장 → 포인트 도보 경로 (OSRM foot, 오픈스트리트맵 도로·보도 기준) */

const OSRM_BASE = "https://router.project-osrm.org";
const FETCH_MS = 12000;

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
 * @param {number} fromLat
 * @param {number} fromLon
 * @param {number} toLat
 * @param {number} toLon
 */
function bearingLabelKr(fromLat, fromLon, toLat, toLon) {
  const dLon = ((toLon - fromLon) * Math.PI) / 180;
  const fromR = (fromLat * Math.PI) / 180;
  const toR = (toLat * Math.PI) / 180;
  const y = Math.sin(dLon) * Math.cos(toR);
  const x =
    Math.cos(fromR) * Math.sin(toR) -
    Math.sin(fromR) * Math.cos(toR) * Math.cos(dLon);
  const deg = ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
  const dirs = ["북", "북동", "동", "남동", "남", "남서", "서", "북서"];
  return dirs[Math.round(deg / 45) % 8];
}

/**
 * @param {string} url
 */
async function fetchOsrm(url) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), FETCH_MS);
  try {
    const r = await fetch(url, {
      signal: ctrl.signal,
      headers: { "User-Agent": "SeaTidePWA/1.0 (sea.uxpwa.com)" },
    });
    return await r.json().catch(() => ({}));
  } finally {
    clearTimeout(timer);
  }
}

/**
 * @param {number} fromLat
 * @param {number} fromLon
 * @param {number} toLat
 * @param {number} toLon
 */
function straightFallback(fromLat, fromLon, toLat, toLon, hint) {
  const straightM = Math.round(haversineM(fromLat, fromLon, toLat, toLon));
  const dir = bearingLabelKr(fromLat, fromLon, toLat, toLon);
  return {
    provider: "fallback",
    mode: "straight",
    distanceM: straightM,
    durationS: Math.max(60, Math.round(straightM / 1.2)),
    line: [
      [fromLat, fromLon],
      [toLat, toLon],
    ],
    bearing: dir,
    hint:
      hint ||
      `대략 ${dir}쪽 직선 거리입니다. 갯바위·비포장은 지도 길이 없을 수 있습니다.`,
  };
}

export default async function handler(req, res) {
  if (req.method !== "GET") {
    res.status(405).json({ error: "method_not_allowed" });
    return;
  }

  const fromLat = Number(req.query.fromLat);
  const fromLon = Number(req.query.fromLon);
  const toLat = Number(req.query.toLat);
  const toLon = Number(req.query.toLon);
  if (![fromLat, fromLon, toLat, toLon].every((n) => Number.isFinite(n))) {
    res.status(400).json({ error: "need_from_to_coords" });
    return;
  }

  const straightM = haversineM(fromLat, fromLon, toLat, toLon);
  const path = `${fromLon},${fromLat};${toLon},${toLat}`;
  const url = `${OSRM_BASE}/route/v1/foot/${path}?overview=full&geometries=geojson&steps=false&continue_straight=true`;

  try {
    const data = await fetchOsrm(url);

    if (data.code === "Ok" && data.routes?.[0]) {
      const route = data.routes[0];
      const coords = route.geometry?.coordinates || [];
      /** @type {[number, number][]} */
      const line = coords
        .map((c) => [Number(c[1]), Number(c[0])])
        .filter((p) => p.every((n) => Number.isFinite(n)));

      const routeM = Number(route.distance) || 0;
      const detour = straightM > 30 && routeM > straightM * 2.6 + 250;

      if (line.length < 2 || detour) {
        const fb = straightFallback(
          fromLat,
          fromLon,
          toLat,
          toLon,
          detour
            ? "지도상 도보 경로가 많이 돌아가 직선·대략으로 바꿨습니다. 현장에서 다시 확인하세요."
            : undefined
        );
        res.status(200).json(fb);
        return;
      }

      res.status(200).json({
        provider: "osrm",
        mode: "foot",
        distanceM: Math.round(routeM),
        durationS: Math.round(route.duration || 0),
        line,
        bearing: bearingLabelKr(fromLat, fromLon, toLat, toLon),
      });
      return;
    }

    res.status(200).json(
      straightFallback(
        fromLat,
        fromLon,
        toLat,
        toLon,
        "등록된 길이 없어 직선·대략 거리만 표시합니다."
      )
    );
  } catch {
    res.status(200).json(
      straightFallback(
        fromLat,
        fromLon,
        toLat,
        toLon,
        "경로 서버에 연결하지 못했습니다. 직선 거리만 표시합니다."
      )
    );
  }
}