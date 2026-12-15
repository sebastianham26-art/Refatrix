// =====================================================================
// Refatrix ERP · pfCatalogRoutes.js — REFATRIX Platform 「제품 카탈로그 점검」 (0302 · 2026-10-27)
//   화면: REFATRIX Platform 의 catalog.html (원본 refatrix-api/templates/catalog_platform.html)
//
//   POST   /api/pf-catalog/login {token, name, user_key}   플랫폼 세션 → 1시간 토큰(typ pf_cat · ERP API 는 전부 401)
//   GET    /api/pf-catalog/summary                         상태별 건수(미검토 · 작성중 · 확인완료 · 재확인)
//   GET    /api/pf-catalog/dev-requests                    0순위 고객요청 개발필요(개발요청 미완료 · SYD 코드별) — 2026-11-09
//   GET    /api/pf-catalog/perf?codes=&months=&fresh=&only=  CTR 제품별 실적 수량(견적 · 매출 · 운송 · 백오더 · 실적 없음 포함) — 2026-11-10
//   GET    /api/pf-catalog/purchases?codes=&fresh=         CTR 제품별 구매(발주) 이력 — 2026-11-11
//   GET    /api/pf-catalog/stock?codes=&fresh=             CTR 제품별 재고(가용 · 실물 · 예약) — 2026-11-11
//   GET    /api/pf-catalog/items?q=&status=&active=&sort=&limit=&offset=
//   POST   /api/pf-catalog/items {code, name, scode, app, oe, material, pos, category, note, source}
//          → 샘플 검토 신규 CTR 생성(개발 중 · 판매 비활성 · 확인완료) 201 · 같은 코드 409 CODE_EXISTS · 0326 전 501 — 2026-11-11
//   GET    /api/pf-catalog/items/:id                       1건 + ERP 변경 이력 + 확인 이력 + 나눠 넣기 미리보기
//   POST   /api/pf-catalog/preview {scode, app, oe}        입력 중 미리보기(저장하지 않음)
//   PUT    /api/pf-catalog/items/:id/draft {fields, note}  수정안 저장(ERP 는 아직 그대로)
//   DELETE /api/pf-catalog/items/:id/draft                 수정안 버리기
//   POST   /api/pf-catalog/items/:id/confirm {fields?, resolve?, note?}
//          → ERP 제품 마스터 즉시 반영(승인 없음) · 제품 이력 「CTR 확인(Platform)」 · CRM 즉시 전송 예약
//          → 그사이 ERP 에서 같은 칸이 바뀌었으면 409 conflict(아무것도 바꾸지 않음 · 입력은 수정안으로 보존)
//
//   POST   /api/pf-catalog/vehicles {brand, model, year_from, year_to, segment, origin, kind, source, ref, sales_ytd, oe:[…]}
//          → 플랫폼 신규 차종(📈 시장 데이터) 받기 — 201 새로 · 200 existed(같은 이름 키 또는 ref) · 422 brand/model 없음 · 0346 전 501
//          → 제품찾기(차종) 메이커 · 모델 · 연식 목록에 바로 보인다(연결된 제품 없어도) — src/pfVehicles.js · 2026-11-27
//   GET    /api/pf-catalog/vehicles?q=                     받은 차종 + ERP 에서 연결된 제품 수 · 적용차종 연식(q 없으면 시장 데이터 차종 전부 · 최대 1000)
//   GET    /api/pf-catalog/vehicles/oe?linked=false|true|all&q=   12-04 · 차종 견적 OE 줄(미연결 = ERP 제품 없음)
//   2026-12-04 (v3) · POST vehicles mode:'append'(dup) · 기존 차종 = ERP 제품찾기 모델('KIA K3 Sedán' → K3) · 응답 lines · warn · updated.dup
//   2026-12-02 · vehicles 이미 있음 → OE 참고(cat+pos 교체 · 새 줄 추가) · sales_ytd · segment · origin 갱신 · 연식은 빈 칸만 → updated:{oe, fields}
//              · items 에 경쟁사 코드 baw · grob · vazlo · kyb · moog · yoko(' // ' 구분) + refs · ?fields= 로 칸 줄이기
//              · confirm 409 에 message · current · GET /api/pf-catalog/health(인증 없음)
//   2026-12-14 · BAW 코드 칸(0385 products.baw · product_baw_codes) — [REFATRIX-BAW-COLUMN]
//              · items · items/:id 의 baw = **ERP 제품 BAW 칸**(' // ' 구분 · 없으면 '') · q 가 BAW 로도 찾는다(하이픈 · 공백 · 대소문자 무시)
//              · 크로스레퍼런스 마스터에서 온 BAW 는 baw_xref(종전 baw 값) · refs.BAW 는 그대로 마스터 값
//              · confirm · items(create) 가 fields.baw / baw 를 받는다 — 보내지 않으면 기존 값 그대로
//              · health.routes 에 'items.baw'(0385 적용 후에만) — 플랫폼은 이 값이 있을 때만 BAW 확정을 보낸다
//   POST   /api/pf-catalog/items/:id/oe-add {oe, note, source}   12-02b · 샘플 계획표 견적 OE 를 OE 칸 끝에 추가만(확인완료 아님)
//          confirm 에 mode:'oe_add' 또는 note 「샘플 계획표 · 견적 OE 추가…」 가 오면 같은 처리(플랫폼 v12 과도기)
//
//   신원: 플랫폼 세션을 ERP 서버가 플랫폼 RPC app_log 로 직접 확인한다(설문 · 마케팅 이미지와 같은 방식).
//   가격 · 재고는 이 라우트들이 읽지도 쓰지도 않는다.
// =====================================================================
import geoip from 'geoip-lite';
import { logEvent } from '../audit.js';
import { query } from '../db.js';
import { authGuard, requireDirector } from '../middleware/authGuard.js';
import { platformApi } from '../surveyViewer.js';
import { scheduleDevMatchSweep } from '../devMatchSweep.js';
import { pushProductsSoon } from '../productSync.js';
import { loadDevReqItems } from '../devReqPush.js';   // 2026-11-09 · 0순위 보조 조회
import { loadPerf, parseMonths, parseCodes } from '../pfPerf.js';   // 2026-11-10 · 제품별 실적 수량
import { loadPurchases, loadStock } from '../pfInventory.js';         // 2026-11-11 · 재고연관성(구매이력 · 재고)
import { createItem, pfCreateReady, REQUIRED_422, SAMPLE_TRACK } from '../pfCatalogCreate.js';    // 2026-11-11 · 샘플 검토 신규 CTR 생성 · 12-14 샘플 진행
import { parseSampleResult, receiveSampleResult, sampleResultsReady, getById as getSampleResult } from '../pfSampleResults.js';   // 2026-12-15 · 샘플 판정 결과(0389)
import { parseApplications, appWarnings } from '../productImport.js';   // 2026-11-27 · 확인완료 적용차종 알림
import { competitorCodesFor, xrefMasterReady } from '../xrefMaster.js';
import { bawReady } from '../bawCodes.js';   // 2026-12-14 · 제품 BAW 칸(0385)   // 2026-12-02 · 제품 목록 경쟁사 코드
import { pfVehReady, normVehicleInput, receiveVehicle, listVehicles, oeMatches, linkLines, listVehicleOe } from '../pfVehicles.js';   // 2026-11-27 · 신규 차종 · 12-04 v3 append · 연결 상태
import {
  pfCatalogReady, listItems, summary, getItem, saveDraft, discardDraft, confirmItem,
  previewDerived, normValue, PF_FIELDS, exportItems, logExport, listExports, EXPORT_MAX,
  options, markReviewed, listBulkBatches, addOe,
} from '../pfCatalog.js';

