// =====================================================================
// Refatrix ERP · refatrix-promo.js  (0414 · 2026-12-31)
//   견적 목록 화면의 「🎁 판촉물 출고 내역」 팝업.
//   고객별 · 품목별 · 월별 합계 + 건별 내역 + 엑셀. 디렉터는 과거 0원 매출 정리 탭.
//   견적 목록의 전역 session · isDirector · openDetail · load 를 쓴다(로그인 뒤 버튼을 붙인다).
// =====================================================================
(function(){
  'use strict';
  var KIND={issue:'판촉 출고',moved:'판촉 출고(과거 매출)',sale:'매출에 0원 동봉'};
  var st={view:'cust',from:'',to:'',data:null,busy:0};
  function $(id){ return document.getElementById(id); }
  function esc(s){ return String(s==null?'':s).replace(/[&<>"']/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c];}); }
  function nq(n){ return Number(n||0).toLocaleString('es-MX',{maximumFractionDigits:3}); }
  function mx(n){ return n==null?'—':'$'+Number(n).toLocaleString('es-MX',{minimumFractionDigits:2,maximumFractionDigits:2}); }
  function today(){ return new Date(Date.now()-360*60000).toISOString().slice(0,10); }
  async function call(method,path,body){
    var o={method:method,headers:{'Authorization':'Bearer '+session.token}};
    if(body!==undefined){ o.headers['Content-Type']='application/json'; o.body=JSON.stringify(body); }
    var r=await fetch(session.api+path,o); var d=await r.json().catch(function(){return {};});
    if(!r.ok||d.error) throw new Error(d.note||d.error||('HTTP '+r.status));
    return d;
  }
  function live(){ return ((st.data&&st.data.items)||[]).filter(function(x){return !x.cancelled;}); }
  // 묶음 합계. 원가를 모르는 줄이 하나라도 있으면 noCost 로 알려 준다(0원으로 속이지 않는다).
  function group(keyFn,labelFn){
    var m=new Map();
    live().forEach(function(x){ var k=keyFn(x); var g=m.get(k);
      if(!g){ g={label:labelFn(x),qty:0,cost:0,noCost:0,orders:new Set(),codes:new Set(),custs:new Set(),last:''}; m.set(k,g); }
      g.qty+=x.qty; if(x.cost==null) g.noCost++; else g.cost+=x.cost;
      g.orders.add(x.quote_no||(x.customer_name+x.date)); g.codes.add(x.code); g.custs.add(x.customer_id||x.customer_name); if(x.date>g.last) g.last=x.date; });
    return Array.from(m.values());
  }
  function costCell(g){ return (g.cost||!g.noCost?mx(g.cost):'—')+(g.noCost?'<br><span class="hint">원가 없음 '+g.noCost+'줄</span>':''); }
  function views(){
    var c=st.data.can_cost;
    if(st.view==='cust') return {head:['고객','출고 건수','품목 수','수량','마지막 출고'].concat(c?['원가']:[]),
      rows:group(function(x){return x.customer_id||x.customer_name;},function(x){return x.customer_name;}).sort(function(a,b){return b.qty-a.qty;}).map(function(g){return [g.label,g.orders.size,g.codes.size,g.qty,g.last].concat(c?[g]:[]);})};
    if(st.view==='prod') return {head:['품목','고객 수','출고 건수','수량','마지막 출고'].concat(c?['원가']:[]),
      rows:group(function(x){return x.code;},function(x){return x.code+' · '+x.product_name;}).sort(function(a,b){return b.qty-a.qty;}).map(function(g){return [g.label,g.custs.size,g.orders.size,g.qty,g.last].concat(c?[g]:[]);})};
    if(st.view==='month') return {head:['월','출고 건수','고객 수','수량'].concat(c?['원가']:[]),
      rows:group(function(x){return x.date.slice(0,7);},function(x){return x.date.slice(0,7);}).sort(function(a,b){return a.label<b.label?1:-1;}).map(function(g){return [g.label,g.orders.size,g.custs.size,g.qty].concat(c?[g]:[]);})};
    return {head:['출고일','견적번호','고객','품목','수량','구분','처리자'].concat(c?['원가']:[]),
      rows:st.data.items.map(function(x){return [x.date,x.quote_no||'—',x.customer_name,x.code+' · '+x.product_name,x.qty,(x.cancelled?'취소됨 — '+(x.reverse_reason||''):KIND[x.kind]||x.kind),x.by_name||'—'].concat(c?[{cost:x.cost==null?0:x.cost,noCost:x.cost==null?1:0}]:[]);}),
      off:st.data.items.map(function(x){return x.cancelled;})};
  }
  function cell(v){ if(v&&typeof v==='object') return '<td class="r">'+costCell(v)+'</td>'; return typeof v==='number'?'<td class="r">'+nq(v)+'</td>':'<td>'+esc(v)+'</td>'; }
  function render(){
    ['cust','prod','month','list','legacy'].forEach(function(k){ var b=$('pmT_'+k); if(b) b.classList.toggle('on',st.view===k); });
    $('pmBar').style.display=st.view==='legacy'?'none':'flex';
    if(st.view==='legacy') return loadLegacy();
    if(!st.data) return;
    var L=live(), q=L.reduce(function(a,x){return a+x.qty;},0), v=views();
    var h='<div class="hint" style="margin:4px 0 8px">수량 합계 <b>'+nq(q)+'</b>개 · 취소한 출고는 합계에서 뺐습니다. 일반 매출에 0원으로 함께 나간 PRO 품목도 포함합니다.'
      +(st.data.capped?' <b style="color:var(--expense)">5,000줄이 넘어 최근 내역만 보입니다 — 기간을 줄이세요.</b>':'')+'</div>';
    if(!v.rows.length) h+='<div class="hint" style="padding:18px 0">이 기간의 판촉물 출고가 없습니다.</div>';
    else h+='<div style="overflow:auto;max-height:52vh;border:1px solid var(--line);border-radius:10px"><table style="width:100%"><thead><tr>'
      +v.head.map(function(t){return '<th'+(/수$|수량|원가/.test(t)?' class="r"':'')+'>'+t+'</th>';}).join('')+'</tr></thead><tbody>'
      +v.rows.map(function(r,i){return '<tr'+(v.off&&v.off[i]?' style="opacity:.5;text-decoration:line-through"':'')+'>'+r.map(cell).join('')+'</tr>';}).join('')+'</tbody></table></div>';
    $('pmBody').innerHTML=h;
  }
  async function loadData(){
    var n=++st.busy; st.from=$('pmFrom').value; st.to=$('pmTo').value; st.data=null;
    $('pmBody').innerHTML='<div class="hint">불러오는 중…</div>';
    try{ var d=await call('GET','/api/promo-issues?from='+encodeURIComponent(st.from)+'&to='+encodeURIComponent(st.to)); if(n!==st.busy) return; st.data=d; render(); }
    catch(e){ if(n===st.busy) $('pmBody').innerHTML='<div class="msg err" style="display:block">'+esc(e.message)+'</div>'; }
  }
  function excel(){
    if(!st.data) return;
    if(typeof XLSX==='undefined'){ alert('엑셀 라이브러리를 불러오지 못했습니다. 새로고침 후 다시 시도하세요.'); return; }
    var wb=XLSX.utils.book_new(), keep=st.view;
    [['cust','고객별'],['prod','품목별'],['month','월별'],['list','내역']].forEach(function(t){
      st.view=t[0]; var v=views();
      var rows=[v.head].concat(v.rows.map(function(r){return r.map(function(x){return x&&typeof x==='object'?(x.noCost&&!x.cost?'':Math.round(x.cost*100)/100):x;});}));
      var ws=XLSX.utils.aoa_to_sheet(rows); ws['!cols']=v.head.map(function(h){return {wch:/고객$|^품목$|구분/.test(h)?34:14};});
      XLSX.utils.book_append_sheet(wb,ws,t[1]);
    });
    st.view=keep;
    XLSX.writeFile(wb,'판촉물_출고_'+(st.from||'')+'_'+(st.to||'')+'.xlsx');
  }
  // ── 과거 정리(디렉터) ──
  async function loadLegacy(){
    var n=++st.busy;
    $('pmBody').innerHTML='<div class="hint">불러오는 중…</div>';
    try{
      var d=await call('GET','/api/promo-issues/legacy'); if(n!==st.busy) return;
      var h='<div class="hint" style="margin:4px 0 8px;line-height:1.6">총액이 0원이고 PRO 품목만 있는 매출입니다. 옮기면 인보이스와 0원 입금예정이 지워지고 판촉 출고로 기록됩니다. <b>재고 수량은 바뀌지 않습니다.</b> 한 건씩 확인하고 옮기세요. 옮긴 뒤에는 매출로 되돌릴 수 없습니다.</div>';
      if(!d.items.length) h+='<div class="hint" style="padding:18px 0">정리할 매출이 없습니다.</div>';
      else h+='<div style="overflow:auto;max-height:52vh;border:1px solid var(--line);border-radius:10px"><table style="width:100%"><thead><tr><th>매출일</th><th>인보이스</th><th>견적</th><th>고객</th><th>품목</th><th></th></tr></thead><tbody>'
        +d.items.map(function(x){return '<tr><td>'+esc(x.date)+'</td><td>#'+x.invoice_id+(x.sat_no?'<br><span class="hint">'+esc(x.sat_no)+'</span>':'')+'</td><td>'+esc(x.quote_no||'(견적 없음)')+'</td><td>'+esc(x.customer_name)+'</td><td>'+esc(x.lines)+'</td><td>'
          +(x.movable?'<button type="button" class="btn sm" data-move="'+x.invoice_id+'">판촉 출고로 옮기기</button>':'<span class="hint" style="color:#9a6512">'+esc(x.reason)+'</span>')+'</td></tr>';}).join('')+'</tbody></table></div>';
      $('pmBody').innerHTML=h;
    }catch(e){ if(n===st.busy) $('pmBody').innerHTML='<div class="msg err" style="display:block">'+esc(e.message)+'</div>'; }
  }
  async function move(b){
    var id=b.getAttribute('data-move');
    if(!confirm('인보이스 #'+id+' 을(를) 판촉 출고로 옮길까요? 매출 내역에서 사라지고, 매출로 되돌릴 수 없습니다.')) return;
    b.disabled=true;
    try{ await call('POST','/api/promo-issues/legacy/'+id+'/move',{}); st.data=null; await loadLegacy(); try{ load(); }catch(_){} }
    catch(e){ alert('옮기지 못했습니다: '+e.message); b.disabled=false; }
  }
  function build(){
    if($('pmModal')) return;
    var w=document.createElement('div'); w.id='pmModal';
    w.style.cssText='display:none;position:fixed;inset:0;background:rgba(20,30,26,.45);z-index:100;align-items:flex-start;justify-content:center;padding:40px 16px;overflow:auto';
    var tab=function(k,t){ return '<button type="button" class="chip" id="pmT_'+k+'" data-view="'+k+'">'+t+'</button>'; };
    w.innerHTML='<div role="dialog" aria-modal="true" aria-labelledby="pmTitle" style="background:#fff;border-radius:14px;max-width:940px;width:100%;box-shadow:0 12px 40px rgba(0,0,0,.3)">'
      +'<div style="display:flex;align-items:center;gap:10px;padding:14px 18px;border-bottom:1px solid var(--line)"><span id="pmTitle" style="font-size:15px;font-weight:800;color:var(--brand)">🎁 판촉물 출고 내역</span><button type="button" class="btn ghost sm" id="pmClose" style="margin-left:auto;white-space:nowrap;flex:none">닫기 ✕</button></div>'
      +'<div style="padding:14px 18px"><div class="chips" style="margin:0 0 10px">'+tab('cust','고객별')+tab('prod','품목별')+tab('month','월별')+tab('list','건별 내역')+(isDirector?tab('legacy','과거 0원 매출 정리'):'')+'</div>'
      +'<div id="pmBar" style="display:flex;gap:10px;flex-wrap:wrap;align-items:flex-end;margin-bottom:6px"><div><label for="pmFrom">시작일</label><input id="pmFrom" type="date"></div><div><label for="pmTo">종료일</label><input id="pmTo" type="date"></div><button type="button" class="btn sm" id="pmGo">조회</button><button type="button" class="btn ghost sm" id="pmXls">📥 엑셀</button></div>'
      +'<div id="pmBody"></div></div></div>';
    document.body.appendChild(w);
    $('pmTo').value=today(); $('pmFrom').value=today().slice(0,4)+'-01-01';
    $('pmClose').addEventListener('click',close);
    w.addEventListener('click',function(e){ if(e.target===w) close(); var v=e.target.closest&&e.target.closest('[data-view]'); if(v){ st.view=v.getAttribute('data-view'); if(st.view!=='legacy'&&!st.data) loadData(); render(); }
      var m=e.target.closest&&e.target.closest('[data-move]'); if(m) move(m); });
    $('pmGo').addEventListener('click',loadData); $('pmXls').addEventListener('click',excel);
    document.addEventListener('keydown',function(e){ if(e.key==='Escape'&&w.style.display==='flex') close(); });
  }
  function open(){ build(); $('pmModal').style.display='flex'; if(st.view==='legacy') render(); else { render(); loadData(); } }
  function close(){ $('pmModal').style.display='none'; }
  window.RefPromo={open:open};
  // 로그인이 끝난 뒤 「새 견적」 버튼 옆에 붙인다
  var tries=0, iv=setInterval(function(){
    tries++; var app=$('app');
    if(app&&!app.classList.contains('hidden')){
      clearInterval(iv); if($('pmOpen')) return;
      var a=document.querySelector('a[href="refatrix-quote.html"]'); if(!a||!a.parentNode) return;
      var b=document.createElement('button'); b.type='button'; b.id='pmOpen'; b.className='btn ghost'; b.style.marginRight='8px'; b.textContent='🎁 판촉물 출고 내역';
      b.addEventListener('click',open); a.parentNode.insertBefore(b,a);
    } else if(tries>600) clearInterval(iv);
  },100);
})();
