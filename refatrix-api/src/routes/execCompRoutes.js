// 0398 · 인사 › 🔒 임원 보수 — /api/hr/exec-comp/*
//   볼 수 있는 사람: 디렉터 + 디렉터가 지정한 사용자(설정 viewer_ids) · 고치는 것은 디렉터만
//   인사 담당(hr_admin)도 지정되지 않으면 403 · 열람·변경은 감사 로그(audit_log)에 남김 · 자금계획에는 올리지 않음
import { query, withTx } from '../db.js';
import { authGuard } from '../middleware/authGuard.js';
import { logEvent } from '../audit.js';
import { getUsdMxnRate, getUsdKrwRate } from '../fx.js';
import { verifyPin } from '../auth.js';
import { windowTable, defaultFrom, addMonths, toMxnRate, r2, FREQ_STEP, FREQ_LABEL, KIND_LABEL } from '../execComp.js';

const KINDS = ['salary', 'tuition', 'housing', 'other'];
const CURS = ['MXN', 'USD', 'KRW'];
const isYm = (v) => /^\d{4}-(0[1-9]|1[0-2])$/.test(String(v || ''));
const isYmd = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) && !Number.isNaN(Date.parse(v));
const clean = (v, max = 200) => { const s = String(v ?? '').replace(/\s+/g, ' ').trim(); return s ? s.slice(0, max) : null; };
// 감사 로그 — audit_log.action 은 정해진 값만 → 표준 액션 + detail.hr 에 종류
const EC_ACT = { hr_exec_comp_view: 'page_view', hr_exec_comp_settings: 'update', hr_exec_comp_item_add: 'create', hr_exec_comp_item_edit: 'update',
  hr_exec_comp_item_del: 'delete', hr_exec_comp_pay: 'create', hr_exec_comp_pay_del: 'delete' };
const ecLog = ({ userId, action, target = null, detail = null }) => logEvent({ userId, action: EC_ACT[action] || 'update', target, detail: { hr: action, ...(detail || {}) } });
class Stop extends Error { constructor(code, error, extra = {}) { super(error); this.code = code; this.extra = extra; } }
const stop = (code, error, extra) => { throw new Stop(code, error, extra); };
async function run(reply, fn) {
  try { return await fn(); } catch (e) {
    if (e instanceof Stop) return reply.code(e.code).send({ error: e.message, ...e.extra });
    if (e && e.code === '42P01') return reply.code(503).send({ error: 'migration_required', migration: '0398' });
    throw e;
  }
}

