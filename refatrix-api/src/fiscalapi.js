// =====================================================================
// Refatrix ERP · fiscalapi.js — FiscalAPI(PAC) REST 호출 (2026-12-08 · 0371)
//
//   npm 패키지 없이 fetch 로 직접 부른다(Railpack 빌드에 새 의존성 없음).
//   · 기본 주소: test → https://test.fiscalapi.com · live → https://live.fiscalapi.com
//   · 헤더: X-API-KEY · X-TENANT-KEY · X-TIME-ZONE(America/Mexico_City) · Idempotency-Key(발행만)
//   · 응답 껍데기: { succeeded, data, message, details, httpStatusCode }
//   · 키는 관리 › 외부 서비스 키(FISCALAPI_API_KEY · FISCALAPI_TENANT · FISCALAPI_ENV)
//     — secrets.js 가 process.env 에 심어 준다.
// =====================================================================

let fetchImpl = (...a) => fetch(...a);
export function _setFetch(fn) { fetchImpl = fn || ((...a) => fetch(...a)); }   // 테스트용

export function faEnv() {
  const e = String(process.env.FISCALAPI_ENV || 'test').trim().toLowerCase();
  return e === 'live' ? 'live' : 'test';
}
export function faConfig() {
  const env = faEnv();
  return {
    env,
    base: String(process.env.FISCALAPI_URL || (env === 'live' ? 'https://live.fiscalapi.com' : 'https://test.fiscalapi.com')).replace(/\/+$/, ''),
    apiKey: String(process.env.FISCALAPI_API_KEY || '').trim(),
    tenant: String(process.env.FISCALAPI_TENANT || '').trim(),
  };
}
export function faReady() { const c = faConfig(); return !!(c.apiKey && c.tenant); }

