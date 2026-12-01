import Fastify from 'fastify';
import assert from 'node:assert/strict';
import routes, { setI18nAiCaller, checkTranslation, markers, cleanKey, isCollectable } from './src/routes/uiI18nRoutes.js';
import { pool } from './src/db.js';

const app = Fastify();
app.register(routes);
await app.ready();
const D = { 'x-role': 'director', 'x-uid': '1' };
const S = { 'x-role': 'sales', 'x-uid': '2' };
const j = (r) => JSON.parse(r.body);
let n = 0; const ok = (c, m) => { assert.ok(c, m); n++; };

// pure
ok(cleanKey('  총   {0}건 ') === '총 {0}건', 'cleanKey');
ok(isCollectable('저장') && !isCollectable('Guardar') && !isCollectable(''), 'collectable');
ok(checkTranslation('총 {0}건', 'Total {0}').ok, 'marker ok');
ok(checkTranslation('총 {0}건', 'Total').error === 'marker_mismatch', 'marker missing');
ok(checkTranslation('고객을 [1]선택[/1]하면', 'Al [1]elegir[/1] cliente').ok, 'inline marker');
ok(checkTranslation('저장', 'Guardar 저장').error === 'hangul_left', 'hangul');
ok(checkTranslation('저장', '').ok && checkTranslation('저장', '').es === '', 'empty ok');
ok(markers('{1} a {0} [1]x[/1]').join(',') === '[/1],[1],{0},{1}', 'markers sorted');

// dict empty
let r = await app.inject({ method: 'GET', url: '/api/i18n/dict' });
ok(r.statusCode === 200 && Object.keys(j(r).dict).length === 0, 'dict empty public');
const v0 = j(r).v;

// collect needs auth
r = await app.inject({ method: 'POST', url: '/api/i18n/collect', payload: { screen: 'quote', items: ['저장'] } });
ok(r.statusCode === 401, 'collect auth');
r = await app.inject({ method: 'POST', url: '/api/i18n/collect', headers: S, payload: { screen: 'refatrix-quote', items: ['저장', '저장', 'Guardar', '총 {0}건', { ko: '고객을 [1]선택[/1]하면' }, 'x'.repeat(10)] } });
ok(r.statusCode === 200 && j(r).n === 3, 'collect 3 ' + r.body);
r = await app.inject({ method: 'POST', url: '/api/i18n/collect', headers: S, payload: { screen: 'refatrix-quotelist', items: ['저장'] } });
r = await app.inject({ method: 'POST', url: '/api/i18n/collect', headers: S, payload: { screen: 'refatrix-quotelist', items: ['저장'] } });
const row = (await pool.query(`select * from ui_i18n where ko='저장'`)).rows[0];
ok(Number(row.hits) === 3 && row.screens.join() === 'refatrix-quote,refatrix-quotelist', 'hits/screens ' + JSON.stringify(row));

// list: sales forbidden, director ok
r = await app.inject({ method: 'GET', url: '/api/i18n/strings', headers: S });
ok(r.statusCode === 403, 'list director only');
r = await app.inject({ method: 'GET', url: '/api/i18n/strings', headers: D });
let L = j(r);
ok(L.total === 3 && L.counts.new === 3 && L.rows[0].ko === '저장', 'list sorted by hits');
ok(L.screens.find((s) => s.screen === 'refatrix-quote').todo === 3, 'screen counts');
r = await app.inject({ method: 'GET', url: '/api/i18n/strings?screen=refatrix-quotelist&q=저', headers: D });
ok(j(r).total === 1, 'filter screen+q');
r = await app.inject({ method: 'GET', url: '/api/i18n/strings?min_hits=2', headers: D });
ok(j(r).total === 1, 'min hits');

