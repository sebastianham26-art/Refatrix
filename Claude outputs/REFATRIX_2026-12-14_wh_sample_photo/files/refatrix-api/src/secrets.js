// 외부 서비스 API 키 보관소 — 키 1개 = service_secrets 의 1행.
//
//   지금까지 Anthropic·OpenAI·WhatsApp 키는 Railway 환경변수에만 있었다. 키가 바뀌면
//   콘솔에 들어가 값을 고치고 재배포해야 했고, 그 사이 AI 요약·전사·브리핑이 조용히 멎었다.
//   → 여기에 두면 디렉터가 화면에서 바꾸고, 재배포 없이 60초 안(저장 시 즉시)에 반영된다.
//
// ── 설계 3줄 ────────────────────────────────────────────────────────────────
//  1) **환경변수는 되돌아갈 자리로 남는다.** DB 행이 있으면 그 값이 이기고, 비면 기동 시점의
//     환경변수 값으로 되돌아간다. 마이그레이션 전에도 지금 동작이 그대로다.
//  2) **호출부는 하나도 고치지 않는다.** 로딩할 때 process.env 에 값을 심어 준다(hydrate).
//     기존 코드의 `process.env.ANTHROPIC_API_KEY` 가 그대로 새 값을 읽는다.
//  3) **비밀값은 암호화해서 넣는다.** AES-256-GCM · 열쇠는 환경변수 APP_SECRET_KEY 하나뿐이라
//     DB 백업이 유출돼도 키는 읽히지 않는다. 화면으로는 값이 절대 내려가지 않는다.
import { looksLikeApiKey } from './sttModel.js';
import crypto from 'node:crypto';
import { query } from './db.js';

import { pushDevReq } from './devReqPush.js';
import { callRpc as sampleTrkRpc, isKeyError as sampleTrkKeyErr } from './sampleTrack.js';   // 2026-12-11 · 창고 샘플 연동 키 연결 테스트   // 2026-11-09 · REFATRIX Platform 개발요청 전송 연결 테스트

