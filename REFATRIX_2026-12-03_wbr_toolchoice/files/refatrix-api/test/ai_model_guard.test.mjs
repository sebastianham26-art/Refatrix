import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isOldModel, replacementFor, installAiModelGuard, relaxToolChoice, forcedToolRejected } from '../src/aiModelGuard.js';

test('옛 모델 판별 · 대체 모델', () => {
  for (const m of ['claude-sonnet-4-5-20250929', 'claude-sonnet-4-5', 'claude-haiku-4-5-20251001', 'claude-3-5-sonnet-20241022', 'claude-opus-4-1']) assert.ok(isOldModel(m), m);
  for (const m of ['claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-opus-5-5', '']) assert.ok(!isOldModel(m), m);
  assert.equal(replacementFor('claude-haiku-4-5-20251001'), 'claude-haiku-5-5');
  assert.equal(replacementFor('claude-sonnet-4-5-20250929'), 'claude-sonnet-5-5');
});

test('fetch 가로채기: 옛 모델 교체 · 404 모델 없음이면 한 번 더', async () => {
  const seen = [];
  globalThis.__refatrixAiGuard = undefined;
  globalThis.fetch = async (url, init) => {
    const b = init && init.body ? JSON.parse(init.body) : null; seen.push([url, b && b.model]);
    if (b && b.model === 'claude-sonnet-9-9') return new Response(JSON.stringify({ type: 'error', error: { type: 'not_found_error', message: 'model: claude-sonnet-9-9' } }), { status: 404 });
    return new Response(JSON.stringify({ ok: true, model: b && b.model }), { status: 200 });
  };
  installAiModelGuard({ warn() {} });
  const H = { method: 'POST', headers: {} };
  let r = await fetch('https://api.anthropic.com/v1/messages', { ...H, body: JSON.stringify({ model: 'claude-sonnet-4-5-20250929', messages: [] }) });
  assert.equal((await r.json()).model, 'claude-sonnet-5-5');
  r = await fetch('https://api.anthropic.com/v1/messages', { ...H, body: JSON.stringify({ model: 'claude-sonnet-9-9', messages: [] }) });
  assert.equal(r.status, 200); assert.equal((await r.json()).model, 'claude-sonnet-5-5');
  await fetch('https://api.openai.com/v1/audio', { ...H, body: JSON.stringify({ model: 'claude-sonnet-4-5' }) });
  assert.equal(seen.at(-1)[1], 'claude-sonnet-4-5');   // 다른 주소는 손대지 않음
});

test('max_tokens 에서 잘린 답은 상한을 늘려 다시', async () => {
  const seen = [];
  globalThis.__refatrixAiGuard = undefined;
  globalThis.fetch = async (url, init) => {
    const b = JSON.parse(init.body); seen.push(b.max_tokens);
    if (b.max_tokens < 4000) return new Response(JSON.stringify({ stop_reason: 'max_tokens', content: [{ type: 'text', text: '{"resumen":"cut' }] }), { status: 200 });
    return new Response(JSON.stringify({ stop_reason: 'end_turn', content: [{ type: 'text', text: '{"resumen":"ok"}' }] }), { status: 200 });
  };
  installAiModelGuard({ warn() {} });
  const r = await fetch('https://api.anthropic.com/v1/messages', { method: 'POST', body: JSON.stringify({ model: 'claude-sonnet-5-5', max_tokens: 1800, messages: [] }) });
  assert.equal((await r.json()).stop_reason, 'end_turn');
  assert.deepEqual(seen, [1800, 5400]);
});

test('④ 도구 강제(tool_choice tool/any) 거부 → auto + 지시로 다시, 다음부터는 처음부터 auto', async () => {
  const seen = [];
  globalThis.__refatrixAiGuard = undefined;
  globalThis.fetch = async (url, init) => {
    const b = JSON.parse(init.body); seen.push(b);
    if (b.tool_choice && (b.tool_choice.type === 'tool' || b.tool_choice.type === 'any')) {
      return new Response(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'tool_choice: type "tool" and "any" are not supported for this model' } }), { status: 400 });
    }
    return new Response(JSON.stringify({ stop_reason: 'tool_use', model: b.model, content: [{ type: 'tool_use', name: 'submit_x', input: { a: 1 } }] }), { status: 200 });
  };
  installAiModelGuard({ warn() {} });
  const req = { model: 'claude-sonnet-4-5-20250929', max_tokens: 8000, tools: [{ name: 'submit_x', input_schema: { type: 'object' } }],
    tool_choice: { type: 'tool', name: 'submit_x' }, messages: [{ role: 'user', content: 'hi' }] };
  let r = await fetch('https://api.anthropic.com/v1/messages', { method: 'POST', body: JSON.stringify(req) });
  assert.equal(r.status, 200);
  assert.equal(seen.length, 2);
  assert.equal(seen[1].model, 'claude-sonnet-5-5');
  assert.deepEqual(seen[1].tool_choice, { type: 'auto' });
  assert.ok(seen[1].system.includes('submit_x'));
  // 두 번째 호출: 거부를 기억 → 처음부터 auto (헛호출 없음)
  seen.length = 0;
  r = await fetch('https://api.anthropic.com/v1/messages', { method: 'POST', body: JSON.stringify({ ...req, system: '기존 지시' }) });
  assert.equal(r.status, 200); assert.equal(seen.length, 1);
  assert.ok(seen[0].system.startsWith('기존 지시') && seen[0].system.includes('submit_x'));
});

test('relaxToolChoice · forcedToolRejected 단위', () => {
  assert.deepEqual(relaxToolChoice({ tool_choice: { type: 'auto' } }), { tool_choice: { type: 'auto' } });
  const a = relaxToolChoice({ tool_choice: { type: 'any' }, system: [{ type: 'text', text: 'x' }] });
  assert.equal(a.tool_choice.type, 'auto'); assert.equal(a.system.length, 2);
  assert.ok(forcedToolRejected(400, 'tool_choice: type "tool" and "any" are not supported for this model'));
  assert.ok(!forcedToolRejected(400, 'max_tokens too large'));
  assert.ok(!forcedToolRejected(404, 'tool_choice not supported'));
});
