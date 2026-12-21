/* 20261221teamdef · 신규 고객 폼 기본 팀 = 내 소속팀 (Gabriel forbidden_team 오류 재발 방지) */
import fs from 'fs';
import { JSDOM } from 'jsdom';
import test from 'node:test';
import assert from 'node:assert';
const SRC = fs.readFileSync(new URL('../refatrix-custform.js', import.meta.url), 'utf8');

async function boot(teamItems) {
  const dom = new JSDOM('<!doctype html><body><div id="host"></div></body>', { runScripts: 'dangerously', url: 'https://erp.test/' });
  const w = dom.window;
  const j = (o) => ({ ok: true, status: 200, json: async () => o });
  w.fetch = async (url) => {
    const u = String(url);
    if (u.includes('/api/teams')) return j({ items: teamItems });
    if (u.includes('/api/customers/next-code')) return j({ code: 'C-0999' });
    return j({ items: [] });
  };
  w.confirm = () => false; w.alert = () => {};
  const s = w.document.createElement('script'); s.textContent = SRC; w.document.body.appendChild(s);
  w.RefCustForm.init({ api: '', token: 't', isDirector: false, onSaved: null });
  await w.RefCustForm.mount('host');
  await w.RefCustForm.newCustomer();
  return { w, $: (id) => w.document.getElementById(id) };
}

test('다른 팀 영업사원: 기본 팀이 목록 첫 팀이 아니라 내 소속팀', async () => {
  const { $ } = await boot([
    { id: 1, name: 'MTY', can_edit: false, mine: false },
    { id: 2, name: 'MID', can_edit: true, mine: true }]);
  assert.strictEqual($('rcf-team').value, '2');
  assert.strictEqual($('rcf-team').options[0].disabled, true);
  assert.ok($('rcf-team').options[0].textContent.includes('권한 없음'));
});

test('소속팀 없음 + 부여받은 편집팀 있음 → 그 팀', async () => {
  const { $ } = await boot([
    { id: 1, name: 'MTY', can_edit: false, mine: false },
    { id: 3, name: 'CDMX', can_edit: true, mine: false }]);
  assert.strictEqual($('rcf-team').value, '3');
});

test('편집 가능한 팀이 하나도 없으면 팀 배정 요청 안내', async () => {
  const { w } = await boot([{ id: 1, name: 'MTY', can_edit: false, mine: false }]);
  assert.ok(w.document.getElementById('rcf-msg').textContent.includes('팀 배정'));
});

test('구버전 서버(can_edit 없음)는 종전처럼 첫 팀', async () => {
  const { $ } = await boot([{ id: 1, name: 'MTY' }, { id: 2, name: 'MID' }]);
  assert.strictEqual($('rcf-team').value, '1');
  assert.strictEqual($('rcf-team').options[0].disabled, false);
});

test('수정 모드에서는 권한 없는 팀도 선택 표시 가능(잠금 해제)', async () => {
  const { w, $ } = await boot([
    { id: 1, name: 'MTY', can_edit: false, mine: false },
    { id: 2, name: 'MID', can_edit: true, mine: true }]);
  try { await w.RefCustForm.editCustomer({ id: 55, code: 'C-1', name: 'X', team_id: 1 }); } catch (e) { /* 부가 fetch 무시 */ }
  assert.strictEqual($('rcf-team').options[0].disabled, false);
  assert.strictEqual($('rcf-team').value, '1');
});