// ── 등록부 ────────────────────────────────────────────────────────────────
//   uses 는 화면의 「어디에 쓰이나」 목록이다 — 키를 지웠을 때 무엇이 멎는지 미리 보여 준다.
export const SERVICES = [
  {
    key: 'anthropic',
    label: 'Anthropic (Claude)',
    desc: 'AI 요약·번역·초안 생성',
    console: 'https://console.anthropic.com/settings/keys',
    fields: [
      { name: 'ANTHROPIC_API_KEY', label: 'API 키', secret: true, required: true, hint: 'sk-ant- 로 시작하는 값' },
      { name: 'VISIT_AI_MODEL', label: '방문·상담 요약 모델', secret: false, hint: '비우면 claude-sonnet-4-5' },
      { name: 'WBR_DRAFT_MODEL', label: 'WBR 초안 모델', secret: false },
      { name: 'WBR_MBR_MODEL', label: 'MBR 요약 모델', secret: false },
      { name: 'DAILY_SUMMARY_MODEL', label: '일일요약 모델', secret: false },
      { name: 'AI_SCAN_MODEL', label: 'AI 스캔 모델', secret: false },
      { name: 'SURVEY_AI_MODEL', label: '고객 설문 판독 모델', secret: false, hint: '비우면 claude-sonnet-4-5' },
    ],
    uses: [
      '고객상담 — AI 요약 · 한국어 번역 · 기간 인사이트',
      '방문 녹음 — AI 요약 · 후속조치 자동 등록',
      'WBR 주간보고 초안 · MBR 월간 요약',
      '일일 요약(WhatsApp 발송본)',
      '아침 브리핑 AI · 전시회 분석',
      '고객 설문 분석 — 설문지 사진 판독 · 서술형 주제 요약',
    ],
  },
  {
    key: 'openai',
    label: 'OpenAI (Whisper)',
    desc: '녹음 음성 → 글자 전사',
    console: 'https://platform.openai.com/api-keys',
    fields: [
      { name: 'OPENAI_API_KEY', label: 'API 키', secret: true, required: true, hint: 'sk- 로 시작하는 값' },
      { name: 'VISIT_STT_MODEL', label: '전사 모델', secret: false, hint: '비우면 whisper-1' },
    ],
    uses: [
      '고객상담 미팅 녹음 전사',
      '방문 상담 녹음 전사',
    ],
  },
  {
    key: 'refatrixplatform',
    label: 'REFATRIX Platform (개발요청 전송)',
    desc: 'ERP 개발요청(미완료) → 플랫폼 SYD 카탈로그 0순위 「고객요청 개발필요」',
    console: 'https://supabase.com/dashboard',
    fields: [
      { name: 'REFATRIX_DEVREQ_KEY', label: '개발요청 전송 키', secret: true, required: true, hint: '플랫폼 운영자가 Supabase 에서 refatrix_devreq_event.sql 실행 → 결과 맨 끝 erp_devreq_key 열의 64자 값' },
    ],
    uses: [
      '개발요청 생성 · 수정 · 해제 시 플랫폼 목록 갱신(이벤트)',
      '매일 멕시코 04시 · 서버 기동 시 전체 동기화',
    ],
  },
  {
    key: 'refatrixsampletrk',
    label: 'REFATRIX Platform (창고 샘플 진행)',
    desc: '창고 📦 샘플 입고 · 포장 · 발송 → 플랫폼 샘플 진행(0383)',
    console: 'https://refatrix-platform.netlify.app/',
    fields: [
      { name: 'REFATRIX_SAMPLE_TRK_KEY', label: 'ERP 창고 연동 키', secret: true, required: true, hint: '플랫폼 샘플 진행(sample_track) › 🔑 ERP 창고 연동 › 키 발급 — 한 번만 보이는 값을 앞뒤 공백 없이' },
      { name: 'SAMPLE_TRK_PHOTO_FMT', label: '사진 형식', secret: false, hint: '비우면 obj — {name, mime, data(base64 본문)}. 플랫폼 요청서 [REFATRIX-WH-PHOTO] 기본값. 바꿀 일 없음' },
    ],
    uses: [
      '창고 화면 「📦 샘플 진행」 받을 샘플 목록',
      '입고 · 포장 · 발송 기록 전송(실패 시 3분마다 재시도)',
    ],
  },
  {
    key: 'metapage',
    label: 'Meta 페이지 (Messenger · Instagram 문의)',
    desc: '광고 문의 대화 가져오기(0270)',
    console: 'https://business.facebook.com/settings/system-users',
    fields: [
      { name: 'META_PAGE_TOKEN', label: '페이지 · 시스템 사용자 토큰', secret: true, required: true, hint: '권한: pages_show_list · pages_read_engagement · pages_manage_metadata · pages_messaging (+ Instagram: instagram_basic · instagram_manage_messages). 비우면 WhatsApp 영구 토큰으로 시도' },
      { name: 'META_PAGE_ID', label: '페이지 ID', secret: false, hint: '비우면 1338649012669713 (Business Suite 주소의 asset_id)' },
      { name: 'META_LEADS_DAYS', label: '첫 가져오기 기간(일)', secret: false, hint: '비우면 180' },
      { name: 'META_LEADS_AI_MODEL', label: '문의 분석 AI 모델', secret: false, hint: 'Anthropic 키로 대화를 읽어 고객 유형 · 지역 · 차종+연식 · 부품을 뽑는다. 비우면 claude-haiku-4-5-20251001' },
    ],
    uses: [
      '제품·마케팅 › Meta 광고 문의 — Messenger · Instagram · WhatsApp 대화 목록 · 지역 · 차종 · 부품 정리 · 엑셀(AI 분석은 Anthropic 키 사용)',
    ],
  },
  {
    key: 'fiscalapi',
    label: 'FiscalAPI (CFDI · SAT 인보이스)',
    desc: '판매 인보이스 · Nota de crédito · REP 타임브라도와 SAT 취소(0371)',
    console: 'https://test.fiscalapi.com/profile',
    fields: [
      { name: 'FISCALAPI_API_KEY', label: 'API Key', secret: true, required: true, hint: 'FiscalAPI 대시보드 Developers › Api Keys 에서 Refatrix 를 지정해 만든 키' },
      { name: 'FISCALAPI_TENANT', label: 'Tenant (TID)', secret: true, required: true, hint: '대시보드 프로필의 TID(Tenant ID)' },
      { name: 'FISCALAPI_ENV', label: '환경', secret: false, hint: 'test(기본 · SAT 신고 안 됨) 또는 live(운영). 키도 그 환경 것이어야 합니다' },
    ],
    uses: [
      '재무 › CFDI 발행 — 판매 인보이스(I) · Nota de crédito(E) · REP(P)',
      'SAT 취소 요청 · 상태 조회 · XML/PDF · 고객 메일 발송',
    ],
  },
  {
    key: 'banxico',
    label: 'Banxico (공식 환율 · SIE API)',
    desc: 'USD→MXN 환율을 Banxico 공식 환율(SF60653 · DOF 고시 「Para pagos」)로 받습니다. 비우면 시장 환율(open.er-api) 사용',
    console: 'https://www.banxico.org.mx/SieAPIRest/service/v1/token',
    fields: [
      { name: 'BANXICO_TOKEN', label: '조회 토큰', secret: true, required: true, hint: 'Banxico SIE API 「Token」 페이지에서 무료 발급(64자리)' },
    ],
    uses: [
      '재무 › 환율 — 오늘 환율 · 기간 추이 · USD 거래 MXN 환산',
      '거래 등록 · 전자결재 · 수입원가 — USD 금액의 MXN 자동 환산',
    ],
  },
  {
    key: 'smtp',
    label: '메일 발송 (SMTP · CFDI 인보이스)',
    desc: 'CFDI 인보이스 PDF·XML 을 고객에게 ERP 가 직접 보낼 때 쓰는 메일 서버(0372). 보내는 주소는 CFDI 발행 › 설정에서',
    console: '',
    fields: [
      { name: 'SMTP_HOST', label: 'SMTP 호스트', secret: false, required: true, hint: '예: smtp.gmail.com · smtp.office365.com · mail.refatrix.com.mx (메일 호스팅 안내 참고)' },
      { name: 'SMTP_PORT', label: '포트', secret: false, hint: '465(SSL) 또는 587(STARTTLS). 비우면 465' },
      { name: 'SMTP_SECURE', label: 'SSL', secret: false, hint: '비우면 포트 465 일 때만 SSL. 587 은 비워 두세요' },
      { name: 'SMTP_USER', label: '계정(메일 주소)', secret: false, required: true, hint: '예: facturacion@refatrix.com.mx' },
      { name: 'SMTP_PASS', label: '비밀번호', secret: true, required: true, hint: 'Gmail·Outlook 은 2단계 인증의 「앱 비밀번호」' },
    ],
    uses: [
      'CFDI 발행 — 발행 직후 자동 메일(설정 › 자동 발송) · 문서별 「메일」 재발송',
    ],
  },
  {
    key: 'whatsapp',
    label: 'WhatsApp Business Cloud (Meta)',
    desc: '자동 발송(브리핑 · 일일요약 · 오퍼시트)',
    console: 'https://business.facebook.com/',
    fields: [
      { name: 'WHATSAPP_TOKEN', label: '영구 토큰', secret: true, required: true, hint: 'Meta 앱 → 시스템 사용자 영구 토큰' },
      { name: 'WHATSAPP_PHONE_ID', label: '발신 전화번호 ID', secret: false, required: true, hint: '숫자 ID(전화번호가 아님)' },
      { name: 'WHATSAPP_API_VERSION', label: 'Graph API 버전', secret: false, hint: '비우면 v20.0' },
      { name: 'WHATSAPP_TEMPLATE', label: '기본 템플릿명', secret: false, hint: '24시간 창 밖 폴백용(본문 {{1}} 1개)' },
      { name: 'WHATSAPP_TEMPLATE_LANG', label: '템플릿 언어', secret: false, hint: '비우면 es_MX' },
      { name: 'OFFERSHEET_WA_TEMPLATE', label: '오퍼시트 템플릿명', secret: false },
      { name: 'DAILY_SUMMARY_WA_TO', label: '일일요약 수신 번호', secret: false, hint: '52 + 10자리' },
      { name: 'DAILY_SUMMARY_WA_TEMPLATE', label: '오늘 요약 템플릿명', secret: false, hint: '유틸리티 · Korean · 본문 변수 5개({{1}} 날짜 {{2}} 팀 업무 {{3}} 나의 기록 {{4}} ERP 기록 {{5}} 챙길 일) + 빠른 답장 「전체 보기」 — 24시간 창 밖에서도 요약이 감. 비우면 daily_summary_ko' },
      { name: 'DAILY_SUMMARY_WA_TEMPLATE_LANG', label: '오늘 요약 템플릿 언어', secret: false, hint: 'Meta 에서 승인받은 언어 코드 — Korean = ko. 비우면 ko' },
      { name: 'PROMO_CONSENT_TEMPLATE', label: '마케팅 동의 요청 템플릿명', secret: false, hint: '마케팅 · 버튼 「Sí, quiero」「No, gracias」 · 비우면 promo_consentimiento' },
      { name: 'PROMO_IMAGE_TEMPLATE', label: '마케팅 이미지 템플릿명', secret: false, hint: '마케팅 · 헤더 이미지 + 본문 {{1}} · 비우면 promo_imagen' },
      { name: 'PROMO_WA_DAILY_CAP', label: '마케팅 하루 발송 상한', secret: false, hint: '동의 요청 + 정기 발송 합계. 비우면 150 (Meta 한도 250을 내부 알림과 함께 씀)' },
      { name: 'QUOTE_WA_TEMPLATE', label: '신규견적 알림 템플릿명', secret: false, hint: '본문 {{1}} 1개 유틸리티 템플릿 — 24시간 창 밖 수신자용. 비우면 nueva_cotizacion' },
      { name: 'QUOTE_WA_DETAIL_TEMPLATE', label: '신규견적 상세 템플릿명', secret: false, hint: '헤더 이미지 + 여러 줄 본문(변수 16개) 유틸리티 템플릿 — 창 밖에서도 상세가 감. 비우면 cotizacion_detalle · 「-」 = 안 씀' },
      { name: 'QUOTE_WA_TEMPLATE_LANG', label: '신규견적 템플릿 언어', secret: false, hint: 'Meta 에서 승인받은 언어 코드 — Spanish (MEX) = es_MX · Spanish = es. 비우면 템플릿 언어(기본 es_MX)' },
      { name: 'LEAD_WA_TEMPLATE', label: '가입신청 접수 알림 템플릿명', secret: false, hint: '본문 {{1}} 1개 유틸리티 템플릿 — 비우면 nuevo_registro_web (만드는 방법은 고객등록 › 웹 가입 신청 화면의 안내 참고)' },
      { name: 'LEAD_WA_ASSIGN_TEMPLATE', label: '가입신청 담당자 지정 템플릿명', secret: false, hint: '본문 {{1}} 1개 유틸리티 템플릿 — 비우면 registro_web_asignado' },
      { name: 'LEAD_WA_TEMPLATE_LANG', label: '가입신청 템플릿 언어', secret: false, hint: 'Meta 에서 승인받은 언어 코드 — Spanish (MEX) = es_MX. 비우면 템플릿 언어(기본 es_MX)' },
      { name: 'TREASURY_WA_IMAGE_TEMPLATE', label: '일일자금 이미지 템플릿명', secret: false, hint: '이미지 헤더 + 본문 {{1}} 유틸리티 템플릿 — 24시간 창 밖 수신자용(승인: resumen_diario_fondos · Spanish (MEX)). 비우면 resumen_diario_fondos · 「-」 = 안 씀' },
      { name: 'WHATSAPP_WEBHOOK_VERIFY_TOKEN', label: '웹훅 확인 토큰', secret: true, hint: '직접 정한 문자열(8자 이상) — Meta 웹훅의 「확인 토큰」에 같은 값 · 콜백 URL: https://refatrix-production.up.railway.app/api/wa/webhook' },
      { name: 'WHATSAPP_APP_SECRET', label: '앱 시크릿', secret: true, hint: 'Meta 앱 → 앱 설정 → 기본 설정 → 앱 시크릿(웹훅 서명 검증)' },
    ],
    uses: [
      '영업사원 아침 브리핑 발송',
      '일일 요약 발송',
      '오퍼시트 고객 발송',
      '일일 자금 · 월간실적 발송',
      '신규 견적 알림(견적·매출 추적)',
      'WhatsApp 마케팅(잠재고객 동의 요청 · 정기 이미지 · 자동응답)',
      '실제 도착 · 읽음 · 실패 사유 기록(웹훅)',
    ],
  },
];

