// ADMS(ZKTeco PUSH) 수신 — 지문인식기(MB160 등)가 출퇴근 기록을 직접 보낸다.
// 기기 → Railway TCP Proxy(평문 HTTP) → 이 라우트 → hr_punches(source='device')
// 허용 기기·사번 매칭: src/admsDevices.json (+ 선택: 환경변수 ADMS_SN 쉼표 구분)
import { readFileSync } from 'node:fs';
import { query } from '../db.js';
import { normPunch } from '../hr.js';

let CFG = { devices: [], employees: [] };
try { CFG = JSON.parse(readFileSync(new URL('../admsDevices.json', import.meta.url), 'utf8')); } catch { /* 파일 없음 → 환경변수만 */ }
const DEVICES = new Map((CFG.devices || []).map((d) => [String(d.serial_number).trim(), d]));
for (const sn of (process.env.ADMS_SN || '').split(',').map((s) => s.trim()).filter(Boolean)) if (!DEVICES.has(sn)) DEVICES.set(sn, { serial_number: sn });
// 기기 User ID → ERP 사번 (비어 있으면 기기 번호 = 사번)
const EMP_MAP = new Map((CFG.employees || []).filter((e) => e.device_user_id && e.erp_emp_no).map((e) => [String(e.device_user_id).trim(), String(e.erp_emp_no).trim()]));

export default async function admsRoutes(app) {
  // 기기는 text/plain 등 임의 Content-Type으로 보낸다 — 이 플러그인 안에서만 문자열로 받음
  app.addContentTypeParser('*', { parseAs: 'string' }, (req, body, done) => done(null, body));

  // 0350 안전장치: 배포 전 마이그레이션이 돌지 않았어도 상태 칸을 보장(이미 있으면 아무 일 없음)
  try {
    await query(`ALTER TABLE hr_punches ADD COLUMN IF NOT EXISTS punch_state SMALLINT`);
    await query(`ALTER TABLE hr_punches ADD COLUMN IF NOT EXISTS note TEXT`);   // 0351 외출 사유
    // 0352 외출 구분·외출신청·급여 외출 공제 — 배포 마이그레이션이 안 돌아도 보장(모두 IF NOT EXISTS)
    await query(readFileSync(new URL('../../migrations/0352_hr_outing.sql', import.meta.url), 'utf8'));
    await query(readFileSync(new URL('../../migrations/0353_hr_approval_decision.sql', import.meta.url), 'utf8'));
    // 이 기기는 외출·복귀 키가 4·5로 들어온다 → 2·3으로 통일(연장근무 키는 쓰지 않음)
    await query(`UPDATE hr_punches SET punch_state = punch_state - 2 WHERE source='device' AND punch_state IN (4,5)`);
  } catch (e) { app.log.error(e, 'ADMS: punch_state column check failed'); }

  const guard = (req, reply) => {
    const sn = String(req.query.SN || '');
    if (!DEVICES.has(sn)) {
      req.log.warn({ sn, ip: req.ip }, 'ADMS denied');
      reply.code(403).type('text/plain').send('DENY');
      return null;
    }
    reply.type('text/plain');
    return sn;
  };

  // ① 접속 인사(핸드셰이크)
  app.get('/iclock/cdata', async (req, reply) => {
    const sn = guard(req, reply); if (!sn) return reply;
    req.log.info({ sn, device: DEVICES.get(sn), q: req.query }, 'ADMS handshake');
    return [
      `GET OPTION FROM: ${sn}`,
      'ATTLOGStamp=None', 'OPERLOGStamp=9999', 'ATTPHOTOStamp=None',
      'ErrorDelay=30', 'Delay=10', 'TransTimes=00:00;14:05', 'TransInterval=1',
      'TransFlag=TransData AttLog', 'TimeZone=-6', 'Realtime=1', 'Encrypt=None',
    ].join('\n');
  });

  // ② 출퇴근 기록 수신 — 한 줄: PIN \t YYYY-MM-DD HH:MM:SS \t 상태 \t 인증방식 ...
  app.post('/iclock/cdata', async (req, reply) => {
    const sn = guard(req, reply); if (!sn) return reply;
    if (req.query.table !== 'ATTLOG') return 'OK';
    const lines = String(req.body || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    let ins = 0, bad = 0;
    for (const line of lines) {
      const [pin, dt, st] = line.split('\t');
      const p = normPunch(EMP_MAP.get(String(pin || '').trim()) || pin, dt, null);   // 기기 시각(멕시코 현지) 그대로
      if (!p) { bad++; continue; }
      let state = /^[0-5]$/.test(String(st || '').trim()) ? Number(st) : null;   // 0출근 1퇴근 2외출 3복귀
      if (state === 4) state = 2;        // 기기 키 4 → 외출(2)
      else if (state === 5) state = 3;   // 기기 키 5 → 복귀(3)
      const r = await query(
        `INSERT INTO hr_punches (emp_no, punched_at, source, punch_state) VALUES ($1,$2,'device',$3)
         ON CONFLICT (emp_no, punched_at) DO UPDATE SET punch_state = COALESCE(EXCLUDED.punch_state, hr_punches.punch_state)`,
        [p.emp_no, p.ts, state]);
      ins += r.rowCount || 0;
    }
    req.log.info({ sn, site: DEVICES.get(sn).site, lines: lines.length, inserted: ins, bad }, 'ADMS ATTLOG');
    return `OK: ${lines.length}`;
  });

  // ③ 명령 확인 — 보낼 명령 없음
  app.get('/iclock/getrequest', async (req, reply) => { if (!guard(req, reply)) return reply; return 'OK'; });
  app.post('/iclock/devicecmd', async (req, reply) => { if (!guard(req, reply)) return reply; return 'OK'; });
}