// 반환: { ok, status, data, message, details, network, timeout }
//   ok = HTTP 2xx 이고 succeeded !== false
//   network/timeout = 결과를 모름(발행됐을 수도 있음) → 같은 Idempotency-Key 로 재시도해야 함
export async function faRequest(method, path, body, { idemKey, timeoutMs = 45000 } = {}) {
  const cfg = faConfig();
  if (!cfg.apiKey || !cfg.tenant) return { ok: false, status: 0, message: 'FiscalAPI 키가 설정돼 있지 않습니다(관리 › 외부 서비스 키)', notConfigured: true };
  const headers = {
    'X-API-KEY': cfg.apiKey,
    'X-TENANT-KEY': cfg.tenant,
    'X-TIME-ZONE': 'America/Mexico_City',
    Accept: 'application/json',
  };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (idemKey) headers['Idempotency-Key'] = String(idemKey).slice(0, 64);
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), timeoutMs);
  let r;
  try {
    r = await fetchImpl(`${cfg.base}/${String(path).replace(/^\/+/, '')}`, {
      method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: ac.signal,
    });
  } catch (e) {
    const timeout = e && (e.name === 'AbortError' || /abort/i.test(String(e.message || '')));
    return { ok: false, status: 0, network: true, timeout, message: timeout ? `FiscalAPI 응답이 ${Math.round(timeoutMs / 1000)}초 안에 오지 않았습니다` : `FiscalAPI 에 연결하지 못했습니다: ${String((e && e.message) || e)}` };
  } finally { clearTimeout(t); }
  const text = await r.text().catch(() => '');
  let j = null;
  try { j = text ? JSON.parse(text) : null; } catch (_) { j = null; }
  const succeeded = j && typeof j === 'object' && 'succeeded' in j ? j.succeeded !== false : r.ok;
  let details = j ? (typeof j.details === 'string' ? j.details : (j.details || j.errors ? JSON.stringify(j.details || j.errors) : '')) : String(text || '').slice(0, 2000);
  // 2026-12-11 · 400 검증 실패의 항목 목록(ValidationFailure[])은 data 에 온다(FiscalAPI 문서) — details 는 요약 문구뿐
  if (j && !(r.ok && succeeded) && Array.isArray(j.data) && j.data.length && j.data.some((x) => x && (x.propertyName || x.errorMessage))) {
    details = JSON.stringify(j.data.map((x) => ({ propertyName: x.propertyName, errorMessage: x.errorMessage, attemptedValue: x.attemptedValue })));
  }
  let message = (j && (j.message || j.title)) || (r.ok ? '' : `HTTP ${r.status}`);
  // 2026-12-08b · FiscalAPI 는 4xx·5xx 에 공통 문구(「Sorry, it's not me, it's you.」 등)를 넣고 진짜 이유는 details 에 둔다
  if (!r.ok || !succeeded) {
    const why = explainDetails(details);
    if (why && (/^Sorry, it'?s not|Something went wrong/i.test(message) || !message)) message = why;
    else if (why && why !== message) message = `${message} — ${why}`;
    message = `${message} (HTTP ${r.status})`;
  }
  const out = {
    ok: r.ok && succeeded,
    status: r.status,
    data: j && typeof j === 'object' && 'data' in j ? j.data : j,
    message,
    details,
  };
  // 5xx·429 는 결과를 모르는 실패로 본다(같은 키로 재시도)
  if (!out.ok && (r.status >= 500 || r.status === 429)) out.network = true;
  return out;
}

// details(문자열 JSON 일 수 있음)에서 사람이 읽을 이유만 뽑기: 검증 실패 목록 · details 문장
export function explainDetails(details) {
  if (!details) return '';
  let d = details;
  for (let i = 0; i < 2 && typeof d === 'string'; i++) { try { d = JSON.parse(d); } catch (_) { break; } }
  if (typeof d === 'string') return d.slice(0, 500);
  const list = Array.isArray(d) ? d : (Array.isArray(d && d.failures) ? d.failures : Array.isArray(d && d.errors) ? d.errors : null);
  if (list && list.length) return list.slice(0, 5).map((x) => (x && (x.propertyName ? `${x.propertyName}: ` : '') + (x.errorMessage || x.message || JSON.stringify(x))) || '').join(' · ').slice(0, 600);
  if (d && typeof d.details === 'string') return d.details.slice(0, 500);
  if (d && typeof d === 'object' && !Array.isArray(d)) {
    const parts = Object.entries(d).map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(', ') : typeof v === 'object' ? JSON.stringify(v) : v}`);
    return parts.join(' · ').slice(0, 600);
  }
  return '';
}

export const fa = {
  me: () => faRequest('GET', 'api/v4/me'),
  people: (page = 1, size = 50) => faRequest('GET', `api/v4/people?PageNumber=${page}&PageSize=${Math.min(50, size)}`),   // pageSize 1~50
  person: (id) => faRequest('GET', `api/v4/people/${encodeURIComponent(id)}`),
  createInvoice: (inv, idemKey) => faRequest('POST', 'api/v4/invoices', inv, { idemKey, timeoutMs: 60000 }),
  cancel: (req) => faRequest('DELETE', 'api/v4/invoices', req, { timeoutMs: 60000 }),
  status: (id) => faRequest('POST', 'api/v4/invoices/status', { id }),
  pdf: (invoiceId) => faRequest('POST', 'api/v4/invoices/pdf', { invoiceId }),
  xml: (id) => faRequest('GET', `api/v4/invoices/${encodeURIComponent(id)}/xml`),
  invoices: (page = 1, size = 50) => faRequest('GET', `api/v4/invoices?PageNumber=${page}&PageSize=${Math.min(50, size)}`),   // 2026-12-09 · UUID 로 찾기(ERP 밖 발행분 가져오기)
  send: (invoiceId, toEmail) => faRequest('POST', 'api/v4/invoices/send', { invoiceId, toEmail }),
};

// 잔액(타임브레) — /me 응답의 balances[] 에서 타임브라도 크레딧
// 2026-12-10 · creditType 은 숫자(1 = 타임브레) · 배열에 없으면 잔액 0(FiscalAPI 문서) — 예전엔 null 이 돼 화면에서 숨겨졌다
//   사람(발행인) 응답이면 availableBalance 도 본다
export function stampBalance(x) {
  if (!x || typeof x !== 'object') return null;
  const b = Array.isArray(x.balances) ? x.balances : null;
  if (b) {
    const hit = b.find((v) => Number(v && v.creditType) === 1) || b.find((v) => /invoice|stamp|timbr|cfdi/i.test(String(v && v.creditType)));
    if (hit) return Number(hit.available ?? hit.availableBalance ?? 0);
  }
  if (x.availableBalance != null) return Number(x.availableBalance);
  return b ? 0 : null;
}