export const FIELD_INDEX = new Map();
for (const s of SERVICES) for (const f of s.fields) FIELD_INDEX.set(f.name, { ...f, service: s.key });

// ── 기동 시점 환경변수 스냅샷 ───────────────────────────────────────────────
//   DB 값을 지우면 여기로 되돌아간다. hydrate 가 process.env 를 덮어쓰기 전에 떠 둔다.
const BOOT_ENV = {};
for (const name of FIELD_INDEX.keys()) {
  BOOT_ENV[name] = Object.prototype.hasOwnProperty.call(process.env, name) ? process.env[name] : undefined;
}

// ── 암호화 ────────────────────────────────────────────────────────────────
const MASTER = String(process.env.APP_SECRET_KEY || '').trim();
let derived = null;
function keyBuf() {
  if (!MASTER) return null;
  if (!derived) derived = crypto.scryptSync(MASTER, 'refatrix.secrets.v1', 32);
  return derived;
}
export function masterKeyReady() { return !!MASTER; }

export function encryptValue(plain) {
  const k = keyBuf();
  if (!k) throw new Error('no_master_key');
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', k, iv);
  const ct = Buffer.concat([c.update(String(plain), 'utf8'), c.final()]);
  return 'v1:' + Buffer.concat([iv, c.getAuthTag(), ct]).toString('base64');
}

