/**
 * 국립해양조사원 바다낚시지수 갯바위 명소 (49곳)
 * API 목록 응답은 lat/lot만 내려오는 경우가 있어 placeName 매칭용 고정 목록
 * 출처: KHOA fcstFishingv2 명소 체계 (물때in 등 공개 정리와 동일 좌표)
 */

/** @type {{ name: string, lat: number, lon: number, gubun: "갯바위" | "선상" }[]} */
export const FISHING_INDEX_PLACES = [
  { name: "가거도", lat: 34.07308, lon: 125.08805, gubun: "갯바위" },
  { name: "강릉항 북동(2km)", lat: 37.7842, lon: 128.968, gubun: "갯바위" },
  { name: "거문도", lat: 34.04851, lon: 127.32705, gubun: "갯바위" },
  { name: "거제도", lat: 34.89449, lon: 128.7508, gubun: "갯바위" },
  { name: "거진항동측(2km)", lat: 38.45, lon: 128.484, gubun: "갯바위" },
  { name: "계마항", lat: 35.39248, lon: 126.40347, gubun: "갯바위" },
  { name: "공현진항 동남동(5km)", lat: 38.325, lon: 128.5754, gubun: "갯바위" },
  { name: "국화도", lat: 37.06027, lon: 126.55816, gubun: "갯바위" },
  { name: "김녕", lat: 33.5609, lon: 126.74018, gubun: "갯바위" },
  { name: "남애항", lat: 37.9425, lon: 128.7895, gubun: "갯바위" },
  { name: "대진항", lat: 37.3472, lon: 129.2633, gubun: "갯바위" },
  { name: "도두항 북서(2km)", lat: 33.52516, lon: 126.4583, gubun: "갯바위" },
  { name: "모항항", lat: 36.77966, lon: 126.12952, gubun: "갯바위" },
  { name: "목포북항 서측(53km)", lat: 34.78435, lon: 125.7365, gubun: "갯바위" },
  { name: "방포항", lat: 36.51383, lon: 126.30287, gubun: "갯바위" },
  { name: "부산남부", lat: 35.0438, lon: 129.0774, gubun: "갯바위" },
  { name: "부산동부", lat: 35.1851, lon: 129.2288, gubun: "갯바위" },
  { name: "부산서부", lat: 35.0075, lon: 128.9118, gubun: "갯바위" },
  { name: "비금도", lat: 34.7798, lon: 125.89976, gubun: "갯바위" },
  { name: "비양도", lat: 33.40469, lon: 126.23033, gubun: "갯바위" },
  { name: "상왕등도", lat: 35.6668, lon: 126.1108, gubun: "갯바위" },
  { name: "상태도", lat: 34.43577, lon: 125.28555, gubun: "갯바위" },
  { name: "서귀포", lat: 33.23797, lon: 126.60808, gubun: "갯바위" },
  { name: "서망항남측(27km)", lat: 34.119, lon: 126.152, gubun: "갯바위" },
  { name: "성산포", lat: 33.47698, lon: 126.93103, gubun: "갯바위" },
  { name: "신시도", lat: 35.81, lon: 126.4488, gubun: "갯바위" },
  { name: "신지도", lat: 34.3522, lon: 126.843, gubun: "갯바위" },
  { name: "아야진항", lat: 38.27295, lon: 128.559, gubun: "갯바위" },
  { name: "안흥항 북측(30km)", lat: 36.965, lon: 126.135, gubun: "갯바위" },
  { name: "안흥항북북서(27km)", lat: 36.9, lon: 126.035, gubun: "갯바위" },
  { name: "안흥항서측(40km)", lat: 36.649, lon: 125.701, gubun: "갯바위" },
  { name: "양포항 남동(3km)", lat: 35.82482, lon: 129.5892, gubun: "갯바위" },
  { name: "어청도", lat: 36.12613, lon: 125.96686, gubun: "갯바위" },
  { name: "연도", lat: 34.41282, lon: 127.78882, gubun: "갯바위" },
  { name: "영흥도", lat: 37.26314, lon: 126.42944, gubun: "갯바위" },
  { name: "외옹치항", lat: 38.17922, lon: 128.61074, gubun: "갯바위" },
  { name: "욕지도", lat: 34.62111, lon: 128.25611, gubun: "갯바위" },
  { name: "울릉도", lat: 37.4925, lon: 130.9141, gubun: "갯바위" },
  { name: "울산", lat: 35.4725, lon: 129.41246, gubun: "갯바위" },
  { name: "울진 후정", lat: 37.07441, lon: 129.41017, gubun: "갯바위" },
  { name: "인천항 서측(24km)", lat: 37.3578, lon: 126.375, gubun: "갯바위" },
  { name: "임원항동북동(10km)", lat: 37.267, lon: 129.45, gubun: "갯바위" },
  { name: "척포항 남남서(25km)", lat: 34.5504, lon: 128.3339, gubun: "갯바위" },
  { name: "척포항남남동(24km)", lat: 34.563, lon: 128.533, gubun: "갯바위" },
  { name: "추자도", lat: 33.96186, lon: 126.30037, gubun: "갯바위" },
  { name: "포항", lat: 36.11346, lon: 129.43438, gubun: "갯바위" },
  { name: "하리항 남서(14km)", lat: 35.0104, lon: 129.0445, gubun: "갯바위" },
  { name: "하조도", lat: 34.27757, lon: 126.09372, gubun: "갯바위" },
  { name: "후포", lat: 36.67652, lon: 129.46024, gubun: "갯바위" },
];

/**
 * @param {number} lat
 * @param {number} lon
 * @param {"갯바위" | "선상"} [gubun]
 */
export function nearestFishingIndexPlace(lat, lon, gubun = "갯바위") {
  const r = 6371;
  let best = null;
  let bestKm = Infinity;
  for (const p of FISHING_INDEX_PLACES) {
    if (gubun && p.gubun !== gubun) continue;
    const dLat = ((p.lat - lat) * Math.PI) / 180;
    const dLon = ((p.lon - lon) * Math.PI) / 180;
    const a =
      Math.sin(dLat / 2) ** 2 +
      Math.cos((lat * Math.PI) / 180) *
        Math.cos((p.lat * Math.PI) / 180) *
        Math.sin(dLon / 2) ** 2;
    const km = 2 * r * Math.asin(Math.sqrt(a));
    if (km < bestKm) {
      bestKm = km;
      best = { name: p.name, lat: p.lat, lon: p.lon, distanceKm: Math.round(km * 10) / 10 };
    }
  }
  return best;
}