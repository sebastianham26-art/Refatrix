// ===== 최소 xlsx 작성기 (2026-12-15 월 마감 패키지) =====
// 서버에 xlsx 라이브러리가 없어서, 엑셀이 여는 가장 작은 OOXML 을 직접 만든다(저장 방식 zip · surveyAi.zipStream 재사용).
//   sheets: [{ name, cols:[폭…], rows:[[셀…]…], freeze:true, filter:true }]
//   셀: null | 문자열 | 숫자 | { v, s } — s: 'h'(머리글) 'money' 'rate' 'b'(굵게) 'mb'(굵은 금액) 'warn'(노란 칸) 'int' 'title'
//   문자열은 inlineStr — sharedStrings 없이도 Excel·LibreOffice·Numbers 가 연다.
import { zipStream } from './surveyAi.js';

const STYLE = { '': 0, h: 1, money: 2, rate: 3, b: 4, mb: 5, warn: 6, int: 7, title: 8 };

// XML 1.0 에 못 들어가는 제어문자 제거 + 이스케이프
export function xmlEsc(s) {
  return String(s)
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
export function colName(i) {           // 0 → A, 25 → Z, 26 → AA
  let s = ''; i += 1;
  while (i > 0) { const m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = Math.floor((i - 1) / 26); }
  return s;
}
// 시트 이름: 31자 · []:*?/\ 금지 · 중복 금지
export function sheetName(name, used) {
  let base = String(name || 'Hoja').replace(/[\[\]:*?\/\\]/g, ' ').trim().slice(0, 31) || 'Hoja';
  let n = base, k = 2;
  while (used.has(n.toLowerCase())) { const suf = ` (${k++})`; n = base.slice(0, 31 - suf.length) + suf; }
  used.add(n.toLowerCase());
  return n;
}

function cellXml(ref, c) {
  if (c == null || c === '') return '';
  let v = c, s = '';
  if (typeof c === 'object' && !Array.isArray(c)) { v = c.v; s = c.s || ''; }
  const st = STYLE[s] || 0;
  const sa = st ? ` s="${st}"` : '';
  if (v == null || v === '') return st ? `<c r="${ref}"${sa}/>` : '';
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) return '';
    return `<c r="${ref}"${sa}><v>${v}</v></c>`;
  }
  if (typeof v === 'boolean') return `<c r="${ref}"${sa} t="b"><v>${v ? 1 : 0}</v></c>`;
  const str = String(v).slice(0, 32000);
  return `<c r="${ref}"${sa} t="inlineStr"><is><t xml:space="preserve">${xmlEsc(str)}</t></is></c>`;
}

export function sheetXml(sh) {
  const rows = sh.rows || [];
  const ncol = Math.max(1, ...rows.map((r) => (r || []).length), (sh.cols || []).length);
  const parts = ['<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'];
  const hr = sh.headerRow == null ? 1 : sh.headerRow;            // 머리글 행 번호(1부터) — 고정·필터 기준
  if (sh.freeze !== false && rows.length > hr) {
    parts.push(`<sheetViews><sheetView workbookViewId="0"><pane ySplit="${hr}" topLeftCell="A${hr + 1}" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>`);
  }
  if (sh.cols && sh.cols.length) {
    parts.push('<cols>' + sh.cols.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${Number(w) || 10}" customWidth="1"/>`).join('') + '</cols>');
  }
  parts.push('<sheetData>');
  rows.forEach((r, ri) => {
    const cells = (r || []).map((c, ci) => cellXml(colName(ci) + (ri + 1), c)).join('');
    parts.push(`<row r="${ri + 1}">${cells}</row>`);
  });
  parts.push('</sheetData>');
  if (sh.filter && rows.length > hr) parts.push(`<autoFilter ref="A${hr}:${colName(ncol - 1)}${rows.length}"/>`);
  parts.push('</worksheet>');
  return parts.join('');
}

const STYLES_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<numFmts count="2"><numFmt numFmtId="164" formatCode="#,##0.00;[Red]-#,##0.00"/><numFmt numFmtId="165" formatCode="0.0000"/></numFmts>
<fonts count="3"><font><sz val="10"/><name val="Arial"/></font><font><b/><sz val="10"/><name val="Arial"/></font><font><b/><sz val="13"/><name val="Arial"/></font></fonts>
<fills count="4"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>
<fill><patternFill patternType="solid"><fgColor rgb="FFE8E1D2"/><bgColor indexed="64"/></patternFill></fill>
<fill><patternFill patternType="solid"><fgColor rgb="FFFFF2B3"/><bgColor indexed="64"/></patternFill></fill></fills>
<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="9">
<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/>
<xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
<xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>
<xf numFmtId="164" fontId="1" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1"/>
<xf numFmtId="0" fontId="0" fillId="3" borderId="0" xfId="0" applyFill="1"/>
<xf numFmtId="1" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
<xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0" applyFont="1"/>
</cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`;

// → [{name, data}] (zip 안 파일들)
export function workbookParts(sheets) {
  const used = new Set();
  const names = sheets.map((s) => sheetName(s.name, used));
  const ws = names.map((n, i) => `<sheet name="${xmlEsc(n)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('');
  const wbRels = names.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')
    + `<Relationship Id="rId${names.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>`;
  const ct = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
    + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>'
    + '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
    + '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>'
    + names.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')
    + '</Types>';
  const out = [
    { name: '[Content_Types].xml', data: ct },
    { name: '_rels/.rels', data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>' },
    { name: 'xl/workbook.xml', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${ws}</sheets></workbook>` },
    { name: 'xl/_rels/workbook.xml.rels', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${wbRels}</Relationships>` },
    { name: 'xl/styles.xml', data: STYLES_XML },
    ...sheets.map((s, i) => ({ name: `xl/worksheets/sheet${i + 1}.xml`, data: sheetXml(s) })),
  ];
  return out.map((p) => ({ name: p.name, data: Buffer.from(p.data, 'utf8') }));
}

export async function zipToBuffer(entries) {
  const chunks = [];
  for await (const c of zipStream(entries)) chunks.push(c);
  return Buffer.concat(chunks);
}
export async function buildXlsx(sheets) {
  return zipToBuffer(workbookParts(sheets).map((p) => ({ ...p, date: new Date() })));
}