/** 저장값 → 평문. 못 풀면 null(열쇠가 바뀌었거나 값이 깨진 경우) — 던지지 않는다. */
export function decryptValue(stored) {
  const s = String(stored || '');
  if (!s) return null;
  if (s.startsWith('p1:')) return s.slice(3);
  if (!s.startsWith('v1:')) return null;
  const k = keyBuf();
  if (!k) return null;
  try {
    const raw = Buffer.from(s.slice(3), 'base64');
    const d = crypto.createDecipheriv('aes-256-gcm', k, raw.subarray(0, 12));
    d.setAuthTag(raw.subarray(12, 28));
    return Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString('utf8');
  } catch (_) { return null; }
}

/** 값이 무엇인지 짐작만 되게 — 앞 4 · 뒤 4 만. 짧으면 전부 가린다. */
export function maskValue(v) {
  const s = String(v || '');
  if (!s) return '';
  if (s.length <= 12) return '•'.repeat(Math.min(s.length, 8));
  return s.slice(0, 4) + '…' + s.slice(-4) + ' (' + s.length + '자)';
}

// ── 테이블 준비 여부 ───────────────────────────────────────────────────────
//   긍정만 영구 캐시. 서버가 뜬 뒤 `npm run migrate` 를 돌려도 30초 안에 알아챈다.
let tableReady = false;
let lastProbe = 0;
const PROBE_MS = 30000;
export async function secretsReady() {
  if (tableReady) return true;
  if (Date.now() - lastProbe < PROBE_MS) return false;
  lastProbe = Date.now();
  try {
    const r = await query(`SELECT to_regclass('public.service_secrets') AS t`);
    tableReady = !!(r.rows[0] && r.rows[0].t);
  } catch (_) { tableReady = false; }
  return tableReady;
}

