// ===== 월 마감 패키지 API (디렉터 전용) — 2026-12-15 =====
//   GET  /api/month-close/:ym            미리보기(계좌 범위·건수·점검 목록·CONTPAQi 계정 제안값)
//   GET  /api/month-close/:ym/package    zip 내려받기(엑셀 + CFDI XML + 첨부) — 현금·불공제 계좌 제외
//   PUT  /api/month-close/mapping        CONTPAQi 계정 번호 저장 { accounts:[{id,cuenta}], categories:[{code,cuenta}] }
//   GET  /api/month-close/runs           최근 생성 기록
import { Readable } from 'node:stream';
import { query } from '../db.js';
import { authGuard, requireDirector } from '../middleware/authGuard.js';
import { logEvent } from '../audit.js';
import { getUsdMxnRateOn } from '../fx.js';
import { zipStream } from '../surveyAi.js';
import { buildXlsx } from '../xlsxLite.js';
import { collectMonth, buildSheets, packageEntries, previewOf, YM_RE } from '../monthClose.js';

let ready = null;
async function closeReady() {
  if (ready === true) return true;
  try {
    const r = await query(`SELECT 1 FROM information_schema.columns WHERE table_name='accounts' AND column_name='contpaqi_cuenta'`);
    const t = await query(`SELECT to_regclass('public.month_close_runs') AS t`);
    ready = r.rows.length > 0 && !!t.rows[0].t;
  } catch (e) { ready = false; }
  return ready;
}
const rateOn = async (d) => { try { return await getUsdMxnRateOn(d); } catch (e) { return null; } };
const mxNow = () => new Date().toLocaleString('sv-SE', { timeZone: 'America/Monterrey' }).slice(0, 16);

export default async function monthCloseRoutes(app) {
  const guard = { preHandler: [authGuard, requireDirector] };

  app.get('/api/month-close/runs', guard, async (req, reply) => {
    if (!(await closeReady())) return reply.code(503).send({ error: 'migration_required', migration: '0390_month_close' });
    const r = await query(
      `SELECT r.id, r.ym, to_char(r.generated_at AT TIME ZONE 'America/Monterrey','YYYY-MM-DD HH24:MI') AS at, u.name AS by, r.summary
         FROM month_close_runs r LEFT JOIN users u ON u.id=r.generated_by ORDER BY r.generated_at DESC LIMIT 24`);
    return { items: r.rows };
  });

  app.put('/api/month-close/mapping', guard, async (req, reply) => {
    if (!(await closeReady())) return reply.code(503).send({ error: 'migration_required', migration: '0390_month_close' });
    const b = req.body || {};
    const clean = (s) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim().slice(0, 120) || null;
    let na = 0, nc = 0;
    for (const a of Array.isArray(b.accounts) ? b.accounts.slice(0, 200) : []) {
      if (!/^\d+$/.test(String(a && a.id))) continue;
      const r = await query(`UPDATE accounts SET contpaqi_cuenta=$2 WHERE id=$1 AND deleted_at IS NULL AND contpaqi_cuenta IS DISTINCT FROM $2`, [Number(a.id), clean(a.cuenta)]);
      na += r.rowCount || 0;
    }
    for (const c of Array.isArray(b.categories) ? b.categories.slice(0, 300) : []) {
      if (!/^[0-9A-Za-z_-]{1,12}$/.test(String(c && c.code))) continue;
      const r = await query(`UPDATE categories SET contpaqi_cuenta=$2 WHERE code=$1 AND contpaqi_cuenta IS DISTINCT FROM $2`, [String(c.code), clean(c.cuenta)]);
      nc += r.rowCount || 0;
    }
    await logEvent({ userId: req.ctx.perm.userId, action: 'update', target: 'month_close:mapping', detail: { accounts: na, categories: nc } });
    return { ok: true, accounts: na, categories: nc };
  });

  app.get('/api/month-close/:ym', guard, async (req, reply) => {
    const ym = String(req.params.ym || '');
    if (!YM_RE.test(ym)) return reply.code(400).send({ error: 'bad_month' });
    if (!(await closeReady())) return reply.code(503).send({ error: 'migration_required', migration: '0390_month_close' });
    const d = await collectMonth(query, ym, { rateOn });
    const last = (await query(
      `SELECT to_char(r.generated_at AT TIME ZONE 'America/Monterrey','YYYY-MM-DD HH24:MI') AS at, u.name AS by
         FROM month_close_runs r LEFT JOIN users u ON u.id=r.generated_by WHERE r.ym=$1 ORDER BY r.generated_at DESC LIMIT 1`, [ym])).rows[0] || null;
    return { ...previewOf(d), last_run: last };
  });

  app.get('/api/month-close/:ym/package', guard, async (req, reply) => {
    const ym = String(req.params.ym || '');
    if (!YM_RE.test(ym)) return reply.code(400).send({ error: 'bad_month' });
    if (!(await closeReady())) return reply.code(503).send({ error: 'migration_required', migration: '0390_month_close' });
    const d = await collectMonth(query, ym, { rateOn });
    const by = (await query(`SELECT name FROM users WHERE id=$1`, [req.ctx.perm.userId])).rows[0]?.name || '';
    const meta = { generated_at: mxNow(), by };
    const xlsx = await buildXlsx(buildSheets(d, meta));
    const p = previewOf(d);
    const summary = { ...p.counts, checks: Object.fromEntries(p.checks.map((c) => [c.code, c.count])) };
    await query(`INSERT INTO month_close_runs (ym, generated_by, summary) VALUES ($1,$2,$3)`, [ym, req.ctx.perm.userId, JSON.stringify(summary)]);
    await logEvent({ userId: req.ctx.perm.userId, action: 'export', target: `month_close:${ym}`, detail: summary });
    reply.header('Content-Type', 'application/zip');
    reply.header('Content-Disposition', `attachment; filename="Refatrix_Cierre_${ym}.zip"`);
    reply.header('Cache-Control', 'no-store');
    return reply.send(Readable.from(zipStream(packageEntries(query, d, xlsx, meta))));
  });
}
