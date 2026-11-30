/**
 * 바다낚시지수 기준 명소별 대상 어종 UI
 */

/** @typedef {{ name: string, todayMaxScore?: number | null }} FishingSpeciesItem */
/** @typedef {{ date?: string | null, items?: FishingSpeciesItem[] }} FishingSpeciesBlock */
/** @typedef {{ name?: string, distanceKm?: number }} FishingRefPlace */

/**
 * @param {{
 *   configured?: boolean,
 *   place?: FishingRefPlace | null,
 *   gubun?: string,
 *   species?: FishingSpeciesBlock | null,
 *   sourceLabel?: string,
 * }} payload
 * @returns {HTMLElement}
 */
export function createFishingSpeciesPanel(payload) {
  const wrap = document.createElement("div");
  wrap.className = "fishing-species-panel";

  const configured = Boolean(payload?.configured);
  const place = payload?.place;
  const species = payload?.species;
  const items = species?.items || [];
  const gubun = payload?.gubun || "갯바위";

  if (!configured) {
    const p = document.createElement("p");
    p.className = "data-note fishing-species-note";
    p.textContent =
      "Vercel KHOA_SERVICE_KEY·바다낚시지수 활용승인 후 국립해양조사원 기준 대상 어종을 표시합니다.";
    wrap.append(p);
    return wrap;
  }

  if (!place?.name) {
    const p = document.createElement("p");
    p.className = "data-note fishing-species-note";
    p.textContent = "가까운 바다낚시지수 명소를 찾지 못해 대상 어종을 표시할 수 없습니다.";
    wrap.append(p);
    return wrap;
  }

  const dist = place.distanceKm ?? "?";
  const meta = document.createElement("p");
  meta.className = "data-note fishing-species-meta";
  meta.textContent = `기준 명소: ${place.name} (${gubun}, 약 ${dist}km) · ${payload?.sourceLabel || "국립해양조사원 바다낚시지수"}`;
  wrap.append(meta);

  if (!items.length) {
    const empty = document.createElement("p");
    empty.className = "fishing-species-empty";
    empty.textContent =
      "이 명소에는 어종이 지정되지 않았거나 오늘 예보에 어종명이 없습니다. 해양·기상 조건만 참고되는 포인트일 수 있습니다.";
    wrap.append(empty);
  } else {
    const list = document.createElement("ul");
    list.className = "fishing-species-list";
    list.setAttribute("aria-label", "대상 어종 목록");
    for (const item of items) {
      const li = document.createElement("li");
      const chip = document.createElement("span");
      chip.className = "fishing-species-chip";
      chip.textContent = item.name;
      li.append(chip);
      if (item.todayMaxScore != null && Number.isFinite(item.todayMaxScore)) {
        const score = document.createElement("span");
        score.className = "fishing-species-score";
        score.textContent = `오늘 최고 지수 ${item.todayMaxScore}`;
        score.title = "오늘 예보 시간대 중 해당 어종의 최고 바다낚시지수(1~5)";
        li.append(score);
      }
      list.append(li);
    }
    wrap.append(list);
  }

  const legal = document.createElement("p");
  legal.className = "data-note fishing-species-legal";
  legal.textContent =
    "국립해양조사원 바다낚시지수에 등록된 대상 어종입니다. 실제 조황·어획 가능·금어기·체장은 현장·법규를 확인하세요.";
  wrap.append(legal);

  return wrap;
}