// 접속 IP — 사설 · 로컬 주소는 위치를 알 수 없으니 비운다(presenceRoutes 와 같은 규칙).
function publicIp(req) {
  let ip = String(req.ip || (req.headers['x-forwarded-for'] || '').split(',')[0] || '').trim();
  if (ip.startsWith('::ffff:')) ip = ip.slice(7);
  if (!ip || ip === '::1' || ip === '127.0.0.1') return null;
  if (/^10\./.test(ip) || /^192\.168\./.test(ip) || /^172\.(1[6-9]|2[0-9]|3[01])\./.test(ip) || /^(fc|fd)/i.test(ip)) return null;
  return ip;
}
const num = (v, lim) => { const n = Number(v); return Number.isFinite(n) && Math.abs(n) <= lim ? n : null; };

const PF_TYP = 'pf_cat';
export const PF_API_VERSION = '2026-12-15';   // 12-15 · sample-results · items.create 샘플 진행 (12-14 BAW 칸 포함)
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const clean = (v, n) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, n) || null;
const idOf = (v) => { const n = Number(v); return Number.isInteger(n) && n > 0 ? n : null; };

/** 보낸 칸만 골라낸다 — 모르는 칸·가격·재고는 여기서 버린다. */
function pickFields(b) {
  const src = b && typeof b === 'object' ? b : {};
  const out = {};
  for (const f of PF_FIELDS) if (src[f] !== undefined) out[f] = src[f] == null ? '' : String(src[f]).slice(0, 8000);
  return out;
}
/** 화면이 열 때 받은 ERP 값 — 「그사이 바뀌었는지」 판단의 기준. */
function pickLoaded(b) {
  if (!b || typeof b !== 'object') return null;
  const out = {};
  for (const f of PF_FIELDS) if (b[f] !== undefined) out[f] = b[f] == null ? null : String(b[f]).slice(0, 8000);
  return out;
}
const pickRev = (v) => (v === undefined || v === null ? undefined : String(v).slice(0, 64));
function pickResolve(b) {
  const out = {};
  if (!b || typeof b !== 'object') return out;
  for (const f of PF_FIELDS) if (b[f] === 'mine' || b[f] === 'erp') out[f] = b[f];
  return out;
}

