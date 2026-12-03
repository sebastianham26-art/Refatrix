import * as H from '../src/hr.js';
import assert from 'node:assert/strict';
let c=0; const t=(name,fn)=>{fn();c++;};
t('vac', ()=>{ assert.deepEqual([0,1,2,3,4,5,6,10,11,15,16].map(H.vacationDaysForYear),[0,12,14,16,18,20,22,22,24,24,26]); });
t('anniv', ()=>{ assert.equal(H.anniversary('2024-02-29',1),'2025-02-28'); assert.equal(H.serviceYears('2023-04-17','2026-11-30'),3); assert.equal(H.serviceYears('2023-04-17','2026-04-16'),2); });
t('week', ()=>{ assert.deepEqual(H.weekOf('2026-11-30',1),{start:'2026-11-30',end:'2026-12-06'}); assert.deepEqual(H.weekOf('2026-11-29',1),{start:'2026-11-23',end:'2026-11-29'}); assert.equal(H.isoDow('2026-11-29'),7); });
t('balance', ()=>{
  const b=H.vacationBalance({hire_date:'2023-04-17'},[{leave_type:'vacaciones',start_date:'2025-05-01',days:5,phase:'approved'},{leave_type:'vacaciones',start_date:'2026-12-01',days:2,phase:'pending'}],'2026-11-30');
  assert.equal(b.granted,12+14+16); assert.equal(b.balance,37); assert.equal(b.available,35); assert.equal(b.next_grant.date,'2027-04-17'); assert.equal(b.next_grant.days,18);
  const b2=H.vacationBalance({hire_date:'2020-01-10',vac_base_date:'2026-11-01',vac_base_days:7},[{leave_type:'vacaciones',start_date:'2025-05-01',days:5,phase:'approved'}],'2027-02-01');
  assert.equal(b2.balance,7+22); });
const sch={1:['08:30','17:30'],2:['08:30','17:30'],3:['08:30','17:30'],4:['08:30','17:30'],5:['08:30','17:30']};
const set={late_grace_min:10,prima_vac_pct:25,hours_per_day:8,week_hours:56,ot_min_minutes:60};
const emp={hire_date:'2020-01-01'};
t('leaveDays', ()=>{ assert.equal(H.leaveWorkdays('2026-11-13','2026-11-17',sch,new Set(['2026-11-16'])),2); });
t('evaluate', ()=>{
  const e=(date,p,extra={})=>H.evaluateDay({date,emp,schedule:sch,settings:set,holidays:new Set(['2026-11-16']),punches:p,...extra});
  let r=e('2026-11-17',['08:52:10','17:31:00']); assert.equal(r.status,'present'); assert.equal(r.late_min,22);
  r=e('2026-11-17',['08:39:00','19:45:00']); assert.equal(r.late_min,0); assert.equal(r.ot_min,135);
  r=e('2026-11-17',[]); assert.equal(r.status,'absent');
  r=e('2026-11-17',['17:40']); assert.equal(r.status,'incomplete'); assert.equal(r.out,'17:40'); assert.equal(r.in,null);
  r=e('2026-11-16',[]); assert.equal(r.status,'holiday');
  r=e('2026-11-21',['09:00','12:00']); assert.equal(r.status,'rest'); assert.equal(r.worked_off,true);
  r=e('2026-11-17',[],{leave:'vacaciones'}); assert.equal(r.status,'vacation');
  r=e('2026-11-17',[],{override:{kind:'times',in_time:'08:30',out_time:'17:30'}}); assert.equal(r.status,'present');
  r=e('2026-11-17',['08:30'],{override:{kind:'times',out_time:'17:35'}}); assert.equal(r.status,'present'); assert.equal(r.out,'17:35');
  r=H.evaluateDay({date:'2026-11-17',emp:{hire_date:'2026-11-18'},schedule:sch,settings:set,holidays:new Set(),punches:[]}); assert.equal(r.status,'na');
  r=H.evaluateDay({date:'2026-11-17',emp:{hire_date:'2020-01-01',attendance_exempt:true},schedule:sch,settings:set,holidays:new Set(),punches:[]}); assert.equal(r.status,'present');
});
t('calcWeek', ()=>{
  const mk=(ss,rate=450,ot=[])=>ss.map((s,i)=>({status:s,rate,late_min:0,ot_min:ot[i]||0}));
  let r=H.calcWeek(mk(['present','present','present','present','present','rest','rest']),set,5,{});
  assert.equal(r.base_pay,3150); assert.equal(r.gross,3150); assert.equal(r.net,3150);
  r=H.calcWeek(mk(['present','absent','present','present','present','rest','rest']),set,5,{isr:100,imss:50});
  assert.equal(r.absence_ded,540); assert.equal(r.gross,2610); assert.equal(r.net,2460);
  r=H.calcWeek(mk(['present','present','present','present','present','rest','rest'],400,[600,0,0,0,180]),set,5,{});
  // 10h + 3h = 13h : 9h ×2, 4h ×3 at 50/h
  assert.equal(r.ot_auto_hours,13); assert.equal(r.ot_pay,9*100+4*150);
  r=H.calcWeek(mk(['vacation','vacation','present','present','present','rest','rest']),set,5,{});
  assert.equal(r.prima_vac,225); assert.equal(r.gross,3375);
  r=H.calcWeek(mk(['na','na','present','present','present','rest','rest']),set,5,{});
  assert.equal(r.base_pay,2250); assert.equal(r.days_employed,5);
  r=H.calcWeek(mk(['present','present','present','present','present','rest','rest'],400,[120]),set,5,{ot_manual:true,ot_hours:3});
  assert.equal(r.ot_hours,3); assert.equal(r.ot_pay,300);
});
t('punch', ()=>{
  assert.deepEqual(H.normPunch('7','27/11/2026','8:05'),{emp_no:'7',ts:'2026-11-27 08:05:00'});
  assert.deepEqual(H.normPunch('7.0','2026/11/27 05:31 p. m.',null),{emp_no:'7',ts:'2026-11-27 17:31:00'});
  assert.equal(H.normPunch('7','31/02/2026','08:00'),null);
  assert.deepEqual(H.normPunch(12,'2026-11-27T08:01:02',''),{emp_no:'12',ts:'2026-11-27 08:01:02'});
});
t('schedule', ()=>{ assert.equal(H.parseSchedule({8:['08:00','09:00']}),null); assert.equal(H.parseSchedule({1:['09:00','08:00']}),null); assert.deepEqual(H.parseSchedule('{"6":["09:00","14:00"]}'),{6:['09:00','14:00']}); });
t('rfc', ()=>{ assert.ok(H.RFC_RE.test(H.normRfc('hema-900101-ab1'))); });
t('phase', ()=>{ assert.equal(H.leavePhase(H.docPhase({status:'approved',exec_status:'done'}),false),'approved'); assert.equal(H.leavePhase(H.docPhase({status:'rejected'}),false),'void'); assert.equal(H.leavePhase('draft',true),'void'); });
console.log('unit ok', c);
