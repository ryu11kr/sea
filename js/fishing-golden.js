/**
 * 포인트 황금시간 — 낚시대 던지기에 유리한 시간대 추천
 * 1순위: 국립해양조사원 바다낚시지수(공공 API, /api/fishing-golden)
 * 보조: 조석(만조·간조) + 일출·일몰(Open-Meteo) 융합
 */

/** @typedef {{ startMin: number, endMin: number, label: string, tier: "gold" | "good" }} GoldenWindow */

const MIN_PER_DAY = 24 * 60;

/**
 * @param {string} time "HH:MM" or "HH:MM:SS"
 * @returns {number | null}
 */
export function parseTimeToMinutes(time) {
  if (!time) return null;
  const m = String(time).match(/^(\d{1,2}):(\d{2})/);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (!Number.isFinite(h) || !Number.isFinite(min)) return null;
  return h * 60 + min;
}

/**
 * @param {number} min
 */
export function formatMinutesAsTime(min) {
  const clamped = ((min % MIN_PER_DAY) + MIN_PER_DAY) % MIN_PER_DAY;
  const h = Math.floor(clamped / 60);
  const m = clamped % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

/**
 * @param {GoldenWindow} a
 * @param {GoldenWindow} b
 */
function windowsOverlap(a, b) {
  return a.startMin < b.endMin && b.startMin < a.endMin;
}

/**
 * @param {GoldenWindow[]} windows
 * @returns {GoldenWindow[]}
 */
function mergeWindows(windows) {
  if (!windows.length) return [];
  const sorted = [...windows].sort((x, y) => x.startMin - y.startMin);
  /** @type {GoldenWindow[]} */
  const out = [];
  let cur = { ...sorted[0] };
  for (let i = 1; i < sorted.length; i++) {
    const next = sorted[i];
    if (next.startMin <= cur.endMin + 15) {
      cur.endMin = Math.max(cur.endMin, next.endMin);
      if (next.tier === "gold" || cur.tier === "gold") {
        cur.tier = "gold";
        if (next.label.includes("일출") || next.label.includes("일몰") || cur.label.includes("일출") || cur.label.includes("일몰")) {
          cur.label = "황금 (조석·명암)";
        }
      }
    } else {
      out.push(cur);
      cur = { ...next };
    }
  }
  out.push(cur);
  return out;
}

/**
 * @param {{ type?: string, time?: string }[]} items
 * @param {{ sunriseMin?: number | null, sunsetMin?: number | null }} sun
 * @returns {GoldenWindow[]}
 */
export function computeCastingWindowsFromTide(items, sun = {}) {
  /** @type {GoldenWindow[]} */
  const raw = [];
  const list = items || [];
  const lows = list.filter((i) => i.type === "low").map((i) => parseTimeToMinutes(i.time)).filter((v) => v != null);
  const highs = list.filter((i) => i.type === "high").map((i) => parseTimeToMinutes(i.time)).filter((v) => v != null);

  for (const low of lows) {
    raw.push({
      startMin: low + 45,
      endMin: Math.min(low + 4 * 60, MIN_PER_DAY),
      label: "간조 직후 밀물 (캐스팅)",
      tier: "good",
    });
  }
  for (const high of highs) {
    raw.push({
      startMin: Math.max(0, high - 2 * 60),
      endMin: Math.max(0, high - 20),
      label: "만조 전 (캐스팅)",
      tier: "good",
    });
  }

  const sunrise = sun.sunriseMin;
  const sunset = sun.sunsetMin;
  if (sunrise != null) {
    raw.push({
      startMin: Math.max(0, sunrise - 30),
      endMin: sunrise + 90,
      label: "일출 전후",
      tier: "good",
    });
  }
  if (sunset != null) {
    raw.push({
      startMin: Math.max(0, sunset - 90),
      endMin: Math.min(sunset + 30, MIN_PER_DAY),
      label: "일몰 전후",
      tier: "good",
    });
  }

  /** @type {GoldenWindow[]} */
  const boosted = raw.map((w) => ({ ...w }));
  for (let i = 0; i < boosted.length; i++) {
    for (let j = i + 1; j < boosted.length; j++) {
      if (!windowsOverlap(boosted[i], boosted[j])) continue;
      const tideish = /간조|만조|밀물/.test(boosted[i].label) || /간조|만조|밀물/.test(boosted[j].label);
      const lightish = /일출|일몰/.test(boosted[i].label) || /일출|일몰/.test(boosted[j].label);
      if (tideish && lightish) {
        boosted[i].tier = "gold";
        boosted[j].tier = "gold";
      }
    }
  }

  return mergeWindows(boosted).filter((w) => w.endMin > w.startMin);
}

/**
 * @param {{ timeLabel?: string, score?: number, startMin?: number | null, endMin?: number | null, indexLabel?: string, fish?: string }[]} apiSlots
 * @param {{ sunriseMin?: number | null, sunsetMin?: number | null }} [sun]
 * @returns {GoldenWindow[]}
 */
export function goldenWindowsFromFishingApi(apiSlots, sun = {}) {
  /** @type {GoldenWindow[]} */
  const raw = [];
  for (const row of apiSlots || []) {
    const score = Number(row.score);
    if (!Number.isFinite(score) || score < 4) continue;

    let range =
      row.startMin != null && row.endMin != null && row.endMin > row.startMin
        ? { start: row.startMin, end: row.endMin }
        : parseApiTimeBand(row.timeLabel);
    if (!range) continue;

    const bits = [];
    const tl = String(row.timeLabel || "").trim();
    if (tl) {
      const head = tl.split("·")[0].trim();
      if (head && !/^\d{1,2}:\d{2}/.test(head)) bits.push(head);
    }
    if (row.fish) bits.push(row.fish);
    if (row.indexLabel) bits.push(row.indexLabel);
    bits.push(`지수 ${score}`);
    const label = bits.length ? bits.join(" · ") : `낚시지수 ${score}`;

    const clipped = clipWindowToDaylight(
      {
        startMin: range.start,
        endMin: range.end,
        label,
        tier: score >= 5 ? "gold" : "good",
      },
      sun
    );
    if (clipped) raw.push(clipped);
  }
  // 바다낚시지수는 새벽/오전/오후처럼 맞닿은 구간이 많아 merge하면 00:00~18:00 한 줄이 됨 → 합치지 않음
  return raw
    .sort((a, b) => a.startMin - b.startMin)
    .filter((w) => w.endMin > w.startMin);
}

/** API 시간대 띠(최대 6시간)와 일출·일몰 겹치는 구간만 표시 */
function clipWindowToDaylight(window, sun) {
  const sunrise = sun.sunriseMin;
  const sunset = sun.sunsetMin;
  if (sunrise == null || sunset == null) return window;
  const dayStart = Math.max(0, sunrise - 20);
  const dayEnd = Math.min(MIN_PER_DAY, sunset + 20);
  const start = Math.max(window.startMin, dayStart);
  const end = Math.min(window.endMin, dayEnd);
  if (end - start < 40) return null;
  return { ...window, startMin: start, endMin: end };
}

/**
 * API 시간대 문자열 파싱 (가이드·필드명 변동 대비 느슨하게)
 * @param {string | undefined} text
 */
function parseApiTimeBand(text) {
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
  const single = parseTimeToMinutes(s);
  if (single != null) return { start: single, end: Math.min(single + 3 * 60, MIN_PER_DAY) };
  const daypart = parseKoreanDaypartBand(s);
  if (daypart) return daypart;
  return null;
}

/**
 * predcNoonSeCd 한글·시간대 라벨 (tdlvHrCn=조기명만 있을 때)
 * @param {string} text
 */
function parseKoreanDaypartBand(text) {
  const parts = [
    { re: /새벽/, start: 0, end: 360 },
    { re: /오전/, start: 360, end: 720 },
    { re: /오후/, start: 720, end: 1080 },
    { re: /저녁/, start: 1080, end: 1260 },
    { re: /밤/, start: 1260, end: 1440 },
    { re: /(?:^|[\s·])일(?:[\s·]|$)/, start: 0, end: 360 },
  ];
  for (const p of parts) {
    if (p.re.test(text)) return { start: p.start, end: p.end };
  }
  return null;
}

/**
 * @param {string} isoDate "YYYY-MM-DD"
 */
export function parseSunriseSunsetMinutes(isoDate, sunriseIso, sunsetIso) {
  const base = isoDate ? new Date(`${isoDate}T12:00:00+09:00`) : null;
  const dayKey = base ? formatYmdLocal(base) : "";
  const sunriseMin = isoTimeOnDay(sunriseIso, dayKey);
  const sunsetMin = isoTimeOnDay(sunsetIso, dayKey);
  return { sunriseMin, sunsetMin };
}

function formatYmdLocal(d) {
  return (
    String(d.getFullYear()) +
    "-" +
    String(d.getMonth() + 1).padStart(2, "0") +
    "-" +
    String(d.getDate()).padStart(2, "0")
  );
}

/**
 * @param {string | undefined} iso
 * @param {string} dayKey YYYY-MM-DD
 */
function isoTimeOnDay(iso, dayKey) {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const localKey = formatYmdLocal(d);
  if (dayKey && localKey !== dayKey) return null;
  return d.getHours() * 60 + d.getMinutes();
}

/**
 * @param {GoldenWindow[]} windows
 */
function renderWindowList(windows) {
  const ul = document.createElement("ul");
  ul.className = "golden-time-list";
  if (!windows.length) {
    const li = document.createElement("li");
    li.className = "golden-time-empty";
    li.textContent = "이 날짜에 추천할 시간대가 없습니다.";
    ul.append(li);
    return ul;
  }
  for (const w of windows) {
    const li = document.createElement("li");
    li.className = `golden-time-slot${w.tier === "gold" ? " golden-time-slot--gold" : ""}`;
    const when = document.createElement("span");
    when.className = "golden-time-range";
    when.textContent = `${formatMinutesAsTime(w.startMin)} ~ ${formatMinutesAsTime(w.endMin)}`;
    const why = document.createElement("span");
    why.className = "golden-time-label";
    why.textContent = w.label;
    li.append(when, why);
    ul.append(li);
  }
  return ul;
}

/**
 * 물때(3일) 각 날짜 카드 하단용
 * @param {GoldenWindow[]} windows
 */
export function createGoldenDayBlock(windows) {
  const section = document.createElement("section");
  section.className = "forecast-day-golden";
  section.setAttribute("aria-label", "포인트 황금시간");

  const title = document.createElement("h5");
  title.className = "forecast-day-golden-title";
  title.textContent = "포인트 황금시간";
  section.append(title);
  section.append(renderWindowList(windows));
  return section;
}

/**
 * 물때(3일) 블록 맨 아래 안내 (전체 3일 공통)
 * @returns {HTMLElement | null}
 */
export function createGoldenTimeFootnotes(sourceNote, placeNote) {
  if (!sourceNote && !placeNote) return null;
  const wrap = document.createElement("div");
  wrap.className = "golden-time-footnotes";
  if (sourceNote) {
    const cap = document.createElement("p");
    cap.className = "golden-time-lede data-note";
    cap.textContent = sourceNote;
    wrap.append(cap);
  }
  if (placeNote) {
    const place = document.createElement("p");
    place.className = "golden-time-place data-note";
    place.textContent = placeNote;
    wrap.append(place);
  }
  return wrap;
}