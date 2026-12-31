// =====================================================================
// Refatrix ERP · salesAnalysis.js (2026-12-31 · 영업 › 판매분석)
//   판매분석 화면의 순수 계산(DB 없음): 권한 범위 · 카테고리 · 차종 묶기 · 응답 조립.
//   디렉터 결정(2026-12-31): 영업 메뉴 아래 · 영업사원 = 자기 팀 고객만, 디렉터·소시오 = 전체 ·
//     이익률 = 디렉터 + 매출총이익(grossprofit) 권한자만 · 재구매 기준 6개월.
//   교차표 · 제안 기회 계산은 화면(refatrix-salesanalysis.html)이 조건을 바꿀 때마다 바로 한다.
// =====================================================================
import { trendCat } from './salesTrend.js';
import { makerParts, makerCoreKey, modelGroupKey } from './vehicleMap.js';
import { teamArr } from './teams.js';
import { pageAllowed } from './permissions.js';

export const ANALYSIS_MONTHS = 36;      // 불러오는 판매 이력(이번 달 포함)
export const QUOTE_MONTHS = 12;         // 「견적만」으로 보는 견적 기간
export const REBUY_MONTHS = 6;          // 마지막 구매 후 이 기간이 지나면 「재구매」
export const ANALYSIS_PAGES = ['sales', 'quote'];

export const ANA_CATS = [
  { key: 'rotula', label: 'Rótula' }, { key: 'terminal_ext', label: 'Terminal exterior' },
  { key: 'terminal_int', label: 'Terminal interior' }, { key: 'horquilla', label: 'Horquilla' },
  { key: 'buje', label: 'Buje' }, { key: 'tornillo', label: 'Tornillo estabilizador' },
  { key: 'etc', label: 'Otros' }, { key: 'kit', label: 'Kit' }, { key: 'pro', label: 'PRO' },
];

/** 카테고리 — 판매 이력 화면(trendCat)과 같은 규칙 + Buje · Kit 을 따로 */
export function anaCat(name, code) {
  const c = String(code || '').trim().toUpperCase();
  if (/^K[0-9]{4,}$/.test(c)) return 'kit';
  if (/^\s*BUJE/i.test(String(name || '')) && !c.startsWith('PRO')) return 'buje';   // 「BUJE DE HORQUILLA」 = 부싱(컨트롤암 아님)
  const t = trendCat(name, code);
  if (t !== 'etc') return t;
  return /BUJE/i.test(String(name || '')) ? 'buje' : 'etc';
}

/** 이 화면을 열 수 있나 — 디렉터 · 소시오 항상, 그 밖은 매출 또는 견적 권한 */
export function canOpen(perm, isRegistered) {
  if (!perm) return false;
  if (perm.role === 'director' || perm.role === 'socio') return true;
  return ANALYSIS_PAGES.some((k) => pageAllowed(perm, k, isRegistered));
}
/** 고객 범위 — null = 전체, 배열 = 그 팀 고객만 */
export function analysisTeams(perm) {
  return perm.role === 'socio' ? null : teamArr(perm);
}
/** 이익률 — 디렉터 · 매출총이익 화면 권한자 */
export function canMargin(perm, isRegistered) {
  return perm.role === 'director' || pageAllowed(perm, 'grossprofit', isRegistered);
}

/** 적용차종 줄 → 차종(메이커 · 모델 표기 차이를 묶음) 목록 + 제품별 [차종 번호, 시작 연식, 끝 연식] */
export function buildVehicles(rows) {
  const by = new Map();
  const apps = new Map();
  for (const r of rows) {
    const parts = makerParts(r.maker);
    const mk0 = parts[0] || '';
    const mk = modelGroupKey(mk0, r.model);
    if (!mk) continue;
    const key = makerCoreKey(mk0) + '|' + mk;
    let v = by.get(key);
    if (!v) { v = { idx: by.size, names: new Map(), makers: new Set() }; by.set(key, v); }
    const nm = (mk0 + ' ' + String(r.model).trim()).trim();
    v.names.set(nm, (v.names.get(nm) || 0) + 1);
    parts.forEach((x) => v.makers.add(x));
    const pid = Number(r.product_id);
    if (!apps.has(pid)) apps.set(pid, []);
    apps.get(pid).push([v.idx, r.year_from == null ? null : Number(r.year_from), r.year_to == null ? null : Number(r.year_to)]);
  }
  const vehicles = [...by.values()].map((v) => ({
    name: [...v.names].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0][0],
    makers: [...v.makers].join(' '),
  }));
  return { vehicles, apps };
}
