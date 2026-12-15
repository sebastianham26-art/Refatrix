/* =====================================================================
   Refatrix ERP · refatrix-cfdi-ui.js — CFDI(SAT) 발행 공용 화면 조각 (build cfdi1209b · 0371·0372)
   쓰는 곳: refatrix-cfdi.html(CFDI 발행 화면) · refatrix-sales.html(매출 세부 패널)
     RfxCfdi.init({ api, token })                → 세션
     RfxCfdi.mountInvoicePanel(el, invoiceId)    → 매출 세부의 「CFDI(SAT 인보이스)」 카드
     RfxCfdi.openIngreso(invoiceId, {replace})   → 발행 전 점검 · 발행
     RfxCfdi.openEgreso(ncId) · openRep(paymentId) · openCancel(docId) · download(docId, kind)
   규칙: addEventListener 만 사용(인라인 onclick 없음)
   ===================================================================== */
(function () {
  'use strict';
  var S = { api: '', token: '', meta: null, metaP: null };
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var fmt = function (n) { return n == null || n === '' ? '—' : Number(n).toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); };
  var STATUS = {
    pending: ['발행 확인 중', 'w'], stamped: ['Vigente', 'ok'], error: ['오류', 'bad'],
    cancel_requested: ['취소 요청 중', 'w'], cancelled: ['취소됨', 'na'], cancel_rejected: ['취소 거절됨', 'bad'],
  };
  var KIND = { I: '판매', E: 'Nota de crédito', P: 'REP' };

  function css() {
    if (document.getElementById('rcf-css')) return;
    var st = document.createElement('style'); st.id = 'rcf-css';
    st.textContent = [
      '.rcf-card{border:1px solid #DFDFDF;border-radius:4px;padding:14px 16px;margin-top:10px;background:#fff}',
      '.rcf-card h4{margin:0 0 8px;font-size:14px;display:flex;gap:8px;align-items:center;flex-wrap:wrap}',
      '.rcf-kv{display:grid;grid-template-columns:130px 1fr;gap:4px 10px;font-size:13px}.rcf-kv>span{color:#484848}',
      '.rcf-b{display:inline-block;font-size:11px;font-weight:700;padding:2px 9px;border-radius:64px;color:#fff;white-space:nowrap}',
      '.rcf-b.ok{background:#0A8A00}.rcf-b.w{background:#C77700}.rcf-b.bad{background:#CC0008}.rcf-b.na{background:#929292}.rcf-b.y{background:#FFDB00;color:#111}.rcf-b.blue{background:#0058A3}',
      '.rcf-row{display:flex;gap:6px;flex-wrap:wrap;margin-top:10px;align-items:center}',
      '.rcf-btn{font:inherit;font-size:13px;font-weight:700;border:1px solid #0058A3;background:#0058A3;color:#fff;padding:6px 14px;min-height:32px;border-radius:64px;cursor:pointer;white-space:normal}',
      '.rcf-btn:hover{background:#004F93}.rcf-btn.gh{background:#fff;color:#111;border-color:#111}.rcf-btn.gh:hover{background:#F5F5F5}',
      '.rcf-btn.dg{background:#fff;color:#CC0008;border-color:#CC0008}.rcf-btn:disabled{opacity:.4;cursor:not-allowed}',
      '.rcf-uuid{font-family:ui-monospace,Consolas,monospace;font-size:12px;background:#F5F5F5;padding:1px 6px;border-radius:4px;overflow-wrap:anywhere}',
      '.rcf-note{font-size:12px;color:#484848;line-height:1.6;margin-top:6px}',
      '.rcf-warn{background:#FFF8CC;border-left:4px solid #FFDB00;padding:8px 12px;font-size:12.5px;line-height:1.6;margin:8px 0}',
      '.rcf-err{background:#FDECEC;border-left:4px solid #CC0008;padding:8px 12px;font-size:12.5px;line-height:1.6;margin:8px 0;overflow-wrap:anywhere}',
      '.rcf-ok{background:#E9F6E8;border-left:4px solid #0A8A00;padding:8px 12px;font-size:12.5px;line-height:1.6;margin:8px 0}',
      '.rcf-modal{position:fixed;inset:0;background:rgba(17,17,17,.5);display:flex;align-items:center;justify-content:center;z-index:9999;padding:12px}',
      '.rcf-box{background:#fff;border-radius:4px;padding:20px 22px;width:760px;max-width:100%;max-height:92vh;overflow:auto;font-size:13.5px;color:#111}',
      '.rcf-box h3{margin:0 0 10px;font-size:17px}',
      '.rcf-chk{list-style:none;padding:0;margin:6px 0}.rcf-chk li{display:flex;gap:8px;padding:6px 0;border-bottom:1px solid #F0F0F0;font-size:13px;line-height:1.5}',
      '.rcf-chk li i{font-style:normal;font-weight:800;width:16px;flex:none}.rcf-chk li.ok i{color:#0A8A00}.rcf-chk li.bad i{color:#CC0008}.rcf-chk li.warn i{color:#C77700}.rcf-chk li.info i{color:#0058A3}',
      '.rcf-f{display:flex;flex-direction:column;gap:3px;font-size:12px;color:#484848;min-width:0}',
      '.rcf-f input,.rcf-f select{font:inherit;font-size:13.5px;color:#111;border:1px solid #929292;border-radius:4px;padding:7px 9px;background:#fff;width:100%}',
      '.rcf-g{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:10px 14px;margin:8px 0}',
      '.rcf-t{width:100%;border-collapse:collapse;font-size:12.5px;margin-top:6px}.rcf-t th,.rcf-t td{padding:6px 8px;border-bottom:1px solid #F0F0F0;text-align:left}',
      '.rcf-t th{background:#F5F5F5;font-size:11.5px;color:#484848}.rcf-t td.n,.rcf-t th.n{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}',
    ].join('\n');
    document.head.appendChild(st);
  }

  function hdr() { return { 'Content-Type': 'application/json', Authorization: 'Bearer ' + S.token }; }
  async function api(method, path, body) {
    var r = await fetch(S.api + path, { method: method, headers: hdr(), body: body === undefined ? undefined : JSON.stringify(body) });
    var j = await r.json().catch(function () { return {}; });
    if (!r.ok && !j.error) j.error = 'http_' + r.status;
    j._status = r.status;
    return j;
  }
  function meta() {
    if (S.meta) return Promise.resolve(S.meta);
    if (!S.metaP) S.metaP = api('GET', '/api/cfdi/meta').then(function (m) { S.meta = m.error ? null : m; return S.meta; });
    return S.metaP;
  }
  function badge(st) { var s = STATUS[st] || [st, 'na']; return '<span class="rcf-b ' + s[1] + '">' + esc(s[0]) + '</span>'; }
  function envBadge(env) { return env === 'live' ? '<span class="rcf-b bad">운영</span>' : '<span class="rcf-b y">테스트</span>'; }

  // ── 모달 ───────────────────────────────────────────────────────
  function modal(html) {
    css();
    var m = document.createElement('div'); m.className = 'rcf-modal';
    m.innerHTML = '<div class="rcf-box">' + html + '</div>';
    document.body.appendChild(m);
    m.addEventListener('click', function (e) { if (e.target === m) close(); });
    function close() { if (m.parentNode) m.parentNode.removeChild(m); }
    return { el: m, box: m.firstChild, close: close, q: function (s) { return m.querySelector(s); } };
  }
  function checksHtml(checks) {
    return '<ul class="rcf-chk">' + (checks || []).map(function (c) {
      var cls = !c.ok && c.level === 'error' ? 'bad' : c.level === 'warn' ? 'warn' : c.level === 'info' ? 'info' : 'ok';
      var icon = cls === 'bad' ? '✕' : cls === 'warn' ? '!' : cls === 'info' ? 'i' : '✓';
      return '<li class="' + cls + '"><i>' + icon + '</i><div>' + esc(c.msg) + '</div></li>';
    }).join('') + '</ul>';
  }
  function resultHtml(r) {
    if (r && r.ok) {
      return '<div class="rcf-ok"><b>SAT 발행 완료</b> · ' + esc((r.serie || '') + '-' + (r.folio || '')) + '<br>UUID <span class="rcf-uuid">' + esc(r.uuid) + '</span>'
        + (r.total_mismatch ? '<br><b style="color:#CC0008">주의: PAC 총액이 ERP 총액과 다릅니다 — 확인 필요</b>' : '')
        + (r.emailed ? '<br>메일: ' + esc(r.emailed.note || '') : '') + '</div>';
    }
    var h = '<div class="rcf-err"><b>' + (r.error === 'unknown_result' ? '발행 결과를 확인하지 못했습니다' : r.error === 'checks_failed' ? '점검에서 막혔습니다' : '발행되지 않았습니다') + '</b><br>' + esc(r.note || (r.errors || []).join(' · ') || r.error || '') + '</div>';
    if (r.hints && r.hints.length) h += '<div class="rcf-warn">' + r.hints.map(esc).join('<br>') + '</div>';
    if (r.checks) h += checksHtml(r.checks);
    return h;
  }
  function optList(map, sel, skip) {
    return Object.keys(map).filter(function (k) { return !skip || skip.indexOf(k) < 0; }).map(function (k) { return '<option value="' + k + '"' + (k === sel ? ' selected' : '') + '>' + k + ' · ' + esc(map[k]) + '</option>'; }).join('');
  }

  // ── 점검 창 안에서 고객 세무정보 바로 입력 (2026-12-08g) ─────────────────
  var FISCAL_KEYS = ['name', 'regime', 'zip', 'use', 'name_suffix'];
  function fiscalBlocked(checks) { return (checks || []).some(function (c) { return FISCAL_KEYS.indexOf(c.key) >= 0 && (!c.ok || c.level === 'warn'); }); }
  function fiscalBox(pv, M) {
    var c = pv.customer; if (!c || !fiscalBlocked(pv.checks)) return '';
    if (!c.rfc) return '';
    return '<div class="rcf-warn" data-x="fiswrap"><b>고객 세무정보가 비었거나 틀렸습니다</b> — ' + esc(c.code + ' ' + c.name) + ' · RFC <span class="rcf-uuid">' + esc(c.rfc) + '</span>'
      + (M.can_issue ? ' <button class="rcf-btn" data-x="fisopen" style="margin-left:6px">여기서 바로 입력</button>' : '') + '<div data-x="fisform"></div></div>';
  }
  function bindFiscal(m, pv, M, reload) {
    var b = m.q('[data-x="fisopen"]'); if (!b) return;
    b.addEventListener('click', function () {
      b.style.display = 'none';
      var c = pv.customer, cat = M.catalogs;
      var opt = function (map, sel, empty) { return (empty ? '<option value="">' + empty + '</option>' : '') + Object.keys(map).filter(function (k) { return k !== 'CP01'; }).map(function (k) { return '<option value="' + k + '"' + (k === sel ? ' selected' : '') + '>' + k + ' · ' + esc(map[k]) + '</option>'; }).join(''); };
      var box = m.q('[data-x="fisform"]');
      box.innerHTML = (c.has_csf ? '<div class="rcf-row"><button class="rcf-btn gh" data-x="csf">📄 Constancia(CSF)에서 AI로 읽기</button><span class="rcf-note" data-x="csfmsg"></span></div>'
          : '<div class="rcf-note">Constancia 파일이 고객에 첨부돼 있지 않습니다 — 고객에게 받은 Constancia 를 보고 입력하세요(첨부는 고객 화면).</div>')
        + '<div class="rcf-g">'
        + '<label class="rcf-f">Razón social (Constancia 그대로 · S.A. DE C.V. 같은 회사 형태 제외)<input data-f="fiscal_name" value="' + esc(c.fiscal_name || '') + '"></label>'
        + '<label class="rcf-f">Régimen fiscal<select data-f="tax_regime">' + opt(cat.tax_regimes, c.tax_regime || '', '선택') + '</select></label>'
        + '<label class="rcf-f">CP fiscal (Constancia 「Código Postal」)<input data-f="fiscal_zip" maxlength="5" inputmode="numeric" value="' + esc(c.fiscal_zip || '') + '"></label>'
        + '<label class="rcf-f">Uso CFDI<select data-f="cfdi_use">' + opt(cat.cfdi_uses, c.cfdi_use || 'G01') + '</select></label>'
        + '<label class="rcf-f">CFDI 받는 메일<input data-f="cfdi_email" type="email" value="' + esc(c.cfdi_email || '') + '"></label>'
        + '</div><div data-x="fisout"></div><div class="rcf-row"><button class="rcf-btn" data-x="fissave">저장하고 다시 점검</button></div>';
      var v = function (k) { return box.querySelector('[data-f="' + k + '"]').value.trim(); };
      var csf = box.querySelector('[data-x="csf"]');
      if (csf) csf.addEventListener('click', async function () {
        csf.disabled = true; box.querySelector('[data-x="csfmsg"]').textContent = 'AI 가 읽는 중… (10~40초)';
        var r = await api('POST', '/api/cfdi/customers/' + c.id + '/read-csf');
        csf.disabled = false;
        if (!r.ok) { box.querySelector('[data-x="csfmsg"]').textContent = r.note || r.error; return; }
        var sg = r.suggestion;
        if (sg.fiscal_name) box.querySelector('[data-f="fiscal_name"]').value = sg.fiscal_name;
        if (sg.tax_regime) box.querySelector('[data-f="tax_regime"]').value = sg.tax_regime;
        if (sg.fiscal_zip) box.querySelector('[data-f="fiscal_zip"]').value = sg.fiscal_zip;
        box.querySelector('[data-x="csfmsg"]').innerHTML = r.rfc_matches ? '채웠습니다 — 확인 후 저장하세요.' + (sg.regimes && sg.regimes.length > 1 ? ' (Régimen 여러 개: ' + esc(sg.regimes.join(', ')) + ')' : '')
          : '<b style="color:#CC0008">Constancia RFC(' + esc(sg.rfc) + ')가 고객 RFC(' + esc(r.customer_rfc) + ')와 다릅니다</b> — 고객 화면에서 RFC 확인';
      });
      box.querySelector('[data-x="fissave"]').addEventListener('click', async function (e) {
        var zip = v('fiscal_zip');
        if (!v('fiscal_name') || !v('tax_regime') || !/^\d{5}$/.test(zip)) { box.querySelector('[data-x="fisout"]').innerHTML = '<div class="rcf-err">Razón social · Régimen · CP(숫자 5자리)를 모두 넣으세요.</div>'; return; }
        e.target.disabled = true;
        var r = await api('PUT', '/api/cfdi/customers/' + c.id + '/fiscal', { fiscal_name: v('fiscal_name'), tax_regime: v('tax_regime'), fiscal_zip: zip, cfdi_use: v('cfdi_use'), cfdi_email: v('cfdi_email') });
        e.target.disabled = false;
        if (!r.ok) { box.querySelector('[data-x="fisout"]').innerHTML = '<div class="rcf-err">' + esc(r.note || r.error) + '</div>'; return; }
        reload(v('cfdi_use'));
      });
    });
  }

  // ── 판매(I) 발행 ────────────────────────────────────────────────
  async function openIngreso(invoiceId, opts) {
    opts = opts || {};
    var M = await meta(); if (!M) { alertBox('CFDI 메타 정보를 불러오지 못했습니다(권한 또는 마이그레이션 확인).'); return; }
    var cat = M.catalogs;
    var m = modal('<h3>' + (opts.replace ? '대체 발행(04) · ' : '발행 전 점검 · ') + '매출 #' + esc(invoiceId) + ' ' + envBadge(M.env) + '</h3><div class="rcf-body">불러오는 중…</div>');
    var state = { method: null, form: null, use: null, email: true, replace: !!opts.replace, po: null, emailTo: null };
    async function load() {
      var pv = await api('POST', '/api/cfdi/invoice/' + invoiceId + '/preview', { method: state.method, form: state.form, use: state.use, replace: state.replace });
      if (pv.error) { m.q('.rcf-body').innerHTML = resultHtml(pv) + '<div class="rcf-row"><button class="rcf-btn gh" data-x="close">닫기</button></div>'; bindClose(); return; }
      state.method = pv.method; state.form = pv.form; state.use = pv.use;
      if (state.po === null) state.po = (pv.oc && pv.oc.customer_po) || '';
      if (state.emailTo === null) state.emailTo = pv.email || '';
      if (!state.emailTo) state.email = false;
      var html = '<div class="rcf-g">'
        + '<label class="rcf-f">Método de pago<select data-k="method"><option value="PPD"' + (pv.method === 'PPD' ? ' selected' : '') + '>PPD · 외상(나중에 입금 → REP)</option><option value="PUE"' + (pv.method === 'PUE' ? ' selected' : '') + '>PUE · 즉시 결제 완료</option></select></label>'
        + '<label class="rcf-f">Forma de pago<select data-k="form"' + (pv.method === 'PPD' ? ' disabled' : '') + '>' + (pv.method === 'PPD' ? '<option value="99">99 · Por definir</option>' : optList(cat.payment_forms, pv.form, ['99'])) + '</select></label>'
        + '<label class="rcf-f">Uso CFDI<select data-k="use">' + optList(cat.cfdi_uses, pv.use, ['CP01']) + '</select></label>'
        + '</div>'
        + '<div class="rcf-note">수신자: <b>' + esc(pv.recipient.name || '') + '</b> · RFC ' + esc(pv.recipient.rfc || '없음') + ' · Serie ' + esc(pv.serie) + ' (다음 번호 ' + esc(pv.serie + '-' + pv.next_folio) + ', 발행 시 확정)</div>'
        + checksHtml(pv.checks)
        + fiscalBox(pv, M)
        + (pv.env !== 'live' ? '<div class="rcf-warn">지금 환경: <b>테스트</b> — SAT 에 실제로 신고되지 않는 연습 발행입니다.</div>' : '<div class="rcf-err">지금 환경: <b>운영</b> — 발행하면 SAT 에 신고되고 타임브레 1개가 쓰입니다.</div>')
        + '<div class="rcf-g">'
        + '<label class="rcf-f">OC · 견적번호 (자동)<input value="' + esc((pv.oc && pv.oc.quote_no) || '— 견적 연결 없음') + '" disabled></label>'
        + '<label class="rcf-f">OC · 고객 발주번호 (인쇄본에 표시)<input data-k="po" maxlength="60" placeholder="예: OC-4471 (없으면 비움)" value="' + esc(state.po) + '"></label>'
        + '</div>'
        + '<div class="rcf-g"><label class="rcf-f" style="grid-column:1/-1">발행 후 XML·PDF 받을 메일 (여러 개는 쉼표)<input data-k="emailto" placeholder="고객 CFDI 메일" value="' + esc(state.emailTo) + '"></label></div>'
        + '<label style="display:flex;gap:8px;align-items:center;font-size:13px;margin:0 0 8px"><input type="checkbox" data-k="email"' + (state.email ? ' checked' : '') + (M.mail_ready ? '' : ' disabled') + '> 발행 직후 위 주소로 메일 발송'
        + (M.mail_ready ? (M.settings && M.settings.auto_email === false ? ' <span class="rcf-note">(설정: 자동 발송 꺼짐 — 문서의 「메일」로 보내세요)</span>' : '') : ' <span class="rcf-note">— 메일 서버(SMTP) 미설정: 관리 › 외부 서비스 키 「메일 발송(SMTP)」</span>') + '</label>'
        + '<div class="rcf-out"></div>'
        + '<div class="rcf-row"><button class="rcf-btn" data-x="go"' + (pv.blocking || !M.can_issue ? ' disabled' : '') + '>SAT 발행 (타임브라도)</button><button class="rcf-btn gh" data-x="draft" title="SAT 로 보내기 전 같은 양식의 미리보기 — 저장·번호 소모 없음">📄 Prefactura PDF</button><button class="rcf-btn gh" data-x="close">닫기</button>'
        + (!M.can_issue ? '<span class="rcf-note">발행 권한 없음 — 사용자·권한 › 인보이스 (SAT) › CFDI 발행 「수정」</span>' : '') + '</div>';
      m.q('.rcf-body').innerHTML = html;
      m.q('[data-k="method"]').addEventListener('change', function (e) { state.method = e.target.value; state.form = state.method === 'PPD' ? '99' : '03'; load(); });
      var f = m.q('[data-k="form"]'); if (f) f.addEventListener('change', function (e) { state.form = e.target.value; load(); });
      m.q('[data-k="use"]').addEventListener('change', function (e) { state.use = e.target.value; load(); });
      m.q('[data-k="email"]').addEventListener('change', function (e) { state.email = e.target.checked; });
      m.q('[data-k="po"]').addEventListener('input', function (e) { state.po = e.target.value; });
      m.q('[data-k="emailto"]').addEventListener('input', function (e) { state.emailTo = e.target.value; var c = m.q('[data-k="email"]'); if (c && M.mail_ready) { c.checked = !!e.target.value.trim(); state.email = c.checked; } });
      bindFiscal(m, pv, M, function (use) { state.use = use || state.use; load(); });
      bindClose();
      var dr = m.q('[data-x="draft"]');
      if (dr) dr.addEventListener('click', function (e) { draftPdf(invoiceId, { method: state.method, form: state.form, use: state.use, customer_po: state.po || '' }, e.target, m.q('.rcf-out')); });
      var go = m.q('[data-x="go"]');
      if (go) go.addEventListener('click', async function () {
        var em = String(state.emailTo || '').trim();
        if (state.email && em && !em.split(/[,;\s]+/).filter(Boolean).every(function (x) { return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(x); })) { m.q('.rcf-out').innerHTML = '<div class="rcf-err">메일 주소 형식이 틀렸습니다</div>'; return; }
        go.disabled = true; go.textContent = 'SAT 발행 중…';
        var r = await api('POST', '/api/cfdi/invoice/' + invoiceId + '/stamp', { method: state.method, form: state.form, use: state.use, email: !!(state.email && em && M.mail_ready), email_to: em || null, customer_po: state.po || '', replace: state.replace });
        m.q('.rcf-out').innerHTML = resultHtml(r);
        if (r.ok) { go.style.display = 'none'; if (opts.onDone) opts.onDone(r); }
        else if (r.retry && r.cfdi_id) { go.textContent = '재시도(같은 요청으로 확인)'; go.disabled = false; go.replaceWith(go.cloneNode(true)); m.q('[data-x="go"]').addEventListener('click', function () { retry(r.cfdi_id, m, opts.onDone); }); }
        else { go.disabled = false; go.textContent = 'SAT 발행 (타임브라도)'; }
      });
    }
    function bindClose() { var c = m.q('[data-x="close"]'); if (c) c.addEventListener('click', function () { m.close(); if (opts.onClose) opts.onClose(); }); }
    load();
  }
  async function retry(docId, m, onDone) {
    var b = m.q('[data-x="go"]'); if (b) { b.disabled = true; b.textContent = '확인 중…'; }
    var r = await api('POST', '/api/cfdi/docs/' + docId + '/retry');
    m.q('.rcf-out').innerHTML = resultHtml(r);
    if (r.ok) { if (b) b.style.display = 'none'; if (onDone) onDone(r); } else if (b) { b.disabled = false; b.textContent = '재시도(같은 요청으로 확인)'; }
  }

  // ── Egreso · REP ───────────────────────────────────────────────
  async function openEgreso(ncId, opts) {
    opts = opts || {};
    var M = await meta(); if (!M) return;
    var m = modal('<h3>Nota de crédito #' + esc(ncId) + ' → CFDI de Egreso ' + envBadge(M.env) + '</h3><div class="rcf-body">불러오는 중…</div>');
    var form = null;
    async function load() {
      var pv = await api('POST', '/api/cfdi/nc/' + ncId + '/preview', { form: form });
      if (pv.error) { m.q('.rcf-body').innerHTML = resultHtml(pv) + '<div class="rcf-row"><button class="rcf-btn gh" data-x="close">닫기</button></div>'; m.q('[data-x="close"]').addEventListener('click', m.close); return; }
      form = pv.form;
      m.q('.rcf-body').innerHTML = '<div class="rcf-g"><label class="rcf-f">Forma de pago (Egreso · PUE)<select data-k="form">' + optList(M.catalogs.payment_forms, pv.form, ['99']) + '</select></label></div>'
        + '<div class="rcf-note">Serie ' + esc(pv.serie) + ' · 다음 번호 ' + esc(pv.serie + '-' + pv.next_folio) + ' · 품목 84111506 · ACT · 관계 01</div>'
        + checksHtml(pv.checks) + fiscalBox(pv, M) + '<div class="rcf-out"></div>'
        + '<div class="rcf-row"><button class="rcf-btn" data-x="go"' + (pv.blocking || !M.can_issue ? ' disabled' : '') + '>CFDI de Egreso 발행</button><button class="rcf-btn gh" data-x="close">닫기</button></div>';
      m.q('[data-k="form"]').addEventListener('change', function (e) { form = e.target.value; load(); });
      bindFiscal(m, pv, M, function () { load(); });
      m.q('[data-x="close"]').addEventListener('click', m.close);
      m.q('[data-x="go"]').addEventListener('click', async function (e) {
        var b = e.target; b.disabled = true; b.textContent = '발행 중…';
        var r = await api('POST', '/api/cfdi/nc/' + ncId + '/stamp', { form: form });
        m.q('.rcf-out').innerHTML = resultHtml(r);
        if (r.ok) { b.style.display = 'none'; if (opts.onDone) opts.onDone(r); } else { b.disabled = false; b.textContent = 'CFDI de Egreso 발행'; }
      });
    }
    load();
  }

  async function openRep(paymentId, opts) {
    opts = opts || {};
    var M = await meta(); if (!M) return;
    var m = modal('<h3>입금 #' + esc(paymentId) + ' → REP (Complemento de pago) ' + envBadge(M.env) + '</h3><div class="rcf-body">불러오는 중…</div>');
    var form = null, bank = null;
    // 은행 정보(2026-12-15): 고객이 보낸 계좌(CLABE·카드) · 은행 RFC · 운영번호 — 받은 계좌는 설정의 입금 계좌 정보
    function readBank() {
      var g = function (k) { var el = m.q('[data-b="' + k + '"]'); return el ? el.value.trim() : undefined; };
      if (!m.q('[data-b="src_account"]')) return bank;
      return { src_account: g('src_account'), src_bank_rfc: g('src_bank_rfc'), operation_no: g('operation_no') };
    }
    function bankHtml(pv) {
      var b = pv.bank || {};
      if (!pv.bank_allowed) return '<div class="rcf-note" style="margin:6px 0">결제수단 ' + esc(pv.form) + ' 은(는) SAT 규칙상 은행 정보를 넣지 않습니다.</div>';
      var banks = M.catalogs.banks || {};
      var opts = '<option value="">— 은행 —</option>' + Object.keys(banks).map(function (k) { var r = banks[k][1]; return '<option value="' + r + '"' + (r === b.src_bank_rfc ? ' selected' : '') + '>' + esc(banks[k][0] + ' · ' + r) + '</option>'; }).join('')
        + (b.src_bank_rfc && !Object.keys(banks).some(function (k) { return banks[k][1] === b.src_bank_rfc; }) ? '<option value="' + esc(b.src_bank_rfc) + '" selected>' + esc(b.src_bank_rfc) + '</option>' : '');
      return '<div style="margin:8px 0;padding:8px 10px;border:1px solid #ddd;border-radius:6px"><b style="font-size:12.5px">은행 정보 (Banco ordenante → beneficiario)</b>'
        + '<div class="rcf-g"><label class="rcf-f">고객이 보낸 계좌 (CLABE 18자리 · 카드 16자리)<input data-b="src_account" inputmode="numeric" value="' + esc(b.src_account || '') + '" placeholder="예: 072580010367785690">'
        + (b.from_last ? '<span class="rcf-note">이 고객이 지난번 쓴 계좌</span>' : '') + '</label>'
        + '<label class="rcf-f">보낸 은행 RFC (CLABE 로 자동)<select data-b="src_bank_rfc">' + opts + '</select></label>'
        + '<label class="rcf-f">운영번호 (Número de operación · 선택)<input data-b="operation_no" value="' + esc(b.operation_no || '') + '"></label></div>'
        + '<div class="rcf-note">받은 계좌: ' + (b.dst_account ? esc((b.dst_bank_name || '') + ' ' + (b.dst_bank_rfc || '') + ' · ' + b.dst_account) : '<b style="color:#b00020">미설정</b> — CFDI 발행 › 설정 › 입금 계좌에서 은행 RFC·계좌번호 입력') + '</div></div>';
    }
    async function load() {
      var pv = await api('POST', '/api/cfdi/rep/' + paymentId + '/preview', { form: form, bank: bank || undefined });
      if (pv.error) { m.q('.rcf-body').innerHTML = resultHtml(pv) + '<div class="rcf-row"><button class="rcf-btn gh" data-x="close">닫기</button></div>'; m.q('[data-x="close"]').addEventListener('click', m.close); return; }
      form = pv.form;
      var rows = (pv.plan.docs || []).map(function (d) {
        return '<tr><td>' + esc((d.serie || '') + '-' + (d.folio || '')) + ' <span class="rcf-note">(#' + esc(d.invoice_id) + ')</span></td><td class="n">' + d.partiality + '</td><td class="n">' + fmt(d.prev_balance) + '</td><td class="n"><b>' + fmt(d.amount) + '</b></td><td class="n">' + fmt(d.remaining) + '</td></tr>';
      }).join('') + (pv.plan.excluded || []).map(function (x) {
        return '<tr style="color:#767676"><td>#' + esc(x.invoice_id) + '</td><td class="n">—</td><td class="n">—</td><td class="n">' + fmt(x.amount) + '</td><td>제외 · ' + esc(x.reason) + '</td></tr>';
      }).join('');
      m.q('.rcf-body').innerHTML = '<div class="rcf-kv"><span>입금일 (FechaPago)</span><b>' + esc(pv.pay_date) + ' · ' + esc(pv.account || '') + '</b><span>마감</span><b>' + esc(pv.deadline || '') + ' (입금 다음 달 5일)</b><span>Monto</span><b>' + fmt(pv.plan.amount) + ' MXN</b></div>'
        + '<table class="rcf-t"><thead><tr><th>인보이스</th><th class="n">Parcialidad</th><th class="n">이전 잔액</th><th class="n">이번 입금</th><th class="n">남은 잔액</th></tr></thead><tbody>' + rows + '</tbody></table>'
        + '<div class="rcf-g"><label class="rcf-f">FormaDePagoP<select data-k="form">' + optList(M.catalogs.payment_forms, pv.form, ['99', '15', '17']) + '</select></label></div>'
        + bankHtml(pv)
        + checksHtml(pv.checks) + fiscalBox(pv, M) + '<div class="rcf-out"></div>'
        + '<div class="rcf-row"><button class="rcf-btn" data-x="go"' + (pv.blocking || !M.can_issue ? ' disabled' : '') + '>REP 발행 (타임브라도)</button><button class="rcf-btn gh" data-x="close">닫기</button></div>';
      m.q('[data-k="form"]').addEventListener('change', function (e) { bank = readBank(); form = e.target.value; load(); });
      // CLABE 를 넣으면 은행 RFC 자동 선택 → 다시 점검
      var sa = m.q('[data-b="src_account"]');
      if (sa) {
        sa.addEventListener('input', function () {
          var d = sa.value.replace(/\D/g, ''), bk = (M.catalogs.banks || {})[d.slice(0, 3)];
          if (d.length === 18 && bk) m.q('[data-b="src_bank_rfc"]').value = bk[1];
        });
        ['src_account', 'src_bank_rfc', 'operation_no'].forEach(function (k) { m.q('[data-b="' + k + '"]').addEventListener('change', function () { bank = readBank(); load(); }); });
      }
      bindFiscal(m, pv, M, function () { load(); });
      m.q('[data-x="close"]').addEventListener('click', m.close);
      m.q('[data-x="go"]').addEventListener('click', async function (e) {
        var b = e.target; b.disabled = true; b.textContent = '발행 중…';
        bank = readBank();
        var r = await api('POST', '/api/cfdi/rep/' + paymentId + '/stamp', { form: form, bank: bank || undefined });
        m.q('.rcf-out').innerHTML = resultHtml(r);
        if (r.ok) { b.style.display = 'none'; if (opts.onDone) opts.onDone(r); } else { b.disabled = false; b.textContent = 'REP 발행 (타임브라도)'; }
      });
    }
    load();
  }

  // ── 취소(디렉터 + PIN) ──────────────────────────────────────────
  async function openCancel(doc, opts) {
    opts = opts || {};
    var M = await meta(); if (!M) return;
    if (!M.is_director) { alertBox('SAT 취소는 디렉터만 할 수 있습니다.'); return; }
    var reasons = M.catalogs.cancel_reasons;
    var m = modal('<h3>SAT 취소 · ' + esc(KIND[doc.kind] || '') + ' ' + esc((doc.serie || '') + '-' + (doc.folio || '')) + ' · ' + fmt(doc.total_mxn) + ' MXN</h3>'
      + '<div class="rcf-g"><label class="rcf-f">취소 사유 (SAT Motivo)<select data-k="reason">' + Object.keys(reasons).map(function (k) { return '<option value="' + k + '"' + (k === (opts.reason || '02') ? ' selected' : '') + '>' + k + ' — ' + esc(reasons[k]) + '</option>'; }).join('') + '</select></label>'
      + '<label class="rcf-f" data-k="replwrap">대체 CFDI UUID (사유 01 · 비우면 「대체 발행」한 문서를 자동 사용)<input data-k="repl" placeholder="XXXXXXXX-XXXX-…"></label>'
      + '<label class="rcf-f">본인 PIN<input type="password" data-k="pin" autocomplete="off"></label></div>'
      + '<div class="rcf-warn">총액 $1,000 초과 등은 <b>고객(수신자) 수락</b>이 필요할 수 있습니다 — 「취소 요청 중」으로 표시되고, ERP 가 몇 시간마다 SAT 상태를 확인합니다.</div>'
      + '<div class="rcf-err"><b>매출·재고·AR 은 자동으로 되돌리지 않습니다.</b> 취소가 확정되면 매출 삭제·수정은 기존 「삭제요청 → 디렉터 승인」으로 진행하세요. REP·Egreso 가 걸린 판매 인보이스는 그것들을 먼저 취소해야 합니다.</div>'
      + '<div class="rcf-out"></div><div class="rcf-row"><button class="rcf-btn dg" data-x="go">SAT 취소 요청</button><button class="rcf-btn gh" data-x="close">닫기</button></div>');
    var sync = function () { m.q('[data-k="replwrap"]').style.display = m.q('[data-k="reason"]').value === '01' ? 'flex' : 'none'; };
    m.q('[data-k="reason"]').addEventListener('change', sync); sync();
    m.q('[data-x="close"]').addEventListener('click', m.close);
    m.q('[data-x="go"]').addEventListener('click', async function (e) {
      var b = e.target; b.disabled = true; b.textContent = '요청 중…';
      var r = await api('POST', '/api/cfdi/docs/' + doc.id + '/cancel', { reason: m.q('[data-k="reason"]').value, replacement_uuid: m.q('[data-k="repl"]').value.trim() || undefined, pin: m.q('[data-k="pin"]').value });
      if (r.ok) { m.q('.rcf-out').innerHTML = '<div class="rcf-ok">' + esc(r.note || '취소를 요청했습니다') + '</div>'; b.style.display = 'none'; if (opts.onDone) opts.onDone(r); }
      else { m.q('.rcf-out').innerHTML = resultHtml(r); b.disabled = false; b.textContent = 'SAT 취소 요청'; }
    });
  }

  // 발행 전 Prefactura PDF — 서버가 SAT 로 보낼 본문 그대로 그림(저장·번호 소모 없음)
  async function draftPdf(invoiceId, body, btn, outEl) {
    var label = btn ? btn.textContent : '';
    if (btn) { btn.disabled = true; btn.textContent = '만드는 중…'; }
    var r = await api('POST', '/api/cfdi/invoice/' + invoiceId + '/draft-pdf', body || {});
    if (btn) { btn.disabled = false; btn.textContent = label; }
    if (!r.ok) { var msg = r.note || r.error || 'Prefactura 를 만들지 못했습니다'; if (outEl) outEl.innerHTML = '<div class="rcf-err">' + esc(msg) + '</div>'; else alertBox(msg); return r; }
    var a = document.createElement('a'); a.href = r.data; a.download = r.file_name || ('Prefactura_' + invoiceId + '.pdf');
    document.body.appendChild(a); a.click(); setTimeout(function () { a.remove(); }, 100);
    return r;
  }
  async function download(docId, kind) {
    var r = await api('GET', '/api/cfdi/docs/' + docId + '/file/' + kind);
    if (!r.ok) { alertBox(r.note || '파일을 받지 못했습니다'); return; }
    var a = document.createElement('a'); a.href = r.data; a.download = r.file_name || ('cfdi_' + docId + '.' + kind);
    document.body.appendChild(a); a.click(); setTimeout(function () { a.remove(); }, 100);
  }
  async function sendMail(doc, after) {
    var M = await meta();
    var from = M ? ((M.settings && M.settings.mail_from) || M.smtp_user || '') : ''; var cc = from ? '보내는 주소: ' + from : '';
    var m = modal('<h3>메일 발송 · ' + esc((doc.serie || '') + '-' + (doc.folio || '')) + '</h3><div class="rcf-body">'
      + (M && !M.mail_ready ? '<div class="rcf-err">메일 서버(SMTP)가 설정돼 있지 않습니다 — 관리 › 외부 서비스 키 「메일 발송(SMTP)」</div>' : '')
      + '<label class="rcf-f">받는 메일 (여러 개는 쉼표)<input data-k="to" value="' + esc(doc.email_to || '') + '"></label>'
      + '<div class="rcf-note">ERP 인쇄본(PDF)과 XML 을 첨부합니다. ' + esc(cc) + ' · 참조(CC)·숨은참조는 CFDI 발행 › 설정에서.</div>'
      + (doc.email_error ? '<div class="rcf-warn">지난 발송 실패: ' + esc(doc.email_error) + '</div>' : '')
      + '<div class="rcf-out"></div><div class="rcf-row"><button class="rcf-btn" data-x="go"' + (M && !M.mail_ready ? ' disabled' : '') + '>보내기</button><button class="rcf-btn gh" data-x="close">닫기</button></div></div>');
    m.q('[data-x="close"]').addEventListener('click', m.close);
    m.q('[data-x="go"]').addEventListener('click', async function (e) {
      var to = m.q('[data-k="to"]').value.trim(); if (!to) return;
      e.target.disabled = true; e.target.textContent = '보내는 중…';
      var r = await api('POST', '/api/cfdi/docs/' + doc.id + '/send', { email: to });
      m.q('.rcf-out').innerHTML = r.ok ? '<div class="rcf-ok">' + esc(r.note || '보냈습니다') + '</div>' : '<div class="rcf-err">' + esc(r.note || r.error || '발송 실패') + '</div>';
      e.target.disabled = false; e.target.textContent = '보내기';
      if (r.ok) { e.target.style.display = 'none'; if (after) after(); }
    });
  }
  async function rebuildPdf(doc, after) {
    var r = await api('POST', '/api/cfdi/docs/' + doc.id + '/pdf');
    alertBox(r.ok ? (r.note || '인쇄본을 다시 만들었습니다') : (r.note || r.error || '실패'));
    if (r.ok && after) after();
  }
  async function abandon(doc, after) {
    if (!window.confirm((doc.serie || '') + '-' + (doc.folio || '') + ' (' + doc.env + ') 를 오류로 정리할까요?')) return;
    var r = await api('POST', '/api/cfdi/docs/' + doc.id + '/abandon');
    alertBox(r.ok ? r.note : (r.note || r.error)); if (after) after();
  }
  async function checkStatus(doc, after) {
    var r = await api('POST', '/api/cfdi/docs/' + doc.id + '/status');
    alertBox(r.note || r.error || '조회 실패'); if (after) after();
  }
  function alertBox(msg) {
    var m = modal('<div style="font-size:14px;line-height:1.7">' + esc(msg) + '</div><div class="rcf-row"><button class="rcf-btn" data-x="close">확인</button></div>');
    m.q('[data-x="close"]').addEventListener('click', m.close);
  }

  // ── 매출 세부 패널 ─────────────────────────────────────────────
  async function mountInvoicePanel(el, invoiceId) {
    css();
    if (!el) return;
    el.innerHTML = '<div class="rcf-card"><h4>CFDI (SAT 인보이스)</h4><div class="rcf-note">불러오는 중…</div></div>';
    var M = await meta();
    var d = await api('GET', '/api/cfdi/invoice/' + invoiceId);
    if (!M || d.error) { el.innerHTML = '<div class="rcf-card"><h4>CFDI (SAT 인보이스)</h4><div class="rcf-note">CFDI 정보를 불러오지 못했습니다' + (d && d.error ? ' (' + esc(d.error) + ')' : '') + '.</div></div>'; return; }
    var a = d.active; var ivs = d.docs.filter(function (x) { return x.kind === 'I'; });
    var refresh = function () { mountInvoicePanel(el, invoiceId); };
    var h = '<div class="rcf-card"><h4>CFDI (SAT 인보이스) ' + (a ? badge(a.status) + ' ' + envBadge(a.env) : (d.manual ? '<span class="rcf-b na">수기 입력(Contpaqi 등)</span>' : '<span class="rcf-b w">미발행</span>')) + '</h4>';
    if (a) {
      h += '<div class="rcf-kv"><span>Serie · Folio</span><b>' + esc((a.serie || '') + '-' + (a.folio || '')) + '</b>'
        + '<span>UUID</span><b class="rcf-uuid">' + esc(a.uuid || '— (확인 중)') + '</b>'
        + '<span>Método · Forma</span><b>' + esc((a.payment_method || '') + ' · ' + (a.payment_form || '')) + ' · Uso ' + esc(a.cfdi_use || '') + '</b>'
        + '<span>발행</span><b>' + esc(a.stamped || a.created || '') + ' · ' + esc(a.by_name || '') + '</b>'
        + (a.quote_no || a.customer_po ? '<span>OC</span><b>' + esc([a.quote_no, a.customer_po].filter(Boolean).join(' · ')) + '</b>' : '')
        + '<span>메일</span><b>' + (a.emailed_at ? esc(a.email_to) + ' · 발송됨' : esc(a.email_to || '—')) + (a.email_error ? ' <span style="color:#c00">· 실패: ' + esc(a.email_error.slice(0, 120)) + '</span>' : '') + '</b></div>';
      if (a.status === 'pending') h += '<div class="rcf-warn">발행 결과를 아직 확인하지 못했습니다' + (a.error_msg ? ' — ' + esc(a.error_msg) : '') + '. 「재시도」는 같은 요청으로 확인하므로 두 번 발행되지 않습니다.</div>';
      if (d.amount_differs) h += '<div class="rcf-err">ERP 매출 금액(' + fmt(d.invoice.total_mxn) + ')이 SAT 인보이스(' + fmt(a.total_mxn) + ')와 다릅니다 — 「대체 발행(04)」 후 원본을 사유 01 로 취소하세요.</div>';
      if (a.total_mismatch) h += '<div class="rcf-err">PAC 가 계산한 총액이 발행 당시 ERP 총액과 달랐습니다 — 확인 필요.</div>';
      h += '<div class="rcf-row">';
      if (a.status === 'pending' && M.can_issue) h += '<button class="rcf-btn" data-x="retry">재시도(결과 확인)</button>';
      if (a.status !== 'pending') h += '<button class="rcf-btn gh" data-x="xml">⬇ XML</button><button class="rcf-btn gh" data-x="pdf">⬇ PDF</button>';
      if (a.status === 'stamped' && M.can_issue) h += '<button class="rcf-btn gh" data-x="mail">✉ 메일</button>';
      if (a.uuid && M.can_issue) h += '<button class="rcf-btn gh" data-x="rpdf" title="설정(은행·문의처·Clave SAT 설명)을 바꾼 뒤 인쇄본만 다시">PDF 다시 만들기</button>';
      var ext = a.source === 'sat';
      if (ext) h += '<span class="rcf-note">다른 프로그램 발행 · SAT 에서 가져옴 — 취소·대체는 발행한 프로그램에서 · REP 는 운영 전환 후 「Contpaqi 발행분 REP 시작일」 이후 입금부터 ERP 에서</span> ';
      if (a.status !== 'pending' && !ext) h += '<button class="rcf-btn gh" data-x="st">SAT 상태 조회</button>';
      if (a.status === 'stamped' && M.can_issue && !ext) h += '<button class="rcf-btn gh" data-x="repl">대체 발행(04)</button>';
      if ((a.status === 'stamped' || a.status === 'cancel_rejected') && M.is_director && !ext) h += '<button class="rcf-btn dg" data-x="cancel">SAT 취소…</button>';
      h += '</div>';
    } else {
      if (d.manual) h += '<div class="rcf-note">SAT 번호 ' + esc(d.invoice.sat_no) + ' 가 수기로 입력돼 있습니다(다른 프로그램에서 발행). 인보이스 내역 (SAT) 에서 연결되면 REP 를 ERP 에서 낼 수 있습니다 · 취소는 그 프로그램에서.</div>';
      else h += '<div class="rcf-note">외상 ' + esc(d.invoice.credit_days) + '일 → ' + (d.invoice.credit_days > 0 ? 'PPD · 99' : 'PUE') + ' 로 발행됩니다(미리보기에서 바꿀 수 있음).</div>';
      h += '<div class="rcf-row">' + (!d.manual ? '<button class="rcf-btn" data-x="issue"' + (!M.can_issue ? ' disabled' : '') + '>발행 전 점검 · SAT 발행</button><button class="rcf-btn gh" data-x="draft" title="SAT 로 보내기 전 같은 양식의 미리보기">📄 Prefactura PDF</button>' : '') + (!M.ready ? '<span class="rcf-note">FiscalAPI 키 미설정 — 관리 › 외부 서비스 키</span>' : '') + '</div>';
    }
    var old = ivs.filter(function (x) { return !a || x.id !== a.id; });
    if (old.length || d.reps.length) {
      h += '<details style="margin-top:8px"><summary style="cursor:pointer;font-size:12.5px;font-weight:700">이력 · REP (' + (old.length + d.reps.length) + ')</summary><table class="rcf-t"><tbody>'
        + old.map(function (x) { return '<tr><td>' + esc(KIND[x.kind]) + ' ' + esc((x.serie || '') + '-' + (x.folio || '')) + '</td><td>' + badge(x.status) + '</td><td class="n">' + fmt(x.total_mxn) + '</td><td class="rcf-note">' + esc(x.error_msg ? x.error_msg.slice(0, 120) : (x.cancel_reason ? '사유 ' + x.cancel_reason : '')) + '</td></tr>'; }).join('')
        + d.reps.map(function (r) { return '<tr><td>REP ' + esc((r.serie || '') + '-' + (r.folio || '')) + ' · 분할 ' + r.partiality + '</td><td>' + badge(r.status) + '</td><td class="n">' + fmt(r.amount) + '</td><td class="rcf-note">잔액 ' + fmt(r.prev_balance) + ' → ' + fmt(r.remaining) + '</td></tr>'; }).join('')
        + '</tbody></table></details>';
    }
    h += '</div>';
    el.innerHTML = h;
    var on = function (x, fn) { var b = el.querySelector('[data-x="' + x + '"]'); if (b) b.addEventListener('click', fn); };
    on('issue', function () { openIngreso(invoiceId, { onDone: refresh }); });
    on('draft', function (e) { draftPdf(invoiceId, {}, e.target, null); });
    on('repl', function () { openIngreso(invoiceId, { replace: true, onDone: refresh }); });
    on('retry', async function (e) { e.target.disabled = true; var r = await api('POST', '/api/cfdi/docs/' + a.id + '/retry'); alertBox(r.ok ? 'SAT 발행이 확인됐습니다: ' + (r.uuid || '') : (r.note || r.error)); refresh(); });
    on('xml', function () { download(a.id, 'xml'); });
    on('pdf', function () { download(a.id, 'pdf'); });
    on('mail', function () { sendMail(a, refresh); });
    on('rpdf', function () { rebuildPdf(a, refresh); });
    on('st', function () { checkStatus(a, refresh); });
    on('cancel', function () { openCancel(a, { onDone: refresh }); });
  }

  window.RfxCfdi = {
    init: function (o) { S.api = (o && o.api) || ''; S.token = (o && o.token) || ''; S.meta = null; S.metaP = null; css(); },
    api: api, meta: meta, esc: esc, fmt: fmt, badge: badge, envBadge: envBadge, KIND: KIND, STATUS: STATUS,
    mountInvoicePanel: mountInvoicePanel, openIngreso: openIngreso, openEgreso: openEgreso, openRep: openRep,
    openCancel: openCancel, download: download, draftPdf: draftPdf, sendMail: sendMail, rebuildPdf: rebuildPdf, abandon: abandon, checkStatus: checkStatus, alertBox: alertBox, modal: modal, checksHtml: checksHtml,
  };
})();
