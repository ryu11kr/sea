import { solarToLunarKr } from "./lunar-kr.js";

/** 음력 일 → 전통 물때 이름 (낚시 참고용, 전국 공통) */
const LUNAR_DAY_MULJJE = {
  8: "jogeum",
  23: "jogeum",
  10: 1,
  25: 1,
  11: 2,
  26: 2,
  12: 3,
  27: 3,
  13: 4,
  28: 4,
  14: 5,
  29: 5,
  15: 6,
  30: 6,
  16: 7,
  1: 7,
  17: 8,
  2: 8,
  18: 9,
  3: 9,
  19: 10,
  4: 10,
  20: 11,
  5: 11,
  21: 12,
  6: 12,
  22: 13,
  7: 13,
};

const KOR_MUL_NAMES = [
  "",
  "한물",
  "두물",
  "세물",
  "네물",
  "다섯물",
  "여섯물",
  "일곱물",
  "여덟물",
  "아홉물",
  "열물",
  "열한물",
  "열둘물",
  "열세물",
];

/** @type {{ days: number[], kor: string, num: number | null }[]} */
export const TIDE_REF_ROWS = [
  { days: [8, 23], kor: "조금", num: null },
  { days: [10, 25], kor: "한물", num: 1 },
  { days: [11, 26], kor: "두물", num: 2 },
  { days: [12, 27], kor: "세물", num: 3 },
  { days: [13, 28], kor: "네물", num: 4 },
  { days: [14, 29], kor: "다섯물", num: 5 },
  { days: [15, 30], kor: "여섯물", num: 6 },
  { days: [16, 1], kor: "일곱물", num: 7 },
  { days: [17, 2], kor: "여덟물", num: 8 },
  { days: [18, 3], kor: "아홉물", num: 9 },
  { days: [19, 4], kor: "열물", num: 10 },
  { days: [20, 5], kor: "열한물", num: 11 },
  { days: [21, 6], kor: "열둘물", num: 12 },
  { days: [22, 7], kor: "열세물", num: 13 },
];

/**
 * @param {Date} date
 * @returns {{ year: number, month: number, day: number } | null}
 */
function solarToLunarIntl(date) {
  const d = new Date(date);
  const baseOpts = {
    timeZone: "Asia/Seoul",
    year: "numeric",
    month: "numeric",
    day: "numeric",
  };
  const builders = [
    () => new Intl.DateTimeFormat("ko-KR", { ...baseOpts, calendar: "chinese" }),
    () => new Intl.DateTimeFormat("ko-KR-u-ca-chinese", baseOpts),
    () => new Intl.DateTimeFormat("ko-u-ca-chinese", baseOpts),
    () => new Intl.DateTimeFormat("en-u-ca-chinese", baseOpts),
  ];
  for (const build of builders) {
    try {
      const fmt = build();
      /** @type {Record<string, number>} */
      const picked = {};
      for (const p of fmt.formatToParts(d)) {
        if (p.type === "year" || p.type === "month" || p.type === "day") {
          const n = Number(p.value);
          if (Number.isFinite(n)) picked[p.type] = n;
        }
      }
      if (picked.year && picked.month && picked.day) {
        return { year: picked.year, month: picked.month, day: picked.day };
      }
    } catch {
      /* try next */
    }
  }
  return null;
}

/**
 * @param {Date} date
 * @returns {{ year: number, month: number, day: number } | null}
 */
export function solarToLunar(date) {
  return solarToLunarIntl(date) ?? solarToLunarKr(date);
}

/**
 * @param {number} lunarDay 음력 일 (1–30)
 * @returns {{ kor: string, num: number | null }}
 */
export function muljjeFromLunarDay(lunarDay) {
  const v = LUNAR_DAY_MULJJE[lunarDay];
  if (v === "jogeum") return { kor: "조금", num: null };
  if (typeof v === "number" && v >= 1 && v <= 13) {
    return { kor: KOR_MUL_NAMES[v] || `${v}물`, num: v };
  }
  return { kor: "—", num: null };
}

/**
 * @param {{ month: number, day: number } | null} lunar
 */
export function formatLunarParen(lunar) {
  if (!lunar) return "";
  return ` (음 ${lunar.month}.${lunar.day})`;
}

/**
 * @param {number[]} days
 * @param {number} highlightLunarDay
 */
function appendLunarDaysCell(parent, days, highlightLunarDay) {
  const td = document.createElement("td");
  td.className = "tide-ref-lunar";
  const isTodayRow = highlightLunarDay > 0 && days.includes(highlightLunarDay);
  if (isTodayRow) td.classList.add("tide-ref-lunar--today");

  const inner = document.createElement("div");
  inner.className = "tide-ref-lunar-inner";
  if (isTodayRow) {
    const badge = document.createElement("span");
    badge.className = "tide-ref-badge";
    badge.textContent = "오늘";
    inner.append(badge);
  }

  const nums = document.createElement("span");
  nums.className = "tide-ref-lunar-nums";
  days.forEach((day, index) => {
    if (index > 0) {
      const sep = document.createElement("span");
      sep.className = "tide-ref-lunar-sep";
      sep.textContent = "·";
      nums.append(sep);
    }
    const span = document.createElement("span");
    span.textContent = String(day);
    span.className = "tide-ref-lunar-day";
    if (highlightLunarDay > 0 && day === highlightLunarDay) {
      span.classList.add("tide-ref-lunar-day--today");
      span.setAttribute("aria-current", "date");
    }
    nums.append(span);
  });
  inner.append(nums);
  td.append(inner);
  parent.append(td);
}

/**
 * @param {number} highlightLunarDay 오늘 음력 일 (기준표 하이라이트)
 */
export function buildTideRefChart(highlightLunarDay) {
  const details = document.createElement("details");
  details.className = "tide-ref-chart detail-fold";
  details.open = true;

  const summary = document.createElement("summary");
  summary.className = "tide-ref-summary detail-fold-summary";
  const summaryText = document.createElement("span");
  summaryText.className = "tide-ref-summary-label";
  summaryText.textContent = "물때 이름표 (음력 참고)";
  summary.append(summaryText);
  details.append(summary);

  const wrap = document.createElement("div");
  wrap.className = "tide-ref-wrap";

  const cap = document.createElement("p");
  cap.className = "tide-ref-cap";
  cap.textContent =
    "음력 날짜에 붙는 물때 이름만 안내합니다. 지역마다 시각이 다르므로 실제 간조·만조는 아래 카드만 보세요.";
  wrap.append(cap);

  const table = document.createElement("table");
  table.className = "tide-ref-table";
  const thead = document.createElement("thead");
  thead.innerHTML = "<tr><th scope='col'>음력</th><th scope='col'>물때</th></tr>";
  table.append(thead);

  const tbody = document.createElement("tbody");
  for (const row of TIDE_REF_ROWS) {
    const tr = document.createElement("tr");
    const isToday = highlightLunarDay > 0 && row.days.includes(highlightLunarDay);
    if (isToday) tr.className = "tide-ref-today";

    appendLunarDaysCell(tr, row.days, highlightLunarDay);

    const tdName = document.createElement("td");
    tdName.className = "tide-ref-name";
    tdName.textContent = row.num != null ? `${row.num}물 · ${row.kor}` : row.kor;
    if (isToday) tdName.classList.add("tide-ref-name--today");

    tr.append(tdName);
    tbody.append(tr);
  }
  table.append(tbody);
  wrap.append(table);
  details.append(wrap);
  return details;
}