// save
const id = row.id;
r = await app.inject({ method: 'PUT', url: '/api/i18n/strings/' + id, headers: D, payload: { es: 'Guardar 저장' } });
ok(r.statusCode === 400 && j(r).error === 'hangul_left', 'reject hangul');
r = await app.inject({ method: 'PUT', url: '/api/i18n/strings/' + id, headers: D, payload: { es: ' Guardar ' } });
ok(r.statusCode === 200 && j(r).row.status === 'done' && j(r).row.es === 'Guardar', 'save done');
const idN = (await pool.query(`select id from ui_i18n where ko='총 {0}건'`)).rows[0].id;
r = await app.inject({ method: 'PUT', url: '/api/i18n/strings/' + idN, headers: D, payload: { es: 'Total' } });
ok(r.statusCode === 400 && j(r).error === 'marker_mismatch', 'marker mismatch rejected');
r = await app.inject({ method: 'PUT', url: '/api/i18n/strings/' + idN, headers: D, payload: { es: 'Total {0}' } });
ok(j(r).row.status === 'done', 'save marker');
r = await app.inject({ method: 'PUT', url: '/api/i18n/strings/999999', headers: D, payload: { es: 'x' } });
ok(r.statusCode === 404, '404');

// dict now has 2, version changed, ?v same
r = await app.inject({ method: 'GET', url: '/api/i18n/dict' });
const d1 = j(r);
ok(d1.dict['저장'] === 'Guardar' && d1.dict['총 {0}건'] === 'Total {0}' && d1.v !== v0, 'dict filled');
r = await app.inject({ method: 'GET', url: '/api/i18n/dict?v=' + encodeURIComponent(d1.v) });
ok(j(r).same === true, 'same version');

// ignore + clear
const idI = (await pool.query(`select id from ui_i18n where ko like '고객을%'`)).rows[0].id;
r = await app.inject({ method: 'PUT', url: '/api/i18n/strings/' + idI, headers: D, payload: { status: 'ignore' } });
ok(j(r).row.status === 'ignore', 'ignore');
r = await app.inject({ method: 'PUT', url: '/api/i18n/strings/' + idN, headers: D, payload: { es: '' } });
ok(j(r).row.status === 'new' && j(r).row.es === null, 'clear -> new');
r = await app.inject({ method: 'PUT', url: '/api/i18n/strings/' + idN, headers: D, payload: { status: 'done' } });
ok(r.statusCode === 400 && j(r).error === 'empty_translation', 'done without es');

// manual add
r = await app.inject({ method: 'POST', url: '/api/i18n/strings', headers: D, payload: { ko: '매출 전환', es: 'Convertir a venta' } });
ok(j(r).row.status === 'done', 'manual add');
r = await app.inject({ method: 'POST', url: '/api/i18n/strings', headers: D, payload: { ko: 'Hello' } });
ok(r.statusCode === 400, 'manual bad ko');

// AI suggest
setI18nAiCaller(async (prompt) => {
  ok(prompt.includes('매출 전환 → Convertir a venta'), 'glossary in prompt');
  return { ok: true, text: 'Aquí:\n[{"id":' + idN + ',"es":"Total {0} pzs"},{"id":' + idI + ',"es":"Al elegir"}]' };
});
r = await app.inject({ method: 'POST', url: '/api/i18n/ai-suggest', headers: D, payload: { ids: [idN, idI] } });
const A = j(r);
ok(A.items.length === 1 && A.items[0].es === 'Total {0} pzs', 'ai filters bad markers ' + r.body);
ok((await pool.query(`select ai_es,status from ui_i18n where id=$1`, [idN])).rows[0].ai_es === 'Total {0} pzs', 'ai_es stored, not done');

// collect cap & long
r = await app.inject({ method: 'POST', url: '/api/i18n/collect', headers: S, payload: { screen: 'x y<script>', items: Array.from({ length: 300 }, (_, i) => '문구' + i) } });
ok(j(r).n === 200, 'cap 200');
ok((await pool.query(`select count(*)::int n from ui_i18n where 'xyscript' = ANY(screens)`)).rows[0].n === 200, 'screen sanitized');

console.log('i18n e2e OK', n, 'checks');
await app.close(); await pool.end();