async function loadSet(q = query) {
  const r = (await q(`SELECT recipient_name, to_char(start_date,'YYYY-MM-DD') AS start_date, agui_days, agui_md, viewer_ids, updated_at
                        FROM hr_exec_comp_settings WHERE id=1`)).rows[0];
  if (!r) return { recipient_name: null, start_date: null, agui_days: 15, agui_md: '12-17', viewer_ids: [] };
  return { ...r, agui_days: Number(r.agui_days), viewer_ids: (r.viewer_ids || []).map(Number) };
}
// 볼 수 있는가 — 테이블이 없으면(마이그레이션 전) 디렉터만
export async function execCompAccess(perm, q = query) {
  if (!perm) return { can_view: false, can_edit: false };
  const director = perm.role === 'director';
  if (director) return { can_view: true, can_edit: true };
  try {
    const s = await loadSet(q);
    return { can_view: s.viewer_ids.includes(Number(perm.userId)), can_edit: false };
  } catch (e) { return { can_view: false, can_edit: false }; }
}
async function viewGuard(req, reply) {
  const a = await execCompAccess(req.ctx && req.ctx.perm);
  if (!a.can_view) return reply.code(403).send({ error: 'exec_comp_forbidden' });
  req.ecAccess = a;
}
// 0401 고치기 = 디렉터 + 매번 디렉터 PIN(body.pin) · 틀리면 기록 · 10분에 5번 틀리면 10분 잠금
const pinFails = new Map();   // userId → [시각…]
async function editGuard(req, reply) {
  if (!(req.ctx && req.ctx.perm && req.ctx.perm.role === 'director')) return reply.code(403).send({ error: 'director_only' });
  const userId = Number(req.ctx.perm.userId), now = Date.now();
  const recent = (pinFails.get(userId) || []).filter((t) => now - t < 600000);
  if (recent.length >= 5) return reply.code(429).send({ error: 'pin_locked', note: 'PIN 을 여러 번 틀렸습니다. 10분 뒤 다시 하세요.' });
  const pin = req.body && req.body.pin != null ? String(req.body.pin) : '';
  const me = pin ? (await query(`SELECT pin_hash FROM users WHERE id=$1 AND deleted_at IS NULL`, [userId])).rows[0] : null;
  if (!pin || !me || !verifyPin(pin, me.pin_hash)) {
    if (pin) { recent.push(now); pinFails.set(userId, recent); await writeLog(userId, 'pin_fail', `${req.method} ${req.routeOptions && req.routeOptions.url}`, null, null).catch(() => {}); }
    return reply.code(403).send({ error: pin ? 'bad_pin' : 'pin_required', note: pin ? '디렉터 PIN 이 올바르지 않습니다.' : '디렉터 PIN 을 넣으세요.' });
  }
  pinFails.delete(userId);
  req.ecAccess = { can_view: true, can_edit: true };
}
async function writeLog(userId, action, target, before, after, q = query) {
  await q(`INSERT INTO hr_exec_comp_log (user_id, action, target, before, after) VALUES ($1,$2,$3,$4,$5)`,
    [userId, action, target, before == null ? null : JSON.stringify(before), after == null ? null : JSON.stringify(after)]);
}
const strip = (o) => { if (!o) return o; const x = { ...o }; delete x.pin; return x; };
const normItem = (r) => ({ id: Number(r.id), kind: r.kind, label: r.label, child_name: r.child_name || null, currency: r.currency, amount: Number(r.amount),
  freq: r.freq, start_month: r.start_month, end_month: r.end_month || null, note: r.note || null, deleted_at: r.deleted_at || null });
async function loadItems(q = query) {
  return (await q(`SELECT * FROM hr_exec_comp_items WHERE deleted_at IS NULL ORDER BY CASE kind WHEN 'salary' THEN 1 WHEN 'housing' THEN 2 WHEN 'tuition' THEN 3 ELSE 4 END, id`)).rows.map(normItem);
}
async function loadPays(from, to, q = query) {
  return (await q(`SELECT p.*, to_char(p.paid_date,'YYYY-MM-DD') AS paid_date, (to_jsonb(p)->>'method') AS method, u.name AS by_name FROM hr_exec_comp_payments p LEFT JOIN users u ON u.id=p.created_by
                    WHERE p.period BETWEEN $1 AND $2 ORDER BY p.period, p.id`, [from, to])).rows
    .map((p) => ({ id: Number(p.id), key: p.kind === 'aguinaldo' ? 'agui' : 'i' + p.item_id, item_id: p.item_id == null ? null : Number(p.item_id), kind: p.kind,
      period: p.period, amount: Number(p.amount), currency: p.currency, fx_mxn: Number(p.fx_mxn), amount_mxn: Number(p.amount_mxn), paid_date: p.paid_date, method: p.method || 'transfer', note: p.note || null, by_name: p.by_name || null }));
}
async function fxNow() {
  const [m, k] = await Promise.all([getUsdMxnRate().catch(() => null), getUsdKrwRate().catch(() => null)]);
  return { usd_mxn: Number(m && (m.rate ?? m)) || 0, usd_krw: Number(k && (k.rate ?? k)) || 0, as_of: (m && m.asOf) || null };
}
function readItem(b) {
  const kind = KINDS.includes(b.kind) ? b.kind : stop(400, 'bad_kind');
  const currency = CURS.includes(b.currency) ? b.currency : stop(400, 'bad_currency');
  const freq = b.freq in FREQ_STEP ? b.freq : stop(400, 'bad_freq');
  const amount = Number(b.amount);
  if (!(amount >= 0) || amount > 1e11) stop(400, 'bad_amount');
  if (!isYm(b.start_month)) stop(400, 'bad_month', { note: '시작월(YYYY-MM)을 넣으세요' });
  const end = b.end_month ? (isYm(b.end_month) ? b.end_month : stop(400, 'bad_month')) : null;
  if (end && end < b.start_month) stop(400, 'bad_month', { note: '종료월이 시작월보다 빠릅니다' });
  const child = clean(b.child_name, 80);
  const label = clean(b.label, 120) || (KIND_LABEL[kind] + (child ? ' · ' + child : ''));
  return { kind, label, child_name: child, currency, amount: r2(amount), freq, start_month: b.start_month, end_month: end, note: clean(b.note, 300) };
}