const CONFLICT_MSG = {
  stale_review: '다른 사람이 먼저 고쳤습니다 — 새로 읽은 뒤 다시 보내 주세요',
  stale: '화면을 연 뒤 ERP 에서 값이 바뀌었습니다 — 새로 읽은 뒤 다시 보내 주세요',
  conflict: '같은 칸이 ERP 에서도 바뀌었습니다 — 어느 값을 쓸지 골라 주세요',
  locked: '지금은 고칠 수 없는 품목입니다',
};

// 12-02 · 제품 목록 경쟁사 코드 — ERP 이름(xrefMaster) → 응답 칸 이름. VASLO 는 ERP 에서 VAZLO 로 통일돼 있다.
//   12-14 · baw 는 ERP 제품 BAW 칸(rowView)이 쓴다 — 마스터의 BAW 는 baw_xref 로 옮겼다(refs.BAW 는 그대로 마스터 값).
const COMP_FIELDS = [['BAW', 'baw_xref'], ['GROB', 'grob'], ['VAZLO', 'vazlo'], ['KYB', 'kyb'], ['MOOG', 'moog'], ['YOKOMITSU', 'yoko']];
async function attachCompetitors(items) {
  if (!items || !items.length) return items;
  let map = new Map();
  try { map = await competitorCodesFor(items.map((it) => it.code), COMP_FIELDS.map(([b]) => b)); } catch (_) { map = new Map(); }
  for (const it of items) {
    const m = map.get(it.code) || {};
    const refs = {};
    for (const [b, f] of COMP_FIELDS) {
      const s = (m[b] || []).join(' // ');
      it[f] = s;
      if (s) refs[f === 'yoko' ? 'YOKO' : b] = s;
    }
    it.refs = refs;
  }
  return items;
}
/** ?fields=code,scode,oe,baw — 응답을 줄일 때. id · code · rev 는 늘 남긴다. 없거나 모르는 이름뿐이면 전부. */
function pickItemFields(items, fieldsQ) {
  const want = String(fieldsQ || '').split(',').map((s) => s.trim()).filter(Boolean);
  if (!want.length) return items;
  const keep = new Set(['id', 'code', 'rev', ...want]);
  return items.map((it) => { const o = {}; for (const k of Object.keys(it)) if (keep.has(k)) o[k] = it[k]; return o; });
}