// ── 로딩 · 하이드레이션 ────────────────────────────────────────────────────
//   상태: name → { source:'db'|'env'|'none', value, error?:'decrypt', updated_at, updated_by_name }
let STATE = new Map();
let lastLoad = 0;

export function secretState() { return STATE; }
export function lastLoadedAt() { return lastLoad ? new Date(lastLoad).toISOString() : null; }

/** DB 를 읽어 process.env 에 심는다. 실패해도 지금 동작을 깨지 않는다(환경변수 유지). */
export async function hydrateSecrets() {
  const next = new Map();
  let rows = [];
  if (await secretsReady()) {
    try {
      rows = (await query(
        `SELECT s.name, s.value_enc, s.is_secret, s.updated_at, u.name AS updated_by_name
           FROM service_secrets s LEFT JOIN users u ON u.id = s.updated_by`)).rows;
    } catch (_) { rows = []; }
  }
  const byName = new Map(rows.map((r) => [r.name, r]));

  for (const [name] of FIELD_INDEX) {
    const row = byName.get(name);
    const stored = row && row.value_enc ? String(row.value_enc) : '';
    if (stored) {
      const plain = decryptValue(stored);
      if (plain === null) {
        // 열쇠(APP_SECRET_KEY)가 없거나 바뀌었다 — 환경변수로 버틴다. 화면이 경고를 띄운다.
        next.set(name, { source: 'env', value: BOOT_ENV[name] || '', error: 'decrypt',
          updated_at: row.updated_at, updated_by_name: row.updated_by_name });
        restoreEnv(name);
        continue;
      }
      next.set(name, { source: 'db', value: plain, error: null,
        updated_at: row.updated_at, updated_by_name: row.updated_by_name });
      process.env[name] = plain;
      continue;
    }
    // DB 에 값이 없다 → 기동 시점 환경변수로 되돌린다.
    restoreEnv(name);
    const envVal = BOOT_ENV[name];
    next.set(name, { source: envVal ? 'env' : 'none', value: envVal || '', error: null,
      updated_at: row ? row.updated_at : null, updated_by_name: row ? row.updated_by_name : null });
  }
  STATE = next;
  lastLoad = Date.now();
  return STATE;
}

function restoreEnv(name) {
  const v = BOOT_ENV[name];
  if (v === undefined) delete process.env[name];
  else process.env[name] = v;
}

/** 60초마다 다시 읽는다 — 다른 인스턴스/콘솔에서 바뀐 값도 따라온다. */
export function startSecretRefresh(app, ms = 60000) {
  hydrateSecrets().then(() => {
    try { app && app.log && app.log.info('[secrets] hydrated'); } catch (_) {}
  }).catch(() => {});
  const t = setInterval(() => { hydrateSecrets().catch(() => {}); }, ms);
  if (t.unref) t.unref();
  return t;
}

// ── 화면용 상태 ────────────────────────────────────────────────────────────
export function publicServices() {
  return SERVICES.map((s) => ({
    key: s.key, label: s.label, desc: s.desc, console: s.console, uses: s.uses,
    ready: s.fields.filter((f) => f.required).every((f) => !!(STATE.get(f.name) || {}).value),
    fields: s.fields.map((f) => {
      const st = STATE.get(f.name) || { source: 'none', value: '' };
      return {
        name: f.name, label: f.label, secret: !!f.secret, required: !!f.required, hint: f.hint || null,
        source: st.source,                       // db(화면에서 넣음) | env(Railway) | none
        has_value: !!st.value,
        // 비밀값은 마스킹만, 설정값은 그대로 — 어느 쪽도 원본 비밀은 나가지 않는다.
        // 평문 칸에 키가 잘못 들어가 있으면(2026-11-02 사고) 그것도 가려서 보낸다.
        preview: (f.secret || looksLikeApiKey(st.value)) ? maskValue(st.value) : String(st.value || ''),
        misplaced_key: !f.secret && looksLikeApiKey(st.value) ? true : undefined,
        error: st.error || null,
        updated_at: st.updated_at || null,
        updated_by_name: st.updated_by_name || null,
      };
    }),
  }));
}