export default async function execCompRoutes(app) {
  const vg = { preHandler: [authGuard, viewGuard] };
  const eg = { preHandler: [authGuard, editGuard] };
  const uid = (req) => Number(req.ctx.perm.userId);

  app.get('/api/hr/exec-comp/access', { preHandler: [authGuard] }, async (req) => execCompAccess(req.ctx.perm));

  // 한 해 표 + 항목 + 설정(열람자 이름)
  app.get('/api/hr/exec-comp', vg, async (req, reply) => run(reply, async () => {
    // 12개월 창 — from=YYYY-MM(없으면 입사월부터 12개월 단위로 오늘이 든 창, 예: 2026-04 ~ 2027-03)
    const today = new Date(Date.now() - 6 * 3600e3).toISOString().slice(0, 10);
    const [set, items, fx] = [await loadSet(), await loadItems(), await fxNow()];
    const from = isYm(req.query.from) ? req.query.from : defaultFrom(set, items, today);
    if (!(from >= '2020-01' && from <= '2100-12')) stop(400, 'bad_month');
    const pays = await loadPays(from, addMonths(from, 11));
    const table = windowTable(from, items, pays, set, fx);
    const out = { from, access: req.ecAccess, settings: set, items, payments: pays, fx, rates: { MXN: 1, USD: toMxnRate('USD', fx), KRW: toMxnRate('KRW', fx) },
      table, freq_label: FREQ_LABEL, kind_label: KIND_LABEL };
    out.log = (await query(`SELECT l.id, to_char(l.at AT TIME ZONE 'America/Monterrey','YYYY-MM-DD HH24:MI') AS at, l.action, l.target, l.before, l.after, u.name AS by_name
                               FROM hr_exec_comp_log l LEFT JOIN users u ON u.id=l.user_id ORDER BY l.id DESC LIMIT 100`).catch(() => ({ rows: [] }))).rows
      .map((r) => ({ id: Number(r.id), at: r.at, action: r.action, target: r.target, before: r.before, after: r.after, by_name: r.by_name || null }));
    if (req.ecAccess.can_edit) {
      out.users = (await query(`SELECT id, name, role FROM users WHERE deleted_at IS NULL ORDER BY name`)).rows.map((u) => ({ id: Number(u.id), name: u.name, role: u.role }));
    } else {
      out.settings = { ...set, viewer_ids: undefined };
    }
    await ecLog({ userId: uid(req), action: 'hr_exec_comp_view', target: `from:${from}` });
    return out;
  }));

  // 설정 — 받는 사람·입사일·아기날도·열람자(디렉터만)
  app.put('/api/hr/exec-comp/settings', eg, async (req, reply) => run(reply, async () => {
    const b = req.body || {};
    const cur = await loadSet();
    const days = b.agui_days == null ? cur.agui_days : Number(b.agui_days);
    if (!(days >= 15 && days <= 365)) stop(400, 'bad_days', { note: '아기날도 일수는 15일 이상(LFT 87)' });
    const md = b.agui_md == null ? cur.agui_md : String(b.agui_md);
    if (!/^(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(md)) stop(400, 'bad_md');
    const start = b.start_date === '' || b.start_date === null ? null : b.start_date == null ? cur.start_date : (isYmd(b.start_date) ? b.start_date : stop(400, 'bad_date'));
    let viewers = cur.viewer_ids;
    if (Array.isArray(b.viewer_ids)) {
      viewers = [...new Set(b.viewer_ids.map(Number).filter((x) => x > 0))];
      if (viewers.length) {
        const ok = (await query(`SELECT id FROM users WHERE id = ANY($1::bigint[]) AND deleted_at IS NULL`, [viewers])).rows.map((r) => Number(r.id));
        viewers = viewers.filter((v) => ok.includes(v));
      }
    }
    const newSet = { recipient_name: 'recipient_name' in b ? clean(b.recipient_name, 120) : cur.recipient_name, start_date: start, agui_days: days, agui_md: md, viewer_ids: viewers };
    await query(`INSERT INTO hr_exec_comp_settings (id, recipient_name, start_date, agui_days, agui_md, viewer_ids, updated_by, updated_at)
                 VALUES (1,$1,$2,$3,$4,$5,$6,now())
                 ON CONFLICT (id) DO UPDATE SET recipient_name=$1, start_date=$2, agui_days=$3, agui_md=$4, viewer_ids=$5, updated_by=$6, updated_at=now()`,
      ['recipient_name' in b ? clean(b.recipient_name, 120) : cur.recipient_name, start, days, md, viewers, uid(req)]);
    await writeLog(uid(req), 'settings', 'settings', { recipient_name: cur.recipient_name, start_date: cur.start_date, agui_days: cur.agui_days, agui_md: cur.agui_md, viewer_ids: cur.viewer_ids }, newSet);
    await ecLog({ userId: uid(req), action: 'hr_exec_comp_settings', detail: { viewer_ids: viewers, agui_days: days, agui_md: md, start_date: start } });
    return { ok: true, viewer_ids: viewers };
  }));

  // 항목 추가·수정·삭제(디렉터만)
  app.post('/api/hr/exec-comp/items', eg, async (req, reply) => run(reply, async () => {
    const it = readItem(req.body || {});
    const id = Number((await query(`INSERT INTO hr_exec_comp_items (kind, label, child_name, currency, amount, freq, start_month, end_month, note, created_by)
                                    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
      [it.kind, it.label, it.child_name, it.currency, it.amount, it.freq, it.start_month, it.end_month, it.note, uid(req)])).rows[0].id);
    await writeLog(uid(req), 'item_add', `item:${id}`, null, it);
    await ecLog({ userId: uid(req), action: 'hr_exec_comp_item_add', target: `item:${id}`, detail: { kind: it.kind, label: it.label } });
    return { ok: true, id };
  }));
  app.put('/api/hr/exec-comp/items/:id', eg, async (req, reply) => run(reply, async () => {
    const id = Number(req.params.id);
    const it = readItem(req.body || {});
    const before = (await query(`SELECT * FROM hr_exec_comp_items WHERE id=$1 AND deleted_at IS NULL`, [id])).rows[0];
    const r = await query(`UPDATE hr_exec_comp_items SET kind=$2, label=$3, child_name=$4, currency=$5, amount=$6, freq=$7, start_month=$8, end_month=$9, note=$10, updated_at=now()
                            WHERE id=$1 AND deleted_at IS NULL`, [id, it.kind, it.label, it.child_name, it.currency, it.amount, it.freq, it.start_month, it.end_month, it.note]);
    if (!r.rowCount) stop(404, 'not_found');
    await writeLog(uid(req), 'item_edit', `item:${id}`, before ? normItem(before) : null, it);
    await ecLog({ userId: uid(req), action: 'hr_exec_comp_item_edit', target: `item:${id}` });
    return { ok: true };
  }));
  app.delete('/api/hr/exec-comp/items/:id', eg, async (req, reply) => run(reply, async () => {
    const id = Number(req.params.id);
    const before = (await query(`SELECT * FROM hr_exec_comp_items WHERE id=$1 AND deleted_at IS NULL`, [id])).rows[0];
    const r = await query(`UPDATE hr_exec_comp_items SET deleted_at=now() WHERE id=$1 AND deleted_at IS NULL`, [id]);
    if (!r.rowCount) stop(404, 'not_found');
    await writeLog(uid(req), 'item_del', `item:${id}`, before ? normItem(before) : null, null);
    await ecLog({ userId: uid(req), action: 'hr_exec_comp_item_del', target: `item:${id}` });
    return { ok: true };
  }));

  // 지급 기록(디렉터만) — 항목 × 월에 여러 건(나눠 지급) · 기록 당시 환율로 MXN 저장
  app.post('/api/hr/exec-comp/payments', eg, async (req, reply) => run(reply, async () => {
    const b = req.body || {};
    if (!isYm(b.period)) stop(400, 'bad_month');
    if (!isYmd(b.paid_date)) stop(400, 'bad_date');
    const amount = Number(b.amount);
    if (!(amount >= 0) || amount > 1e11) stop(400, 'bad_amount');
    const method = b.method === 'cash' ? 'cash' : b.method === 'transfer' || b.method == null ? 'transfer' : stop(400, 'bad_method');
    const agui = b.kind === 'aguinaldo';
    let currency = 'MXN', itemId = null;
    if (agui) {
      const items = await loadItems();
      const sal = items.filter((i) => i.kind === 'salary');
      currency = CURS.includes(b.currency) ? b.currency : (sal.length ? sal[sal.length - 1].currency : 'MXN');
    } else {
      itemId = Number(b.item_id);
      const it = (await query(`SELECT currency FROM hr_exec_comp_items WHERE id=$1 AND deleted_at IS NULL`, [itemId])).rows[0];
      if (!it) stop(404, 'not_found');
      currency = it.currency;
    }
    let fx = Number(b.fx_mxn);
    if (!(fx > 0)) fx = currency === 'MXN' ? 1 : toMxnRate(currency, await fxNow());
    if (!(fx > 0)) stop(409, 'no_fx', { note: '환율을 가져오지 못했습니다 — 환율을 직접 넣으세요' });
    const res = await withTx(async (c) => {
      const q = c.query.bind(c);
      // 0400 같은 달 여러 건 — 덮어쓰지 않고 한 건 더
      return Number((await q(`INSERT INTO hr_exec_comp_payments (item_id, kind, period, amount, currency, fx_mxn, amount_mxn, paid_date, note, created_by, method)
                              VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
        [itemId, agui ? 'aguinaldo' : 'item', b.period, r2(amount), currency, fx, r2(amount * fx), b.paid_date, clean(b.note, 300), uid(req), method])).rows[0].id);
    });
    await writeLog(uid(req), 'pay_add', `pay:${res}`, null, { label: agui ? '아기날도' : ((await query(`SELECT label FROM hr_exec_comp_items WHERE id=$1`, [itemId])).rows[0] || {}).label,
      period: b.period, amount: r2(amount), currency, method, paid_date: b.paid_date, note: clean(b.note, 300) });
    await ecLog({ userId: uid(req), action: 'hr_exec_comp_pay', target: `pay:${res}`, detail: { period: b.period, kind: agui ? 'aguinaldo' : 'item', item_id: itemId } });
    return { ok: true, id: res };
  }));
  app.delete('/api/hr/exec-comp/payments/:id', eg, async (req, reply) => run(reply, async () => {
    const before = (await query(`SELECT p.period, p.amount, p.currency, (to_jsonb(p)->>'method') AS method, to_char(p.paid_date,'YYYY-MM-DD') AS paid_date, p.note,
                                         COALESCE(i.label, CASE WHEN p.kind='aguinaldo' THEN '아기날도' END) AS label
                                    FROM hr_exec_comp_payments p LEFT JOIN hr_exec_comp_items i ON i.id=p.item_id WHERE p.id=$1`, [Number(req.params.id)])).rows[0];
    const r = await query(`DELETE FROM hr_exec_comp_payments WHERE id=$1`, [Number(req.params.id)]);
    if (!r.rowCount) stop(404, 'not_found');
    await writeLog(uid(req), 'pay_del', `pay:${req.params.id}`, before ? { ...before, amount: Number(before.amount) } : null, null);
    await ecLog({ userId: uid(req), action: 'hr_exec_comp_pay_del', target: `pay:${req.params.id}` });
    return { ok: true };
  }));
}
