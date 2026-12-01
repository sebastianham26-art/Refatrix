/* refatrix-dict.js — 화면 번역 사전(한국어 → 스페인어) 실시간 적용 + 번역할 문구 모으기 (build d20261201a)
   refatrix-nav.js 가 자동으로 불러온다(HTML 개별 수정 불필요).

   ① 모으기 — 누가 어떤 화면을 열든, 사전에 없는 한국어 문구를 하루 1번 서버에 보낸다(/api/i18n/collect).
              디렉터는 「관리 › 화면 번역」에서 그 문구에 스페인어를 적는다.
   ② 바꾸기 — 화면 언어가 스페인어(🌐 ES)인 사람에게는 사전에 있는 문구를 그 자리에서 스페인어로 바꿔 보여 준다.
              새로 그려지는 표·팝업도 따라 바뀐다(MutationObserver). 사전은 90초마다 새 번역이 있는지 확인한다.
              사전에 아직 없는 문구는 한국어 그대로 → 크롬 자동번역이 나머지를 옮긴다.

   키 규칙(서버 uiI18nRoutes.js 와 같음)
     · 공백 정리 · 숫자 묶음 → {0} {1} …  (「총 12건」 = 「총 {0}건」 한 줄)
     · 굵게/작게 등 글자 꾸밈이 섞인 한 문장 → 「고객을 [1]선택[/1]하면」 처럼 한 덩어리로
     · 「한국어 (Español)」 로 병기된 드롭다운 항목은 한국어 부분만 키로 쓰고, 번역이 없으면 괄호 안 스페인어를 쓴다 */