// ── 저장 ──────────────────────────────────────────────────────────────────
//   규칙(연동 관리 화면과 동일): 빈칸 = 그대로 둠 · '-' 한 글자 = 지움(환경변수로 복귀).
export const CLEAR_TOKEN = '-';

export async function saveSecrets(values, userId) {
  if (!(await secretsReady())) return { error: 'migration_required' };
  const patch = values && typeof values === 'object' ? values : {};
  const names = Object.keys(patch).filter((n) => FIELD_INDEX.has(n));
  if (!names.length) return { error: 'nothing_to_save' };

  const changed = [];
  for (const name of names) {
    const f = FIELD_INDEX.get(name);
    const raw = patch[name];
    if (raw === undefined || raw === null) continue;
    const v = String(raw).trim();
    if (v === '') continue;                                  // 빈칸 = 유지

    if (v === CLEAR_TOKEN) {                                 // 지우기
      await query(
        `INSERT INTO service_secrets (name, value_enc, is_secret, updated_at, updated_by)
         VALUES ($1, NULL, $2, now(), $3)
         ON CONFLICT (name) DO UPDATE SET value_enc=NULL, updated_at=now(), updated_by=EXCLUDED.updated_by`,
        [name, !!f.secret, userId || null]);
      await logChange(name, 'clear', userId);
      changed.push({ name, action: 'clear' });
      continue;
    }

    if (f.secret && !masterKeyReady()) return { error: 'no_master_key' };
    if (f.secret && v.length < 8) return { error: 'too_short', field: name };
    if (/[\r\n]/.test(v)) return { error: 'newline_in_value', field: name };
    // 평문(모델명 등) 칸에 API 키를 넣으면 화면에 그대로 보이고 엉뚱한 곳으로 전송된다(2026-11-02 사고)
    if (!f.secret && looksLikeApiKey(v)) {
      return { error: 'key_in_plain_field', field: name,
        note: 'API 키(sk-…)는 이 칸에 넣을 수 없습니다 — 「API 키」 칸에 넣고, 이 칸은 비우거나 모델명(예: whisper-1)을 쓰세요.' };
    }

    const enc = f.secret ? encryptValue(v) : 'p1:' + v;
    await query(
      `INSERT INTO service_secrets (name, value_enc, is_secret, updated_at, updated_by)
       VALUES ($1, $2, $3, now(), $4)
       ON CONFLICT (name) DO UPDATE
         SET value_enc=EXCLUDED.value_enc, is_secret=EXCLUDED.is_secret,
             updated_at=now(), updated_by=EXCLUDED.updated_by`,
      [name, enc, !!f.secret, userId || null]);
    await logChange(name, 'set', userId);
    changed.push({ name, action: 'set' });
  }

  // 값이 하나도 바뀌지 않았으면 "저장했습니다" 라고 말하지 않는다(빈칸만 보낸 경우).
  if (!changed.length) return { error: 'nothing_to_save' };

  await hydrateSecrets();                                    // 저장 즉시 반영
  return { ok: true, changed };
}

async function logChange(name, action, userId) {
  try {
    await query(
      `INSERT INTO service_secret_changes (name, action, changed_by) VALUES ($1,$2,$3)`,
      [name, action, userId || null]);
  } catch (_) { /* 이력 실패가 저장을 깨지 않는다 */ }
}

export async function listChanges(limit = 40) {
  if (!(await secretsReady())) return [];
  try {
    return (await query(
      `SELECT c.name, c.action, c.changed_at, u.name AS changed_by_name
         FROM service_secret_changes c LEFT JOIN users u ON u.id = c.changed_by
        ORDER BY c.changed_at DESC LIMIT $1`, [Math.min(Number(limit) || 40, 200)])).rows;
  } catch (_) { return []; }
}

// ── 연결 테스트 ────────────────────────────────────────────────────────────
//   저장된 값 **그대로** 쏜다 — 테스트를 통과한 값이 곧 실제 호출에 쓰이는 값이다.
//   응답에 키는 절대 싣지 않는다.
async function fetchWithTimeout(url, opts, ms = 12000) {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), ms);
  try { return await fetch(url, { ...opts, signal: ac.signal }); }
  finally { clearTimeout(t); }
}

