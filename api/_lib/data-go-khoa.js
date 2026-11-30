/** data.go.kr / 국립해양조사원(1192136) 공통 파싱·인증키 (조석·낚시지수 등) */

export function normalizeServiceKey(raw) {
  return String(raw || "")
    .replace(/^["'\s]+|["'\s]+$/g, "")
    .replace(/\s+/g, "");
}

export function buildDataGoUrls(endpoint, serviceKey, params) {
  const keys = serviceKeyVariants(serviceKey);
  const q = new URLSearchParams(params);
  const tail = q.toString();
  return keys.map((key) => `${endpoint}?serviceKey=${key}&${tail}`);
}

/** @returns {string[]} */
export function serviceKeyVariants(raw) {
  const k = normalizeServiceKey(raw);
  const out = [];
  const add = (v) => {
    if (v && !out.includes(v)) out.push(v);
  };
  add(k);
  add(encodeURIComponent(k));
  if (k.includes("%")) {
    try {
      add(decodeURIComponent(k));
    } catch {
      /* ignore */
    }
  }
  return out;
}

export async function fetchDataGoText(url, userAgent = "sea.uxpwa.com/1.0 (data-go)", timeoutMs = 12000) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const upstream = await fetch(url, {
      headers: {
        Accept: "application/json, text/xml, */*",
        "User-Agent": userAgent,
      },
      signal: ac.signal,
    });
    const text = await upstream.text();
    return { text, status: upstream.status };
  } catch (err) {
    if (err?.name === "AbortError") {
      return { text: "", status: 504 };
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

function normalizeDataGoRoot(raw) {
  if (!raw || typeof raw !== "object") return raw;
  if (raw.response) return raw;
  if (raw.header || raw.body) return { response: raw };
  const topKey = Object.keys(raw).find(
    (k) =>
      /response$/i.test(k) ||
      /gettide/i.test(k) ||
      /getfcst/i.test(k) ||
      /fishing/i.test(k) ||
      /apiservice/i.test(k) ||
      /service$/i.test(k)
  );
  if (topKey && raw[topKey] && typeof raw[topKey] === "object") {
    const inner = raw[topKey];
    if (inner.response) return inner;
    if (inner.header || inner.body) return { response: inner };
  }
  return raw;
}

export function parseDataGoPayload(text) {
  const t = text.trim();
  if (t.startsWith("{") || t.startsWith("[")) {
    try {
      return normalizeDataGoRoot(JSON.parse(text));
    } catch {
      return null;
    }
  }
  if (t.startsWith("<")) {
    const resultCode = t.match(/<resultCode>([^<]+)/)?.[1]?.trim();
    const resultMsg = t.match(/<resultMsg>([^<]+)/)?.[1]?.trim();
    if (resultCode) {
      return { response: { header: { resultCode, resultMsg } } };
    }
  }
  return null;
}

export function dataGoHeader(data) {
  return data?.response?.header ?? data?.header ?? {};
}

export function dataGoOk(data) {
  const code = String(dataGoHeader(data).resultCode ?? "").trim();
  const msg = String(dataGoMessage(data) || "").toUpperCase();
  if (code === "00" || code === "0" || code === "00000") return true;
  if (msg.includes("NORMAL")) return true;
  return false;
}

export function dataGoMessage(data) {
  return dataGoHeader(data).resultMsg || "";
}

export function dataGoCode(data) {
  return String(dataGoHeader(data).resultCode ?? "");
}

export function dataGoRows(data) {
  const body = data?.response?.body ?? data?.body ?? {};
  const rawItems = body?.items;
  if (rawItems == null || rawItems === "") return [];
  const items = rawItems?.item ?? body?.item ?? rawItems;
  if (Array.isArray(items)) return items;
  return items && typeof items === "object" ? [items] : [];
}

/**
 * @param {string} endpoint
 * @param {string} serviceKey
 * @param {Record<string, string>} params
 */
export async function fetchDataGoJson(endpoint, serviceKey, params) {
  let httpStatus = 0;
  let resultCode = "";
  let resultMsg = "";
  let rows = [];

  for (const url of buildDataGoUrls(endpoint, serviceKey, params)) {
    const { text, status } = await fetchDataGoText(url);
    httpStatus = status;
    const data = parseDataGoPayload(text);
    if (!data) {
      if (status === 403) {
        resultCode = "HTTP403";
        resultMsg = "공공데이터가 요청을 거부했습니다(403). 인증키·활용신청 승인을 확인하세요.";
      }
      continue;
    }
    resultCode = dataGoCode(data);
    resultMsg = dataGoMessage(data) || resultMsg;
    if (!dataGoOk(data)) continue;
    rows = dataGoRows(data);
    return { ok: true, rows, resultCode, resultMsg, httpStatus };
  }

  return { ok: false, rows: [], resultCode, resultMsg, httpStatus };
}