(function(){
  if(window.__rfxDictLoaded) return; window.__rfxDictLoaded=true;
  var BUILD='d20261201a';
  var HANGUL=/[가-힣ㄱ-ㆎ]/;
  var NUM=/\d+(?:[.,:\/\-]\d+)*/g;
  var INLINE={B:1,STRONG:1,I:1,EM:1,SMALL:1,U:1,MARK:1,CODE:1,SPAN:1,A:1,SUB:1,SUP:1,LABEL:1,FONT:1};
  var SKIP_TAG={SCRIPT:1,STYLE:1,TEXTAREA:1,NOSCRIPT:1,TEMPLATE:1,CANVAS:1,svg:1,SVG:1,IFRAME:1};
  var SKIP_SEL='#rnav,#rmtab,#rmdrawer,#rqdev,#rshome,#rschoose,[data-i18n-skip],[contenteditable=""],[contenteditable="true"],.notranslate,[translate="no"]';
  var ATTRS=['placeholder','title','aria-label'];
  var LANG_KEY='rfx_ui_lang', CACHE_KEY='rfx_i18n_es', SENT_KEY='rfx_i18n_sent';
  var DEF_API='https://refatrix-production.up.railway.app';

  function sess(){ try{ return JSON.parse(sessionStorage.getItem('refatrix_session')||localStorage.getItem('refatrix_session')||'null')||{}; }catch(e){ return {}; } }
  function api(){ var a=(sess().api||DEF_API); return String(a).replace(/\/+$/,''); }
  function lang(){
    try{ var L=localStorage.getItem(LANG_KEY); if(L==='es'||L==='ko') return L; }catch(e){}
    var u=sess().user||{}; return u.lang==='es'?'es':'ko';
  }
  var ES=(lang()==='es');
  var dict={}, ver='';
  try{ var c=JSON.parse(localStorage.getItem(CACHE_KEY)||'null'); if(c&&c.d){ dict=c.d; ver=c.v||''; } }catch(e){}

  // ── 키 만들기 ──
  function norm(s){ return String(s).replace(/\s+/g,' ').trim(); }
  function keyOf(raw, nums){ return norm(raw).replace(NUM, function(m){ nums.push(m); return '{'+(nums.length-1)+'}'; }); }
  function fill(t, nums){ return String(t).replace(/\{(\d+)\}/g, function(m,i){ return nums[+i]!=null?nums[+i]:m; }); }
  // 「한국어 (Español)」 병기 항목
  var DECO=/^(.*?[가-힣].*?)\s*\(([^()가-힣]*[A-Za-zÁÉÍÓÚÑáéíóúñ][^()가-힣]*)\)\s*$/;

  function skipped(el){
    for(var e=el; e && e.nodeType===1; e=e.parentNode){ if(SKIP_TAG[e.tagName]) return true; }
    try{ return !!(el.closest && el.closest(SKIP_SEL)); }catch(e){ return false; }
  }
  // 글자 꾸밈이 섞인 한 문장(블록 안이 글자 + 꾸밈 태그(자식 없음)뿐)
  function isUnit(el){
    if(!el || el.nodeType!==1 || el.tagName==='OPTION' || SKIP_TAG[el.tagName]) return false;
    var hasInline=false, hasText=false, n=0;
    for(var c=el.firstChild; c; c=c.nextSibling){
      if(c.nodeType===3){ if(c.nodeValue.trim()) hasText=true; }
      else if(c.nodeType===1){ if(!INLINE[c.tagName] || c.children.length || c.querySelector && c.querySelector('input,select,button,img')) return false; hasInline=true; if(++n>9) return false; }
      else if(c.nodeType!==8) return false;
    }
    return hasInline && hasText && HANGUL.test(el.textContent||'') && (el.textContent||'').length<=500;
  }
  function unitKey(el, nums){
    var parts=[], i=0;
    for(var c=el.firstChild; c; c=c.nextSibling){
      if(c.nodeType===3) parts.push(String(c.nodeValue).replace(NUM,function(m){ nums.push(m); return '{'+(nums.length-1)+'}'; }));
      else if(c.nodeType===1){ i++; parts.push('['+i+']'+String(c.textContent).replace(NUM,function(m){ nums.push(m); return '{'+(nums.length-1)+'}'; })+'[/'+i+']'); }
    }
    return norm(parts.join(''));
  }
  function applyUnit(el, tpl, nums){
    var kids=[]; for(var c=el.firstChild; c; c=c.nextSibling){ if(c.nodeType===1) kids.push(c); }
    var frag=document.createDocumentFragment(), re=/\[(\d+)\]([\s\S]*?)\[\/\1\]/g, last=0, m;
    while((m=re.exec(tpl))){
      if(m.index>last) frag.appendChild(document.createTextNode(fill(tpl.slice(last,m.index),nums)));
      var k=kids[+m[1]-1];
      if(k){ k.textContent=fill(m[2],nums); frag.appendChild(k); }
      else frag.appendChild(document.createTextNode(fill(m[2],nums)));
      last=re.lastIndex;
    }
    if(last<tpl.length) frag.appendChild(document.createTextNode(fill(tpl.slice(last),nums)));
    while(el.firstChild) el.removeChild(el.firstChild);
    el.appendChild(frag);
  }

  // ── 모으기(서버로) ──
  var want={}, wantN=0, flushT=null;
  function today(){ var d=new Date(); return d.getFullYear()+'-'+(d.getMonth()+1)+'-'+d.getDate(); }
  function hash(s){ var h=5381; for(var i=0;i<s.length;i++){ h=((h<<5)+h+s.charCodeAt(i))|0; } return (h>>>0).toString(36)+s.length.toString(36); }
  var sent=null;
  function sentMap(){
    if(sent) return sent;
    try{ sent=JSON.parse(localStorage.getItem(SENT_KEY)||'null'); }catch(e){ sent=null; }
    if(!sent||sent.day!==today()) sent={day:today(),h:{}};
    return sent;
  }
  function need(key){
    if(!key || key.length>500 || !HANGUL.test(key) || dict[key]!=null || want[key]) return;
    var hk=hash(key), s=sentMap(); if(s.h[hk]) return;
    want[key]=1; wantN++;
    clearTimeout(flushT); flushT=setTimeout(flush, wantN>=150?300:4000);
  }
  function screen(){
    var f=(location.pathname.split('/').pop()||'').replace(/\.html?$/i,'');
    var tab=''; try{ tab=new URLSearchParams(location.hash.slice(1)).get('tab')||''; }catch(e){}
    return f+(tab?'#'+tab:'');
  }
  function flush(keep){
    var s=sess(); if(!s.token){ return; }
    var keys=Object.keys(want); if(!keys.length) return;
    keys.forEach(function(k){ if(dict[k]!=null) delete want[k]; });   // 그사이 사전이 도착해 번역이 생긴 문구는 빼고
    keys=Object.keys(want); if(!keys.length){ wantN=0; return; }
    var batch=keys.slice(0,200);
    batch.forEach(function(k){ delete want[k]; }); wantN=Object.keys(want).length;
    var m=sentMap(); batch.forEach(function(k){ m.h[hash(k)]=1; });
    try{ localStorage.setItem(SENT_KEY, JSON.stringify(m)); }catch(e){ sent={day:today(),h:{}}; }
    try{
      fetch(api()+'/api/i18n/collect',{method:'POST',keepalive:!!keep,headers:{'Content-Type':'application/json','Authorization':'Bearer '+s.token},
        body:JSON.stringify({screen:screen(),items:batch})}).catch(function(){});
    }catch(e){}
    if(wantN) flushT=setTimeout(flush, 1500);
  }
  window.addEventListener('pagehide', function(){ flush(true); });

  // ── 바꾸기 ──
  var doneUnits=null;
  function doUnit(el){
    if(doneUnits){ if(doneUnits.has(el)) return; doneUnits.add(el); }
    var nums=[], k=unitKey(el,nums), t=dict[k];
    if(t!=null){ if(ES) applyUnit(el,t,nums); }
    else need(k);
  }
  function doText(node){
    var v=node.nodeValue; if(!v || !HANGUL.test(v)) return;
    var p=node.parentNode; if(!p || p.nodeType!==1 || skipped(p)) return;
    if(isUnit(p)){ doUnit(p); return; }
    var lead=v.match(/^\s*/)[0], trail=v.match(/\s*$/)[0];
    var body=v, deco=null;
    if(p.tagName==='OPTION'){ var dm=norm(v).match(DECO); if(dm){ body=dm[1]; deco=dm[2]; } }
    var nums=[], k=keyOf(body,nums), t=dict[k];
    if(t!=null){ if(ES) node.nodeValue=lead+fill(t,nums)+trail; }
    else { need(k); if(ES && deco) node.nodeValue=lead+deco.trim()+trail; }
  }
  function doAttrs(el){
    for(var i=0;i<ATTRS.length;i++){
      var a=ATTRS[i], v=el.getAttribute(a); if(!v || !HANGUL.test(v)) continue;
      var nums=[], k=keyOf(v,nums), t=dict[k];
      if(t!=null){ if(ES) el.setAttribute(a, fill(t,nums)); } else need(k);
    }
    if(el.tagName==='INPUT' && /^(button|submit|reset)$/i.test(el.type) && HANGUL.test(el.value||'')){
      var n2=[], k2=keyOf(el.value,n2), t2=dict[k2]; if(t2!=null){ if(ES) el.value=fill(t2,n2); } else need(k2);
    }
  }
  function scan(root){
    if(!root) return;
    if(root.nodeType===3){ doText(root); return; }
    if(root.nodeType!==1 && root.nodeType!==9 && root.nodeType!==11) return;
    if(root.nodeType===1 && skipped(root)) return;
    var own=!doneUnits; if(own) doneUnits=new Set();
    try{
      if(root.nodeType===1) doAttrs(root);
      var tw=document.createTreeWalker(root, 5 /* ELEMENT|TEXT */, { acceptNode:function(n){
        if(n.nodeType===1){ if(SKIP_TAG[n.tagName]) return 2; try{ if(n.matches(SKIP_SEL)) return 2; }catch(e){} }
        return 1; } });
      var list=[], n;
      while((n=tw.nextNode())) list.push(n);
      for(var i=0;i<list.length;i++){ var x=list[i]; if(x.nodeType===3) doText(x); else doAttrs(x); }
    } finally { if(own) doneUnits=null; }
  }
  var mo=null;
  function observe(){
    if(mo || !window.MutationObserver || !document.body) return;
    mo=new MutationObserver(function(recs){
      doneUnits=new Set();
      try{
        for(var i=0;i<recs.length;i++){
          var r=recs[i];
          if(r.type==='childList'){ for(var j=0;j<r.addedNodes.length;j++) scan(r.addedNodes[j]); }
          else if(r.type==='characterData') doText(r.target);
          else if(r.type==='attributes' && r.target.nodeType===1 && !skipped(r.target)) doAttrs(r.target);
        }
      } finally { doneUnits=null; }
    });
    mo.observe(document.body,{childList:true,subtree:true,characterData:true,attributes:true,attributeFilter:ATTRS});
  }

  // ── 사전 받기 · 90초마다 새 번역 확인 ──
  var lastCheck=0;
  function refresh(force){
    if(!force && document.visibilityState==='hidden') return;
    lastCheck=Date.now();
    fetch(api()+'/api/i18n/dict'+(ver&&!force?'?v='+encodeURIComponent(ver):''),{cache:'no-store'})
      .then(function(r){ return r.ok?r.json():null; })
      .then(function(j){
        if(!j || j.same || !j.dict) return;
        var changed=(j.v!==ver); dict=j.dict; ver=j.v||'';
        try{ localStorage.setItem(CACHE_KEY, JSON.stringify({v:ver,d:dict})); }catch(e){}
        if(changed && ES && document.body) scan(document.body);
      }).catch(function(){});
  }
  setInterval(function(){ refresh(false); }, 90000);
  document.addEventListener('visibilitychange', function(){ if(document.visibilityState==='visible' && Date.now()-lastCheck>60000) refresh(false); });

  function start(){
    if(ES) document.documentElement.setAttribute('data-ui-lang','es');
    scan(document.body); observe(); refresh(false);
  }
  window.RfxDict={
    build:BUILD,
    lang:function(){ return ES?'es':'ko'; },
    setLang:function(l){ try{ localStorage.setItem(LANG_KEY, l==='es'?'es':'ko'); }catch(e){} location.reload(); },
    toggle:function(){ window.RfxDict.setLang(ES?'ko':'es'); },
    refresh:function(){ refresh(true); },
    size:function(){ return Object.keys(dict).length; },
    _key:function(s){ var n=[]; return keyOf(s,n); }
  };
  try{ console.log('[refatrix-dict] '+BUILD+' loaded · lang='+(ES?'es':'ko')+' · '+Object.keys(dict).length+' 문구'); }catch(e){}
  if(document.readyState==='loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
