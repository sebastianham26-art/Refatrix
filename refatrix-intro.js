/* Refatrix ERP · Intro 2027 (1–14 de enero, hora de Monterrey)
 * - Se muestra una vez al día, en el primer acceso de cada usuario, en cualquier página del ERP.
 * - Dos imágenes (Historia + Enfoque ene–mar) y, si el plan 2027 está confirmado, el avance de venta del mes.
 * - Prueba: añade ?intro=1 a cualquier página del ERP para verla aunque no sea la fecha.
 * Build: intro-1226i
 */
(function () {
  'use strict';
  if (window.__rfxIntro) return; window.__rfxIntro = 1;
  try { if (window.top !== window.self) return; } catch (e) { return; }
  if (/refatrix-login/i.test(location.pathname)) return;

  var YEAR = 2027, FROM = '2027-01-01', TO = '2027-01-14';
  var V = 'intro-1226i';
  var IMG_H = 'refatrix-intro-historia.webp?v=' + V, IMG_E = 'refatrix-intro-enfoque.webp?v=' + V;
  var force = /[?&]intro=1\b/.test(location.search);

  function sess() { try { return JSON.parse(sessionStorage.getItem('refatrix_session') || localStorage.getItem('refatrix_session') || 'null'); } catch (e) { return null; } }
  function mxToday() {
    try {
      var p = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Monterrey', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date());
      var o = {}; p.forEach(function (x) { o[x.type] = x.value; });
      return o.year + '-' + o.month + '-' + o.day;
    } catch (e) { return new Date().toISOString().slice(0, 10); }
  }
  var today = mxToday();
  if (!force && (today < FROM || today > TO)) return;
  var s = sess(); if (!s || !s.token) return;
  var who = String(s.token).slice(-12);
  var KEY = 'rfx_intro_seen_' + YEAR + '_' + who;
  try { if (!force && localStorage.getItem(KEY) === today) return; } catch (e) {}

  function apiBase() { return (s.api || '').replace(/\/+$/, ''); }
  function esc(t) { return String(t == null ? '' : t).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function money(n) { return '$' + Math.round(Number(n) || 0).toLocaleString('en-US'); }
  var MES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];

  var CSS = '\
#rfxIntro{position:fixed;inset:0;z-index:2147483000;background:#0B1B3F;color:#fff;font-family:Inter,system-ui,-apple-system,Segoe UI,Roboto,sans-serif;display:flex;flex-direction:column;padding:18px 32px 18px;gap:14px;box-sizing:border-box;overflow:auto}\
#rfxIntro *{box-sizing:border-box}\
#rfxIntro .ri-top{display:flex;align-items:center;justify-content:space-between;gap:20px}\
#rfxIntro .ri-logo{width:42px;height:42px;border-radius:10px;background:#E8202A;display:flex;align-items:center;justify-content:center;font:900 26px/1 Impact,Arial Black,sans-serif;color:#FFD21F;border:3px solid #111;flex:none}\
#rfxIntro h1{margin:0;font:900 30px/1 Impact,"Arial Black",sans-serif;letter-spacing:.03em;color:#FFD21F}\
#rfxIntro .ri-k{font-size:12px;font-weight:700;letter-spacing:.08em;color:#9FB4DE}\
#rfxIntro .ri-sub{font-size:14px;color:#C9D6F0;text-align:right}\
#rfxIntro .ri-main{flex:1;min-height:0;display:grid;gap:22px;grid-template-columns:minmax(0,1fr) minmax(0,1fr)}\
#rfxIntro.has-av .ri-main{grid-template-columns:minmax(0,1fr) minmax(0,1fr) 340px}\
#rfxIntro figure{margin:0;min-height:0;display:flex;flex-direction:column;align-items:center;gap:8px}\
#rfxIntro figure img{flex:1;min-height:0;width:100%;object-fit:contain;cursor:zoom-in;filter:drop-shadow(0 12px 24px rgba(0,0,0,.45))}\
#rfxIntro figcaption{font-size:14px;font-weight:700;color:#C9D6F0}\
#rfxIntro .ri-av{min-height:0;display:flex;flex-direction:column;gap:9px;background:#0F2350;border:2px solid #FFD21F;border-radius:16px;padding:14px;overflow:auto}\
#rfxIntro .ri-avh{font:900 22px/1 Impact,"Arial Black",sans-serif;letter-spacing:.03em;color:#FFD21F}\
#rfxIntro .ri-note{font-size:11.5px;color:#C9D6F0;line-height:1.35}\
#rfxIntro .ri-big{background:#12264F;border:1px solid #243B6B;border-radius:12px;padding:10px 12px}\
#rfxIntro .ri-row{display:flex;justify-content:space-between;align-items:baseline;gap:8px}\
#rfxIntro .ri-pct{font:900 28px/1 Impact,"Arial Black",sans-serif}\
#rfxIntro .ri-bar{position:relative;height:14px;border-radius:7px;background:#1A2D57;margin:6px 0 5px}\
#rfxIntro .ri-bar i{position:absolute;left:0;top:0;bottom:0;border-radius:7px}\
#rfxIntro .ri-bar b{position:absolute;top:-4px;bottom:-4px;width:2px;background:#fff}\
#rfxIntro .ri-sm{font-size:11.5px;color:#9FB4DE}\
#rfxIntro .ri-rep{display:grid;grid-template-columns:86px 1fr 44px;align-items:center;gap:8px;font-size:12.5px;font-weight:700}\
#rfxIntro .ri-rep .ri-bar{height:12px;margin:0}\
#rfxIntro .ri-rep span:first-child{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}\
#rfxIntro .ri-rep span:last-child{text-align:right;font-weight:800}\
#rfxIntro .ri-repm{font-size:11px;color:#9FB4DE;margin:-3px 0 2px 94px}\
#rfxIntro .ri-leg{margin-top:auto;display:flex;gap:10px;font-size:10.5px;color:#C9D6F0;flex-wrap:wrap}\
#rfxIntro .ri-foot{display:flex;align-items:center;justify-content:space-between;gap:20px;border-top:1px solid #243B6B;padding-top:14px}\
#rfxIntro .ri-foot p{margin:0;font-size:13.5px;color:#C9D6F0}\
#rfxIntro .ri-btns{display:flex;gap:12px;align-items:center}\
#rfxIntro button{font:inherit;cursor:pointer}\
#rfxIntro .ri-ghost{font-size:15px;font-weight:600;min-height:46px;padding:0 18px;border-radius:10px;border:2px solid #5B76AE;background:transparent;color:#fff}\
#rfxIntro .ri-go{font-size:17px;font-weight:800;min-height:46px;padding:0 26px;border-radius:10px;background:#FFD21F;color:#111;border:3px solid #111;display:flex;align-items:center;gap:10px}\
#rfxIntro .ri-tabs{display:none;gap:8px}\
#rfxIntro .ri-tabs button{flex:1;font-size:14px;font-weight:700;min-height:44px;border-radius:22px;border:2px solid #FFD21F;background:transparent;color:#FFD21F}\
#rfxIntro .ri-tabs button[aria-selected=true]{background:#FFD21F;color:#111}\
#rfxIntro .ri-zoom{position:fixed;inset:0;background:rgba(5,12,30,.96);display:none;align-items:center;justify-content:center;padding:16px;z-index:2}\
#rfxIntro .ri-zoom.on{display:flex}\
#rfxIntro .ri-zoom img{max-width:100%;max-height:100%;object-fit:contain;cursor:zoom-out}\
#rfxIntro .ri-x{position:absolute;top:14px;right:14px;width:46px;height:46px;border-radius:23px;border:2px solid #fff;background:#0B1B3F;color:#fff;font-size:22px;font-weight:800}\
@media (max-width:760px){\
 #rfxIntro{padding:14px 14px 16px;gap:12px}\
 #rfxIntro h1{font-size:28px}\
 #rfxIntro .ri-sub,#rfxIntro .ri-foot p,#rfxIntro .ri-ghost,#rfxIntro .ri-logo{display:none}\
 #rfxIntro .ri-tabs{display:flex}\
 #rfxIntro .ri-main,#rfxIntro.has-av .ri-main{display:flex}\
 #rfxIntro .ri-main>*{display:none;flex:1;width:100%}\
 #rfxIntro .ri-main>.on{display:flex}\
 #rfxIntro figcaption{display:none}\
 #rfxIntro .ri-foot{border:0;padding:0}\
 #rfxIntro .ri-btns,#rfxIntro .ri-go{width:100%;justify-content:center}\
}';

  function col(p, el) { return p >= el ? '#3DDC84' : (p >= el - 10 ? '#FFB020' : '#FF5A5F'); }
  function pc(a, t) { return t > 0 ? Math.round(a / t * 100) : 0; }
  function bar(p, el, c) { return '<div class="ri-bar"><i style="width:' + Math.min(p, 100) + '%;background:' + c + '"></i><b style="left:' + el + '%"></b></div>'; }
  function big(label, a, t, sub, el) {
    var p = pc(a, t), c = col(p, el);
    return '<div class="ri-big"><div class="ri-row"><div style="font-size:12px;font-weight:700;color:#C9D6F0">' + label + '</div><div class="ri-pct" style="color:' + c + '">' + p + '%</div></div>' +
      bar(p, el, c) + '<div class="ri-sm">' + money(a) + ' de ' + money(t) + ' · ' + sub + '</div></div>';
  }
  function avHtml(d) {
    var el = d.elapsed_pct || 0, mes = MES[(d.month || 1) - 1];
    var reps = (d.reps || []).map(function (r) {
      var p = pc(r.actual, r.plan), c = col(p, el);
      return '<div class="ri-rep"><span>' + esc(String(r.name || '').split(' ')[0]) + '</span>' + bar(p, el, c) + '<span style="color:' + c + '">' + (r.plan > 0 ? p + '%' : '—') + '</span></div>' +
        '<div class="ri-repm">' + money(r.actual) + ' de ' + money(r.plan) + '</div>';
    }).join('');
    var note = d.day > 0 ? 'Facturado del 1 al ' + d.day + ' de ' + mes + ' · llevamos <b style="color:#fff">' + el + '%</b> del mes (línea blanca)'
      : 'Hoy empieza ' + mes + ': el avance se llena con lo facturado cada día.';
    return '<div class="ri-avh">Avance de ' + mes + '</div><div class="ri-note">' + note + '</div>' +
      big('Meta de la empresa', d.company.actual, d.company.target, 'meta del director', el) +
      big('Plan del equipo', d.team.actual, d.team.plan, 'plan confirmado', el) +
      (reps ? '<div style="font-size:12px;font-weight:800;margin-top:2px">Por vendedor · contra su plan de ' + mes + '</div><div style="display:flex;flex-direction:column;gap:5px">' + reps + '</div>' : '') +
      '<div class="ri-leg"><span><b style="color:#3DDC84">●</b> al ritmo</span><span><b style="color:#FFB020">●</b> poco atrás</span><span><b style="color:#FF5A5F">●</b> atrasado</span></div>';
  }

  var root, prevFocus, prevOverflow;
  function close() {
    try { localStorage.setItem(KEY, today); } catch (e) {}
    try { if (document.fullscreenElement) document.exitFullscreen(); } catch (e) {}
    document.removeEventListener('keydown', onKey, true);
    if (root) root.remove();
    document.documentElement.style.overflow = prevOverflow || '';
    try { prevFocus && prevFocus.focus(); } catch (e) {}
  }
  function onKey(e) {
    if (e.key !== 'Escape') return;
    var z = root && root.querySelector('.ri-zoom.on');
    if (z) { z.classList.remove('on'); } else close();
    e.stopPropagation(); e.preventDefault();
  }
  function tab(k) {
    root.querySelectorAll('.ri-tabs button').forEach(function (b) { b.setAttribute('aria-selected', String(b.dataset.t === k)); });
    root.querySelectorAll('.ri-main>[data-t]').forEach(function (x) { x.classList.toggle('on', x.dataset.t === k); });
  }

  function mount() {
    if (document.getElementById('rfxIntro')) return;
    var st = document.createElement('style'); st.textContent = CSS; document.head.appendChild(st);
    root = document.createElement('div'); root.id = 'rfxIntro';
    root.setAttribute('role', 'dialog'); root.setAttribute('aria-modal', 'true'); root.setAttribute('aria-label', 'Bienvenidos a 2027'); root.setAttribute('data-noi18n', '');
    root.innerHTML =
      '<div class="ri-top"><div style="display:flex;align-items:center;gap:12px"><div class="ri-logo">R</div><div><div class="ri-k">REFATRIX ERP · 1–14 ENERO</div><h1>¡Bienvenidos a 2027!</h1></div></div>' +
      '<div class="ri-sub">Antes de entrar, veamos juntos de dónde venimos y a qué vamos</div></div>' +
      '<div class="ri-tabs" role="tablist"><button type="button" role="tab" data-t="h" aria-selected="true">1 · Historia</button><button type="button" role="tab" data-t="e" aria-selected="false">2 · Ene–Mar</button></div>' +
      '<div class="ri-main">' +
      '<figure data-t="h" class="on"><img src="' + IMG_H + '" alt="Nuestra historia 2026 a 2027"><figcaption>1 · Nuestra historia 2026 → 2027</figcaption></figure>' +
      '<figure data-t="e"><img src="' + IMG_E + '" alt="Enfoque enero a marzo: plan de venta de cada vendedor"><figcaption>2 · Enfoque enero – marzo</figcaption></figure>' +
      '</div>' +
      '<div class="ri-foot"><p>Se muestra una vez al día, en tu primer acceso. Toca una imagen para verla en grande.</p><div class="ri-btns">' +
      '<button type="button" class="ri-ghost" data-full>Ver en pantalla completa</button>' +
      '<button type="button" class="ri-go" data-go>Entrar al ERP <span aria-hidden="true">→</span></button></div></div>' +
      '<div class="ri-zoom" aria-hidden="true"><img alt=""><button type="button" class="ri-x" aria-label="Cerrar imagen">✕</button></div>';
    prevFocus = document.activeElement; prevOverflow = document.documentElement.style.overflow;
    document.documentElement.style.overflow = 'hidden';
    document.body.appendChild(root);
    document.addEventListener('keydown', onKey, true);
    root.addEventListener('click', function (e) {
      var t = e.target;
      if (t.closest('[data-go]')) return close();
      if (t.closest('[data-full]')) { try { (root.requestFullscreen || root.webkitRequestFullscreen).call(root); } catch (x) {} return; }
      var tb = t.closest('.ri-tabs button'); if (tb) return tab(tb.dataset.t);
      var z = root.querySelector('.ri-zoom');
      if (t.closest('.ri-x') || t.closest('.ri-zoom')) { z.classList.remove('on'); return; }
      if (t.tagName === 'IMG' && t.closest('figure')) { z.querySelector('img').src = t.src; z.querySelector('img').alt = t.alt; z.classList.add('on'); }
    });
    root.querySelector('[data-go]').focus();
    loadAv();
  }

  function loadAv() {
    if (!apiBase()) return;
    fetch(apiBase() + '/api/bizplan/' + YEAR + '/intro', { headers: { Authorization: 'Bearer ' + s.token } })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (d) {
        if (!d || !d.confirmed || !d.company || !root || !root.isConnected) return;
        var av = document.createElement('aside'); av.className = 'ri-av'; av.dataset.t = 'a'; av.setAttribute('aria-label', 'Avance de venta contra la meta');
        av.innerHTML = avHtml(d);
        root.querySelector('.ri-main').appendChild(av); root.classList.add('has-av');
        var tb = document.createElement('button'); tb.type = 'button'; tb.setAttribute('role', 'tab'); tb.dataset.t = 'a'; tb.setAttribute('aria-selected', 'false'); tb.textContent = '3 · Avance';
        root.querySelector('.ri-tabs').appendChild(tb);
      }).catch(function () {});
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount); else mount();
})();