export async function testService(key) {
  const val = (n) => String((STATE.get(n) || {}).value || '');
  try {
    if (key === 'anthropic') {
      const k = val('ANTHROPIC_API_KEY');
      if (!k) return { ok: false, reason: 'no_key', note: 'API 키가 설정돼 있지 않습니다.' };
      const r = await fetchWithTimeout('https://api.anthropic.com/v1/models?limit=1', {
        headers: { 'x-api-key': k, 'anthropic-version': '2023-06-01' },
      });
      const body = await r.text();
      return { ok: r.ok, status: r.status, note: r.ok ? '키가 유효합니다.' : httpNote(r.status), body: clip(body) };
    }
    if (key === 'openai') {
      const k = val('OPENAI_API_KEY');
      if (!k) return { ok: false, reason: 'no_key', note: 'API 키가 설정돼 있지 않습니다.' };
      const r = await fetchWithTimeout('https://api.openai.com/v1/models', {
        headers: { authorization: 'Bearer ' + k },
      });
      const body = await r.text();
      return { ok: r.ok, status: r.status, note: r.ok ? '키가 유효합니다.' : httpNote(r.status), body: clip(body) };
    }
    if (key === 'metapage') {
      const tok = val('META_PAGE_TOKEN') || val('WHATSAPP_TOKEN');
      if (!tok) return { ok: false, reason: 'no_key', note: '페이지 토큰(또는 WhatsApp 영구 토큰)이 없습니다.' };
      const ver = val('WHATSAPP_API_VERSION') || 'v20.0';
      const pid = val('META_PAGE_ID') || '1338649012669713';
      // 시스템 사용자 토큰이면 페이지 토큰으로 바꿔서(대화 목록은 페이지 토큰만 읽을 수 있다)
      let ptok = tok;
      try {
        const p0 = await fetchWithTimeout(`https://graph.facebook.com/${ver}/${encodeURIComponent(pid)}?fields=access_token`, { headers: { authorization: 'Bearer ' + tok } });
        const j0 = await p0.json().catch(() => ({}));
        if (j0 && j0.access_token) ptok = j0.access_token;
      } catch (_) { /* 그대로 */ }
      const r = await fetchWithTimeout(
        `https://graph.facebook.com/${ver}/${encodeURIComponent(pid)}/conversations?platform=messenger&limit=1&fields=id,updated_time`,
        { headers: { authorization: 'Bearer ' + ptok } });
      const body = await r.text();
      return { ok: r.ok, status: r.status, note: r.ok ? '페이지 대화를 읽을 수 있습니다.' : httpNote(r.status) + ' — 시스템 사용자에 페이지 자산 · pages_messaging 권한이 있는지 확인', body: clip(body) };
    }
    if (key === 'whatsapp') {
      const tok = val('WHATSAPP_TOKEN');
      const pid = val('WHATSAPP_PHONE_ID');
      if (!tok || !pid) return { ok: false, reason: 'no_key', note: '토큰과 전화번호 ID 가 둘 다 필요합니다.' };
      const ver = val('WHATSAPP_API_VERSION') || 'v20.0';
      const r = await fetchWithTimeout(
        `https://graph.facebook.com/${ver}/${encodeURIComponent(pid)}?fields=display_phone_number,verified_name,quality_rating`,
        { headers: { authorization: 'Bearer ' + tok } });
      const body = await r.text();
      return { ok: r.ok, status: r.status, note: r.ok ? '토큰·전화번호 ID 가 유효합니다.' : httpNote(r.status), body: clip(body) };
    }
    if (key === 'fiscalapi') {
      const k = val('FISCALAPI_API_KEY'), t = val('FISCALAPI_TENANT');
      if (!k || !t) return { ok: false, reason: 'no_key', note: 'API Key 와 Tenant 가 둘 다 필요합니다.' };
      const env = (val('FISCALAPI_ENV') || 'test').toLowerCase() === 'live' ? 'live' : 'test';
      const r = await fetchWithTimeout(`https://${env}.fiscalapi.com/api/v4/me`, {
        headers: { 'X-API-KEY': k, 'X-TENANT-KEY': t, 'X-TIME-ZONE': 'America/Mexico_City' },
      });
      const body = await r.text();
      return { ok: r.ok, status: r.status, note: r.ok ? `키가 유효합니다 (${env}).` : httpNote(r.status) + ` — 환경(${env})과 키가 맞는지 확인`, body: clip(body) };
    }
    if (key === 'banxico') {
      const tok = val('BANXICO_TOKEN');
      if (!tok) return { ok: false, reason: 'no_key', note: '조회 토큰(BANXICO_TOKEN)이 설정돼 있지 않습니다.' };
      const r = await fetchWithTimeout('https://www.banxico.org.mx/SieAPIRest/service/v1/series/SF60653/datos/oportuno', {
        headers: { 'Bmx-Token': tok, Accept: 'application/json' },
      });
      const body = await r.text();
      let note = r.ok ? '토큰이 유효합니다.' : httpNote(r.status);
      if (r.ok) {
        try {
          const d = JSON.parse(body).bmx.series[0].datos[0];
          note = `토큰이 유효합니다 — 최신 환율 ${d.dato} (${d.fecha}).`;
        } catch (e) { /* 원문 그대로 */ }
      }
      return { ok: r.ok, status: r.status, note, body: clip(body) };
    }
    if (key === 'smtp') {
      if (!val('SMTP_HOST') || !val('SMTP_USER') || !val('SMTP_PASS')) return { ok: false, reason: 'no_key', note: '호스트·계정·비밀번호가 모두 필요합니다.' };
      const { verifySmtp } = await import('./cfdiMail.js');
      const v = await verifySmtp();
      return { ok: v.ok, status: v.ok ? 'ok' : 'fail', note: v.note };
    }
    if (key === 'refatrixplatform') {
      if (!val('REFATRIX_DEVREQ_KEY')) return { ok: false, reason: 'no_key', note: '개발요청 전송 키(REFATRIX_DEVREQ_KEY)가 설정돼 있지 않습니다.' };
      // 빈 upsert — 키만 확인하고 플랫폼 목록은 바꾸지 않는다
      const r = await pushDevReq('upsert', []);
      const body = typeof r.body === 'string' ? r.body : JSON.stringify(r.body || {});
      const invalid = /DEVREQ_KEY_INVALID/.test(body);
      return { ok: !!r.ok, status: r.status || r.error || null,
        note: r.ok ? '키가 유효합니다 — 플랫폼이 전송을 받습니다(목록은 바뀌지 않음).'
          : invalid ? '키가 거부됐습니다(DEVREQ_KEY_INVALID) — Supabase 결과의 erp_devreq_key 값을 앞뒤 공백 없이 다시 넣으세요.'
          : r.status ? httpNote(r.status) : '플랫폼에 연결하지 못했습니다.',
        body: clip(body) };
    }
    if (key === 'refatrixsampletrk') {
      if (!val('REFATRIX_SAMPLE_TRK_KEY')) return { ok: false, reason: 'no_key', note: 'ERP 창고 연동 키(REFATRIX_SAMPLE_TRK_KEY)가 설정돼 있지 않습니다.' };
      // 목록 조회만 한다 — 플랫폼에 아무것도 기록하지 않는다
      const r = await sampleTrkRpc('app_ext_trk_list', { p_key: val('REFATRIX_SAMPLE_TRK_KEY'), p_from: null, p_to: null }, { timeoutMs: 12000 });
      const body = typeof r.body === 'string' ? r.body : JSON.stringify(r.body || {});
      const bad = sampleTrkKeyErr(body);
      const ok = !!r.ok && !bad && !(r.body && r.body.ok === false);
      let n = null; try { const b = r.body; const a = Array.isArray(b) ? b : (b && (b.items || b.rows || b.results)); n = Array.isArray(a) ? a.length : null; } catch (_) {}
      return { ok, status: r.status || r.error || null,
        note: ok ? `키가 유효합니다 — 받을 샘플 ${n == null ? '목록' : n + '건'}을 읽었습니다(플랫폼은 바뀌지 않음).`
          : bad ? '키가 거부됐습니다(CLAVE_INVALIDA) — 플랫폼에서 발급한 키를 앞뒤 공백 없이 다시 넣거나, 사용 중지된 키인지 확인하세요.'
          : r.status === 404 ? '플랫폼에 app_ext_trk_list 가 없습니다(404) — 플랫폼 refatrix_sample_track_erp.sql 실행 여부 확인.'
          : r.status ? httpNote(r.status) : '플랫폼에 연결하지 못했습니다.',
        body: clip(body) };
    }
    return { ok: false, reason: 'unknown_service' };
  } catch (e) {
    const aborted = e && (e.name === 'AbortError' || /abort/i.test(String(e.message || '')));
    return { ok: false, reason: aborted ? 'timeout' : 'network',
      note: aborted ? '응답이 12초 안에 오지 않았습니다.' : '연결하지 못했습니다: ' + String(e.message || e) };
  }
}

function httpNote(status) {
  if (status === 401) return '키가 거부됐습니다(401) — 값이 틀렸거나 폐기된 키입니다.';
  if (status === 403) return '권한이 없습니다(403) — 키는 살아 있으나 이 작업 권한이 없습니다.';
  if (status === 404) return '대상을 찾지 못했습니다(404) — 전화번호 ID 를 확인하세요.';
  if (status === 429) return '호출 한도 초과(429) — 키는 유효합니다.';
  return '실패(' + status + ')';
}
function clip(s) { const t = String(s || ''); return t.length > 1200 ? t.slice(0, 1200) + '…' : t; }