export default async function pfCatalogRoutes(app) {
  // 12-02 · 상태 확인(인증 없음 · 민감 정보 없음) — 플랫폼이 「ERP 대기」 이유를 보여 줄 때
  app.get('/api/pf-catalog/health', async (req, reply) => {
    reply.header('cache-control', 'no-store');
    const [cat, veh, xm, baw, cr, sr] = await Promise.all([pfCatalogReady(), pfVehReady(), xrefMasterReady(), bawReady(), pfCreateReady(), sampleResultsReady()]);
    const routes = ['login', 'items', 'items.create', 'confirm', 'oe-add', 'vehicles', 'vehicles.get', 'vehicles.post', 'vehicles.oe', 'sample-results', 'health'];
    // 12-14 · BAW 칸(0385)이 있고 카탈로그 API 가 열려 있을 때만 — 없으면 플랫폼은 BAW 확정을 「ERP 대기」 로 쌓아 둔다
    if (baw && cat) routes.splice(2, 0, 'items.baw');
    return {
      ok: true, version: PF_API_VERSION,
      // 12-04 · 차종 OE 참조는 별도 표가 아니라 pf_vehicles.oe_ref(JSONB) 에 있다 — pf_vehicle_oe 는 같은 값
      // 12-15 · items.create(0326) · sample-results(0389) 준비 여부 — false 면 그 API 는 501(플랫폼 「ERP 대기」)
      migrations: { pf_catalog: cat, pf_vehicles: veh, pf_vehicle_oe: veh, xref_master: xm, products_baw: baw, pf_catalog_create: cr, sample_results: sr },
      routes,
    };
  });

  async function guard(req, reply) {
    try { await req.jwtVerify(); } catch { return reply.code(401).send({ error: 'unauthorized' }); }
    const u = req.user || {};
    if (u.typ !== PF_TYP || !u.uk) return reply.code(401).send({ error: 'unauthorized' });
    if (!(await pfCatalogReady())) return reply.code(503).send({ error: 'migration_required' });
    req.pf = { key: String(u.uk), name: String(u.name || 'REFATRIX Platform'), pt: u.pt ? String(u.pt) : null };
    reply.header('cache-control', 'no-store');
  }
  const G = { preHandler: [guard] };

  /** 플랫폼 활동 로그(비트코라)에 남긴다 — 응답을 기다리게 하지 않는다. */
  function pfLog(req, txt) {
    if (!req.pf || !req.pf.pt) return;
    platformApi.log(req.pf.pt, txt).catch(() => {});
  }

  app.post('/api/pf-catalog/login', async (req, reply) => {
    const b = req.body || {};
    const tok = String(b.token || '').trim();
    if (!UUID_RE.test(tok)) return reply.code(401).send({ error: 'platform_session_invalid' });
    const chk = await platformApi.log(tok, '제품 카탈로그 점검 접속 (ERP 연동)');
    if (!chk.ok) return reply.code(chk.invalid ? 401 : 502).send({ error: chk.invalid ? 'platform_session_invalid' : (chk.error || 'platform_unreachable') });
    const name = clean(b.name, 80) || 'REFATRIX Platform';
    const uk = clean(b.user_key, 80) || name;
    await logEvent({ userId: null, action: 'login', target: 'pf_catalog:' + name, result: 'success' }).catch(() => {});
    const token = await reply.jwtSign({ sub: 'pfcat', typ: PF_TYP, uk, name, pt: tok }, { expiresIn: '1h' });
    return { token, name, ready: await pfCatalogReady() };
  });

  app.get('/api/pf-catalog/summary', G, async () => summary());

  // 0순위 「고객요청 개발필요」 직접 조회(읽기 전용 · 이벤트 누락 대비 보조) — 푸시와 같은 목록 · 가격·고객명 없음
  app.get('/api/pf-catalog/dev-requests', G, async () => {
    const items = [...(await loadDevReqItems()).values()];
    items.sort((a, b) => (b.qty - a.qty) || (a.syd < b.syd ? -1 : a.syd > b.syd ? 1 : 0));
    return { items };
  });

  // 제품별 실적 수량(읽기 전용) — 수량 · 건수만, 가격 · 금액 · 고객명 없음. 기준은 src/pfPerf.js 머리말.
  //   ?codes=CQ0500R,CB0001 일부만 · ?months=12(기본) | 1~120 | all · ?fresh=1 10분 캐시 건너뛰기
  //   기본 = 대상 CTR 코드 전부(실적 없음은 has_perf:false · perf_status:'none') · ?only=perf 실적 있는 코드만
  app.get('/api/pf-catalog/perf', G, async (req) => {
    const q = req.query || {};
    return loadPerf({ months: parseMonths(q.months), codes: parseCodes(q.codes), fresh: q.fresh === '1' || q.fresh === 'true', onlyPerf: q.only === 'perf' });
  });

  // 재고연관성 — 구매이력 · 재고(읽기 전용 · 수량만, 원가 · 금액 없음). 기준은 src/pfInventory.js 머리말.
  //   ?codes=CB0002,CQ0500R 일부만 · ?fresh=1 5분 캐시 건너뛰기
  const freshOf = (q) => q.fresh === '1' || q.fresh === 'true';
  app.get('/api/pf-catalog/purchases', G, async (req) => {
    const q = req.query || {};
    return loadPurchases({ codes: parseCodes(q.codes), fresh: freshOf(q) });
  });
  app.get('/api/pf-catalog/stock', G, async (req) => {
    const q = req.query || {};
    return loadStock({ codes: parseCodes(q.codes), fresh: freshOf(q) });
  });

  app.get('/api/pf-catalog/items', G, async (req) => {
    const q = req.query || {};
    const r = await listItems({
      q: String(q.q || '').slice(0, 80), status: String(q.status || ''), active: String(q.active || 'all'), round: String(q.round || ''), tag: String(q.tag || ''),
      sort: String(q.sort || 'code'), limit: q.limit, offset: q.offset,
    });
    // 12-02 · 경쟁사 코드 참조(BAW · GROB · VAZLO · KYB · MOOG · YOKO) — 칸마다 ' // ' 로 이은 문자열 + refs
    await attachCompetitors(r.items);
    const items = pickItemFields(r.items, q.fields);
    return { ...r, items, limit: Math.max(1, Math.min(200, parseInt(q.limit, 10) || 50)), offset: Math.min(1000000, Math.max(0, parseInt(q.offset, 10) || 0)) };
  });

  // 플랫폼 신규 CTR 생성(샘플 검토 · SYD 카탈로그 행 검토) — 규칙은 src/pfCatalogCreate.js 머리말. 권한 = pf-catalog 로그인 사용자 전부(확인완료와 같음).
  //   0326 전에는 501 → 플랫폼은 「ERP 전송 대기」 로 남겨 두었다가 [↻ ERP 재전송] 때 다시 보낸다.
  app.post('/api/pf-catalog/items', G, async (req, reply) => {
    if (!(await pfCreateReady())) return reply.code(501).send({ error: 'migration_required', detail: 'ERP 마이그레이션 0326 적용 전입니다.' });
    const r = await createItem(req.body, { pf: req.pf });
    if (r.status === 409) return reply.code(409).send(r.body);
    // 12-14 · 샘플 진행은 필수 칸 누락을 요청서대로 422 { error:"code · name · category 필수" } — 다른 출처는 기존 400 그대로
    const srcIn = String((req.body && req.body.source) || '').trim().toLowerCase();
    if (r.error && srcIn === SAMPLE_TRACK && REQUIRED_422.has(r.error)) return reply.code(422).send({ ...r, code: r.error, error: 'code · name · category 필수' });
    if (r.error) return reply.code(400).send(r);
    pushProductsSoon([r.code], { app });          // CRM 에는 비활성으로 — 가격 없이 판매 중으로 나가지 않는다
    if (r.has_syd || r.has_oe || r.has_baw) scheduleDevMatchSweep({});   // 개발요청 자동 매칭(개발완료 전환) 점검
    const note = req.body && req.body.note ? String(req.body.note).slice(0, 300) : null;
    await logEvent({ userId: null, action: 'create', target: 'pf_catalog_create',
      detail: { code: r.code, by: req.pf.name, category: r.category, source: r.source, note } }).catch(() => {});
    pfLog(req, `${r.source_label} 신규 CTR 생성 · ${r.code} (ERP 제품 · 개발 중)`);
    const created = await getItem(r.id);
    // 12-14 · ERP 상태 이름(요청서 [REFATRIX-SAMPLE-RESULT] 1번) — item.status 는 카탈로그 점검 상태(ok)라 그대로 두고 별도 칸으로
    return reply.code(201).send({ ok: true, status: r.dev_status, item: { ...created, erp_status: r.dev_status, active: false }, warnings: r.warnings });
  });

  // 12-14 · 샘플 판정 결과(📦 샘플 진행 · CTR 개발자 판정 5종) — 규칙은 src/pfSampleResults.js 머리말. 권한 = pf-catalog 로그인 사용자 전부.
  //   0389 전에는 501 → 플랫폼은 「ERP 대기」로 보관했다가 다시 보낸다. 처음 201 · 같은 ref 200(바뀌면 이전 값 이력).
  app.post('/api/pf-catalog/sample-results', G, async (req, reply) => {
    if (!(await sampleResultsReady())) return reply.code(501).send({ error: 'migration_required', detail: 'ERP 마이그레이션 0389 적용 전입니다.' });
    const p = parseSampleResult(req.body);
    if (p.error) return reply.code(422).send({ error: p.error, code: p.code });
    const r = await receiveSampleResult(p.values, { receivedBy: req.pf.name });
    if (r.changed) {
      const v = p.values;
      await logEvent({ userId: null, action: r.status === 201 ? 'create' : 'update', target: 'pf_sample_result:' + v.ref,
        detail: { result: v.result, ctr: v.ctr || null, by: v.judged_by, received_by: req.pf.name } }).catch(() => {});
    }
    return reply.code(r.status).send({ ok: true, changed: r.changed, item: await getSampleResult(r.id) });
  });

  // 플랫폼 신규 차종(📈 시장 데이터 → 🚗 신규 차종 → ERP) — 규칙은 src/pfVehicles.js 머리말. 권한 = pf-catalog 로그인 사용자 전부.
  //   0346 전에는 501 → 플랫폼은 「ERP 대기」 로 남겼다가 30분마다 다시 보낸다.
  app.post('/api/pf-catalog/vehicles', G, async (req, reply) => {
    if (!(await pfVehReady())) return reply.code(501).send({ error: 'pf_vehicles 테이블 없음 — npm run migrate', code: 'migration_required', detail: 'ERP 마이그레이션 0346 적용 전입니다.' });
    const v = normVehicleInput(req.body);
    if (v.error) return reply.code(422).send({ error: v.error });
    const r = await receiveVehicle(v, { by: req.pf.name });
    // 12-04 · 줄마다 제품 연결 상태(linked · unlinked) — OE 가 ERP 제품 OE 색인에 있거나 ctr 로 온 CTR 제품이 있으면 linked
    const lines = await linkLines(v.oe);
    const matches = await oeMatches(v.oe);
    for (const ln of lines) for (const c of ln.products) if (!matches.some((m) => m.code === c)) matches.push({ code: c, oe: ln.oe });
    const up = r.updated || { oe: 0, dup: 0, fields: [] };
    const veh = r.vehicle;
    const detail = { id: veh.id, brand: veh.brand, model: veh.model, ref: v.ref, source: v.source, mode: v.mode, how: r.how,
      erp: r.erp ? r.erp.model : null, by: req.pf.name, oe: up.oe, dup: up.dup, fields: up.fields };
    if (r.created) {
      await logEvent({ userId: null, action: 'create', target: 'pf_vehicle', detail }).catch(() => {});
      pfLog(req, `${r.existed ? '기존 차종(ERP 제품찾기 ' + veh.brand + ' ' + veh.model + ')' : '신규 차종'} → ERP 등록 · ${v.brand} ${v.model_in}${v.year_from ? ' ' + v.year_from + '~' + (v.year_to || '') : ''} · OE ${up.oe}줄`);
    } else if (up.oe || up.fields.length) {
      await logEvent({ userId: null, action: 'update', target: 'pf_vehicle', detail }).catch(() => {});
      pfLog(req, `차종 → ERP ${v.mode === 'append' ? '덧붙임' : '갱신'} · ${veh.brand} ${veh.model} · OE ${up.oe}줄${up.dup ? ' · 중복 ' + up.dup : ''}${up.fields.length ? ' · ' + up.fields.join(', ') : ''}`);
    }
    const body = { vehicle: veh, existed: !!r.existed, updated: up, lines, matches, warn: r.warn || '', match: { how: r.how, erp: r.erp } };
    return reply.code(r.existed ? 200 : 201).send(body);
  });
  app.get('/api/pf-catalog/vehicles', G, async (req, reply) => {
    if (!(await pfVehReady())) return reply.code(501).send({ error: 'pf_vehicles 테이블 없음 — npm run migrate', code: 'migration_required' });
    const q = req.query || {};
    return { items: await listVehicles({ q: String(q.q || ''), limit: q.limit }) };
  });
  // 12-04 · 차종 OE 목록(미연결 = 아직 ERP 제품이 없는 견적 OE) — ?linked=false(기본)|true|all &q= OE · 브랜드 · 모델 · 품목
  app.get('/api/pf-catalog/vehicles/oe', G, async (req, reply) => {
    if (!(await pfVehReady())) return reply.code(501).send({ error: 'pf_vehicles 테이블 없음 — npm run migrate', code: 'migration_required' });
    const q = req.query || {};
    const linked = ['true', 'false', 'all'].includes(String(q.linked)) ? String(q.linked) : 'false';
    return listVehicleOe({ linked, q: String(q.q || ''), limit: q.limit });
  });

  app.get('/api/pf-catalog/items/:id', G, async (req, reply) => {
    const id = idOf(req.params.id);
    if (!id) return reply.code(400).send({ error: 'bad_id' });
    const it = await getItem(id);
    if (!it) return reply.code(404).send({ error: 'not_found' });
    return it;
  });

  app.post('/api/pf-catalog/preview', G, async (req) => {
    const f = pickFields(req.body);
    return previewDerived({ scode: normValue('scode', f.scode), app: normValue('app', f.app), oe: normValue('oe', f.oe) });
  });

  app.put('/api/pf-catalog/items/:id/draft', G, async (req, reply) => {
    const id = idOf(req.params.id);
    if (!id) return reply.code(400).send({ error: 'bad_id' });
    const b = req.body || {};
    const r = await saveDraft(id, { fields: pickFields(b.fields), note: b.note === undefined ? undefined : b.note, pf: req.pf,
      loaded: pickLoaded(b.loaded), rev: pickRev(b.rev) });
    if (r.error === 'stale_review' || r.error === 'locked') return reply.code(409).send({ ...r, item: await getItem(id) });
    if (r.error) return reply.code(r.error === 'not_found' ? 404 : 400).send(r);
    return { ok: true, fields: r.fields, item: await getItem(id) };
  });

  app.delete('/api/pf-catalog/items/:id/draft', G, async (req, reply) => {
    const id = idOf(req.params.id);
    if (!id) return reply.code(400).send({ error: 'bad_id' });
    await discardDraft(id);
    const it = await getItem(id);
    if (!it) return reply.code(404).send({ error: 'not_found' });
    return { ok: true, item: it };
  });

  // ── 엑셀 다운로드 — 위치(GPS) · 일시 · IP 를 남기고 나서 데이터를 준다 ──
  //   body { filters:{q,status,active}, gps:{lat,lng,acc}|null, gps_status:'ok'|'denied'|'unavailable' }
  //   위치 권한을 거부하면 내려주지 않는다(플랫폼 로그인과 같은 원칙 — 위치 기록은 필수).
  //   시간 초과 · 미지원(unavailable)은 IP 로 추정한 도시만 남기고 허용한다.
  app.post('/api/pf-catalog/export', G, async (req, reply) => {
    const b = req.body || {};
    if (b.gps_status === 'denied') return reply.code(403).send({ error: 'location_required' });
    const g0 = b.gps && typeof b.gps === 'object' ? b.gps : {};
    const lat = num(g0.lat, 90); const lng = num(g0.lng, 180); const acc = num(g0.acc, 1e7);
    const hasGps = lat != null && lng != null;
    const f0 = b.filters && typeof b.filters === 'object' ? b.filters : {};
    const filters = { q: String(f0.q || '').slice(0, 80), status: String(f0.status || ''), active: f0.active === '1' ? '1' : 'all',
      round: String(f0.round || '').slice(0, 8), tag: String(f0.tag || '').slice(0, 10) };
    const data = await exportItems(filters);
    const ip = publicIp(req);
    let geo = null; if (ip) { try { geo = geoip.lookup(ip); } catch (_) { geo = null; } }
    const rec = await logExport({
      pf_user: req.pf.key, pf_user_name: req.pf.name, row_count: data.items.length, filters,
      gps_status: hasGps ? 'ok' : 'unavailable', gps_lat: hasGps ? lat : null, gps_lng: hasGps ? lng : null, gps_acc: hasGps ? acc : null,
      ip, geo_city: geo && geo.city ? geo.city : null, geo_region: geo && geo.region ? geo.region : null,
      geo_country: geo && geo.country ? geo.country : null, user_agent: String(req.headers['user-agent'] || '').slice(0, 300) || null,
    });
    pfLog(req, `제품 카탈로그 엑셀 다운로드 · ${data.items.length}건 · #${rec.id}${hasGps ? '' : ' (GPS 없음)'}`);
    await logEvent({ userId: null, action: 'export', target: 'pf_catalog_export', detail: { id: rec.id, by: req.pf.name, rows: data.items.length } }).catch(() => {});
    return { export_id: rec.id, at: rec.created_at, by: req.pf.name, max: EXPORT_MAX, ...data };
  });

  // ── 고르기 목록(제품명 · 소재) ──
  app.get('/api/pf-catalog/options', G, async () => options());

  // ── 디렉터(ERP) — CTR 코드 엑셀 일괄 「검토완료」 ──
  //   body { codes:[...], file_name }  — 화면이 엑셀을 읽어 코드만 보낸다(최대 30,000)
  app.post('/api/pf-catalog/admin/mark-reviewed', { preHandler: [authGuard, requireDirector], bodyLimit: 4 * 1024 * 1024 }, async (req, reply) => {
    if (!(await pfCatalogReady())) return reply.code(503).send({ error: 'migration_required' });
    const b = req.body || {};
    const codes = Array.isArray(b.codes) ? b.codes.slice(0, 30000) : [];
    if (!codes.length) return reply.code(400).send({ error: 'no_codes' });
    const uid = req.ctx && req.ctx.perm ? req.ctx.perm.userId : null;
    let uname = null;
    try { uname = (await query(`SELECT name FROM users WHERE id=$1`, [uid])).rows[0]?.name || null; } catch (_) {}
    // 0304 · 차수(1~9)와 검토일(YYYY-MM-DD) — 검토일은 내일 이후면 거절(입력 실수)
    const round = b.round == null || b.round === '' ? null : parseInt(b.round, 10);
    if (round != null && !(round >= 1 && round <= 9)) return reply.code(400).send({ error: 'bad_round' });
    const day = b.reviewed_on ? String(b.reviewed_on).slice(0, 10) : null;
    if (day && (!/^\d{4}-\d{2}-\d{2}$/.test(day) || Number.isNaN(Date.parse(day + 'T00:00:00Z')) || day > new Date(Date.now() + 18 * 3600e3).toISOString().slice(0, 10))) {
      return reply.code(400).send({ error: 'bad_date' });
    }
    const r = await markReviewed(codes, { userId: uid, userName: uname, fileName: b.file_name, round, reviewedOn: day });
    await logEvent({ userId: uid, action: 'update', target: 'pf_catalog_bulk_reviewed', detail: { batch: r.batch_id, marked: r.marked, codes: r.codes_in, round: r.round, reviewed_on: r.reviewed_on } }).catch(() => {});
    return r;
  });
  app.get('/api/pf-catalog/admin/bulk', { preHandler: [authGuard, requireDirector] }, async (req, reply) => {
    if (!(await pfCatalogReady())) return reply.code(503).send({ error: 'migration_required' });
    reply.header('cache-control', 'no-store');
    return { items: await listBulkBatches({ limit: (req.query || {}).limit }) };
  });

  // ── 디렉터(ERP) — 다운로드 기록 보기 ──
  app.get('/api/pf-catalog/admin/exports', { preHandler: [authGuard, requireDirector] }, async (req, reply) => {
    if (!(await pfCatalogReady())) return reply.code(503).send({ error: 'migration_required' });
    reply.header('cache-control', 'no-store');
    return listExports({ limit: (req.query || {}).limit, offset: (req.query || {}).offset });
  });

  // 12-02b · 샘플 계획표 「견적 OE 추가」 — OE 번호만 덧붙인다. 확인완료로 기록하지 않는다(src/pfCatalog.js addOe).
  //   body { oe: '54500-1G999' | ['…'], note, source:'refatrix-sample-plan' }
  //   200 { ok, code, added:[…], already:[…], item } · 422 OE 없음 · 404
  async function oeAdd(req, reply, id, oe, note) {
    const r = await addOe(id, { oe, note, pf: req.pf });
    if (r.error === 'not_found') return { status: 404, body: { error: 'not_found' } };
    if (r.error) return { status: 422, body: { error: 'OE 번호가 없습니다' } };
    if (r.added.length) {
      pushProductsSoon([r.code], { app });
      scheduleDevMatchSweep({});
      await logEvent({ userId: null, action: 'update', target: 'pf_catalog_oe_add',
        detail: { code: r.code, by: req.pf.name, added: r.added, note: note ? String(note).slice(0, 300) : null } }).catch(() => {});
      pfLog(req, `샘플 계획표 OE 추가 · ${r.code} · ${r.added.join(', ')} (ERP 반영 · 확인완료 아님)`);
    }
    return { status: 200, body: r };
  }
  app.post('/api/pf-catalog/items/:id/oe-add', G, async (req, reply) => {
    const id = idOf(req.params.id);
    if (!id) return reply.code(400).send({ error: 'bad_id' });
    const b = req.body || {};
    const o = await oeAdd(req, reply, id, b.oe, b.note);
    if (o.status !== 200) return reply.code(o.status).send(o.body);
    return { ok: true, code: o.body.code, added: o.body.added, already: o.body.already, item: await getItem(id) };
  });

  app.post('/api/pf-catalog/items/:id/confirm', G, async (req, reply) => {
    const id = idOf(req.params.id);
    if (!id) return reply.code(400).send({ error: 'bad_id' });
    const b = req.body || {};
    // 12-02b · 과도기 안전장치 — 플랫폼 v12 샘플 계획표 [⇪ERP] 는 아직 confirm 으로 보낸다(note 「샘플 계획표 · 견적 OE 추가 …」).
    //   이 요청은 확인완료로 처리하지 않고 oe-add 와 똑같이 OE 번호만 덧붙인다. 응답 모양은 confirm 과 맞춘다.
    if (b.mode === 'oe_add' || /^\s*샘플 계획표\s*·\s*견적 OE 추가/.test(String(b.note || ''))) {
      const f = b.fields && typeof b.fields === 'object' ? b.fields : {};
      const o = await oeAdd(req, reply, id, b.oe !== undefined ? b.oe : f.oe, b.note);
      if (o.status !== 200) return reply.code(o.status).send(o.body);
      const r = o.body;
      return { ok: true, code: r.code, applied: r.added.length ? { oe: { from: r.from, to: r.to } } : {}, chosen: {}, app_warnings: [],
        mode: 'oe_add', added: r.added, already: r.already, item: await getItem(id) };
    }
    const r = await confirmItem(id, {
      fields: pickFields(b.fields), resolve: pickResolve(b.resolve),
      note: b.note === undefined ? undefined : b.note, pf: req.pf, loaded: pickLoaded(b.loaded), rev: pickRev(b.rev),
    });
    if (r.error === 'not_found') return reply.code(404).send(r);
    if (r.error === 'conflict' || r.error === 'stale' || r.error === 'stale_review' || r.error === 'locked') {
      // error 코드는 카탈로그 점검 화면이 그대로 쓴다 — 12-02 · 사람이 읽을 message 와 지금 값 current 를 덧붙인다
      const cur = await getItem(id);
      return reply.code(409).send({ ...r, message: CONFLICT_MSG[r.error] || CONFLICT_MSG.stale, item: cur, current: cur });
    }
    if (r.error) return reply.code(400).send(r);

    const changed = Object.keys(r.applied);
    // 바뀐 것이 있을 때만 — 「그대로 맞음」 확인은 ERP 값이 그대로라 보낼 것이 없다.
    if (changed.length) {
      pushProductsSoon([r.code], { app });
      if (r.applied.scode || r.applied.oe || r.applied.baw) scheduleDevMatchSweep({});
    }
    await logEvent({ userId: null, action: 'update', target: 'pf_catalog_confirm',
      detail: { code: r.code, by: req.pf.name, fields: changed, chosen: Object.keys(r.chosen) } }).catch(() => {});
    pfLog(req, `제품 카탈로그 확인완료 · ${r.code} · ${changed.length ? `수정 ${changed.length}칸(${changed.join(', ')})` : '변경 없음'} (ERP 반영)`);
    // 2026-11-27 · 적용차종 중 ERP 제품찾기(차종)에 안 나올 항목(메이커 · 연식 못 읽음) — 확인은 그대로, 알림만
    const appWarn = r.applied.app ? appWarnings(parseApplications(r.applied.app.to)) : [];
    return { ok: true, code: r.code, applied: r.applied, chosen: r.chosen, app_warnings: appWarn, item: await getItem(id) };
  });
}
