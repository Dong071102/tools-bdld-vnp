const BASE_URL = 'https://bccp.vnpost.vn';
const LOGIN_URL = `${BASE_URL}/Login.aspx`;
const TRACE_URL = `${BASE_URL}/BCCP.aspx?act=TraceListv2`;
const TRACE_DETAIL_URL = `${BASE_URL}/BCCP.aspx?act=Trace`;

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36';
const HTML_ACCEPT = 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8';
const COOKIE_DIRECTIVES = new Set(['path', 'domain', 'expires', 'secure', 'httponly', 'samesite', 'max-age']);
const ERROR_LABEL_RE = /<(span|div)\s+[^>]*id=["'](?:ctl00_MainContent_lblError|lblError)["'][^>]*>([\s\S]*?)<\/(?:span|div)>/i;

function extractVnpostError(html, fallback) {
  const match = ERROR_LABEL_RE.exec(html);
  const msg = match ? match[2].replace(/<[^>]*>/g, '').trim() : '';
  return msg || fallback;
}

export function updateCookies(setCookieHeader, existingCookieMap = {}) {
  if (!setCookieHeader) return existingCookieMap;
  const cookieStrings = Array.isArray(setCookieHeader) ? setCookieHeader : [setCookieHeader];
  for (const cookieStr of cookieStrings) {
    for (const part of cookieStr.split(';')) {
      const eqIdx = part.indexOf('=');
      if (eqIdx === -1) continue;
      const key = part.slice(0, eqIdx).trim();
      const val = part.slice(eqIdx + 1).trim();
      if (key && !COOKIE_DIRECTIVES.has(key.toLowerCase())) {
        existingCookieMap[key] = val;
      }
    }
  }
  return existingCookieMap;
}

export function cookieMapToString(cookieMap) {
  return Object.entries(cookieMap).map(([k, v]) => `${k}=${v}`).join('; ');
}

function parseAspNetFields(html) {
  const fields = {};
  const nameRe = /name=["']([^"']+)["']/i;
  const valueRe = /value=["']([^"']*)["']/i;
  const typeRe = /type=["']([^"']+)["']/i;

  let match;
  const inputRe = /<input\s+([^>]*)\/?>/gi;
  while ((match = inputRe.exec(html)) !== null) {
    const attrs = match[1];
    const nameMatch = nameRe.exec(attrs);
    if (!nameMatch) continue;
    const type = (typeRe.exec(attrs)?.[1] || '').toLowerCase();
    if (['submit', 'button', 'image', 'reset'].includes(type)) continue;
    if ((type === 'checkbox' || type === 'radio') && !/checked/i.test(attrs)) continue;
    fields[nameMatch[1]] = valueRe.exec(attrs)?.[1] || '';
  }

  const textareaRe = /<textarea\s+[^>]*name=["']([^"']+)["'][^>]*>([\s\S]*?)<\/textarea>/gi;
  while ((match = textareaRe.exec(html)) !== null) {
    fields[match[1]] = match[2].trim();
  }

  const selectRe = /<select\s+[^>]*name=["']([^"']+)["'][^>]*>([\s\S]*?)<\/select>/gi;
  const selectedOptRe = /<option\s+[^>]*selected[^>]*value=["']([^"']*)["']/i;
  const fallbackOptRe = /<option\s+[^>]*value=["']([^"']*)["']/i;
  while ((match = selectRe.exec(html)) !== null) {
    const optionsHtml = match[2];
    fields[match[1]] = (selectedOptRe.exec(optionsHtml) || fallbackOptRe.exec(optionsHtml))?.[1] || '';
  }

  return fields;
}

export async function getLoginState() {
  const cookieMap = {};
  const response = await fetch(LOGIN_URL, {
    method: 'GET',
    headers: { 'User-Agent': UA, Accept: HTML_ACCEPT },
    signal: AbortSignal.timeout(15000)
  });

  updateCookies(response.headers.getSetCookie(), cookieMap);
  const html = await response.text();
  const fields = parseAspNetFields(html);

  const imgRe = /<img\s+([^>]+)\/?>/gi;
  const srcRe = /src=["']([^"']+)["']/i;
  const idRe = /id=["']([^"']+)["']/i;
  let captchaUrl = null;
  let imgMatch;
  while ((imgMatch = imgRe.exec(html)) !== null) {
    const attrs = imgMatch[1];
    const src = srcRe.exec(attrs)?.[1];
    if (!src) continue;
    const id = idRe.exec(attrs)?.[1] || '';
    const lowerSrc = src.toLowerCase();
    if (lowerSrc.includes('captcha') || id.toLowerCase().includes('captcha') || lowerSrc.includes('image.axd')) {
      captchaUrl = src.startsWith('data:') || src.startsWith('http') ? src : `${BASE_URL}/${src.replace(/^\//, '')}`;
      break;
    }
  }

  let captchaImage = null;
  if (captchaUrl) {
    if (captchaUrl.startsWith('data:')) {
      captchaImage = captchaUrl;
    } else {
      try {
        const imgResponse = await fetch(captchaUrl, {
          headers: { Cookie: cookieMapToString(cookieMap), 'User-Agent': UA },
          signal: AbortSignal.timeout(10000)
        });
        if (imgResponse.ok) {
          const buffer = await imgResponse.arrayBuffer();
          const ct = imgResponse.headers.get('content-type') || 'image/jpeg';
          captchaImage = `data:${ct};base64,${Buffer.from(buffer).toString('base64')}`;
        }
      } catch (err) {
        console.error('Failed to load captcha image:', err);
      }
    }
  }

  return { fields, cookies: cookieMap, captchaImage };
}

export async function loginToVnpost(username, password, captchaSolution, initialFields, initialCookies) {
  const cookieMap = { ...initialCookies };
  const form = new URLSearchParams(initialFields);

  let userField = 'ctl00$MainContent$txtUser';
  let passField = 'ctl00$MainContent$txtPassword';
  let captchaField = 'ctl00$MainContent$txtcaptcha';
  let submitField = 'ctl00$MainContent$btnLogin';

  if (initialFields[userField] === undefined) {
    for (const key of Object.keys(initialFields)) {
      const k = key.toLowerCase();
      if ((k.includes('user') || k.includes('txtuser')) && !k.includes('btn') && !k.includes('button')) userField = key;
      if (k.includes('password') || k.includes('txtpassword') || k.includes('txtpass')) passField = key;
      if (k.includes('captcha') || k.includes('txtcaptcha')) captchaField = key;
      if (k.includes('btnlogin') || k.includes('btnsubmit')) submitField = key;
    }
  }

  form.set(userField, username);
  form.set(passField, password);
  if (captchaSolution) form.set(captchaField, captchaSolution);
  form.set(submitField, 'Đăng nhập');

  let response = await fetch(LOGIN_URL, {
    method: 'POST',
    headers: {
      Cookie: cookieMapToString(cookieMap),
      'Content-Type': 'application/x-www-form-urlencoded',
      'User-Agent': UA,
      Origin: BASE_URL,
      Referer: LOGIN_URL,
      Accept: HTML_ACCEPT
    },
    body: form.toString(),
    redirect: 'manual',
    signal: AbortSignal.timeout(20000)
  });

  updateCookies(response.headers.getSetCookie(), cookieMap);

  for (let redirects = 0; (response.status === 302 || response.status === 301) && redirects < 5; redirects++) {
    const location = response.headers.get('location');
    if (!location) break;
    const nextUrl = location.startsWith('http') ? location : `${BASE_URL}/${location.replace(/^\//, '')}`;
    response = await fetch(nextUrl, {
      method: 'GET',
      headers: { Cookie: cookieMapToString(cookieMap), 'User-Agent': UA, Accept: HTML_ACCEPT },
      redirect: 'manual',
      signal: AbortSignal.timeout(15000)
    });
    updateCookies(response.headers.getSetCookie(), cookieMap);
  }

  const html = await response.text();
  if (html.includes('act=Logout') || html.includes('Logout') || !html.includes(userField)) {
    return { success: true, cookies: cookieMap };
  }

  return {
    success: false,
    error: extractVnpostError(html, 'Đăng nhập VNPost không thành công (Sai tài khoản/mật khẩu hoặc Captcha)')
  };
}

export async function exportBatchFromVnpost(codes, cookieStringOrMap) {
  const cookieMap = typeof cookieStringOrMap === 'string'
    ? updateCookies(cookieStringOrMap, {})
    : { ...cookieStringOrMap };
  const cookiesStr = cookieMapToString(cookieMap);

  const getResponse = await fetch(TRACE_URL, {
    method: 'GET',
    headers: { Cookie: cookiesStr, 'User-Agent': UA, Accept: HTML_ACCEPT },
    signal: AbortSignal.timeout(20000)
  });
  if (!getResponse.ok) {
    throw new Error(`BCCP VNPost trả về mã HTTP ${getResponse.status}. Kiểm tra lại Cookie.`);
  }

  const getHtml = await getResponse.text();
  if (getHtml.includes('btnLogin') || getHtml.includes('txtUsername')) {
    throw new Error('Phiên đăng nhập VNPost hết hạn hoặc không hợp lệ. Vui lòng cập nhật lại Cookie hoặc tài khoản.');
  }

  const fields = parseAspNetFields(getHtml);
  const form = new URLSearchParams();
  for (const [name, value] of Object.entries(fields)) {
    if (value !== undefined && value !== null) form.set(name, value);
  }
  form.set('ctl00$MainContent$ctl00$txtInput', codes.join('\r\n'));
  form.set('ctl00$MainContent$ctl00$btnExportV2', 'Xuất file Excel v2');

  const postResponse = await fetch(TRACE_URL, {
    method: 'POST',
    headers: {
      Cookie: cookiesStr,
      'Content-Type': 'application/x-www-form-urlencoded',
      'User-Agent': UA,
      Origin: BASE_URL,
      Referer: TRACE_URL,
      Accept: HTML_ACCEPT
    },
    body: form.toString(),
    signal: AbortSignal.timeout(60000)
  });
  if (!postResponse.ok) {
    throw new Error(`VNPost trả HTTP ${postResponse.status} khi xuất dữ liệu.`);
  }

  const bytes = new Uint8Array(await postResponse.arrayBuffer());
  const headBytes = bytes.slice(0, Math.min(bytes.length, 1024));
  const encoding = (headBytes[0] === 0xff && headBytes[1] === 0xfe)
    ? 'utf-16le'
    : (headBytes[0] === 0xfe && headBytes[1] === 0xff ? 'utf-16be' : 'utf-8');
  const headStr = new TextDecoder(encoding).decode(headBytes);

  if (/^\s*<!doctype html|^\s*<html|<form\b|<title\b/i.test(headStr)) {
    throw new Error(`VNPost báo lỗi: ${extractVnpostError(headStr, 'Lỗi không xác định từ VNPost.')}`);
  }

  return bytes;
}

function decodeHtmlEntities(str, preserveNewlines = false) {
  if (!str) return '';
  let out = str
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_, dec) => String.fromCharCode(Number(dec)))
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
  if (preserveNewlines) {
    return out
      .replace(/\r\n?/g, '\n')
      .split('\n')
      .map(line => line.replace(/[ \t]+/g, ' ').trim())
      .filter(Boolean)
      .join('\n');
  }
  return out.replace(/\s+/g, ' ').trim();
}

function stripTags(html) {
  return decodeHtmlEntities(
    (html || '')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(?:p|div|li)>/gi, '\n')
      .replace(/<[^>]+>/g, ' '),
    true
  );
}

export function parseTraceDetailHtml(html, itemCode) {
  // Lấy phần nội dung chính (bỏ header/menu/footer và script/style)
  let body = html
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '');

  const mainIdx = body.search(/id=["'](?:ctl00_MainContent|MainContent)[^"']*["']/i);
  if (mainIdx !== -1) {
    const startTag = body.lastIndexOf('<', mainIdx);
    if (startTag !== -1) body = body.slice(startTag);
  }

  const alertRe = /<(span|div)\s+[^>]*id=["'][^"']*(?:lblError|lblAlert|lblMessage|lblNotice)[^"']*["'][^>]*>([\s\S]*?)<\/(?:span|div)>/i;
  const alertMatch = alertRe.exec(body);
  const message = alertMatch ? stripTags(alertMatch[2]) : '';

  const info = [];
  let originDestRow = null;
  let summaryTopRows = [];
  let summaryDetailRows = [];
  const tables = [];

  const DEFAULT_TRACE_TABLE_TITLES = [
    'Dịch vụ GTGT',
    'Thông tin trạng thái',
    'Thông tin chuyến thư',
    'Thông tin giao nhận BĐ10',
    'Thông tin trạng thái giao nhận BĐ10'
  ];

  // Trích xuất từng bảng dữ liệu (bỏ qua bảng lồng nhau bằng cách lấy các table lá không chứa <table con)
  const leafTableRe = /<table\b[^>]*>(?:(?!<table\b)[\s\S])*?<\/table>/gi;
  let tblMatch;

  while ((tblMatch = leafTableRe.exec(body)) !== null) {
    const tblHtml = tblMatch[0];
    // Bỏ qua bảng chứa ô nhập liệu / radio chọn loại tra cứu của form
    if (/<input\b[^>]*type=["'](?:text|submit|button|password|radio|checkbox)["']|<textarea\b|<select\b/i.test(tblHtml)) {
      continue;
    }

    const rows = [];
    const trRe = /<tr\b[^>]*>([\s\S]*?)<\/tr>/gi;
    let trMatch;
    while ((trMatch = trRe.exec(tblHtml)) !== null) {
      const trHtml = trMatch[1];
      const cells = [];
      const cellRe = /<(t[hd])\b([^>]*)>([\s\S]*?)<\/\1>/gi;
      let cellMatch;
      let isHeaderRow = false;
      while ((cellMatch = cellRe.exec(trHtml)) !== null) {
        if (cellMatch[1].toLowerCase() === 'th') isHeaderRow = true;
        const innerHtml = cellMatch[3];
        const text = stripTags(innerHtml);
        // Nếu cell chứa ảnh barcode (không có text), giữ lại marker hoặc src ảnh
        if (!text && /<img\b/i.test(innerHtml)) {
          const srcM = /src=["']([^"']+)["']/i.exec(innerHtml);
          const rawSrc = srcM ? srcM[1] : '';
          const fullSrc = rawSrc
            ? (rawSrc.startsWith('data:') || rawSrc.startsWith('http') ? rawSrc : `${BASE_URL}/${rawSrc.replace(/^\//, '')}`)
            : '';
          cells.push(fullSrc ? `__IMG__${fullSrc}` : '');
        } else {
          cells.push(text);
        }
      }
      if (cells.some(c => c !== '')) {
        rows.push({ isHeader: isHeaderRow, cells });
      }
    }

    if (rows.length === 0) continue;

    const joinedText = rows.map(r => r.cells.join(' ')).join(' ');
    // Bỏ qua bảng radio chọn loại tra cứu
    if (/Bưu gửi\/Bản kê BĐ10/i.test(joinedText) && /Số hiệu túi/i.test(joinedText)) {
      continue;
    }

    // Bảng 1 dòng 2 cột Nơi gửi | Nơi nhận nằm ngay trước bảng Mã vận đơn
    if (
      !originDestRow &&
      summaryTopRows.length === 0 &&
      rows.length === 1 &&
      rows[0].cells.length === 2 &&
      rows[0].cells[0] &&
      rows[0].cells[1] &&
      (/ - /.test(rows[0].cells[0]) || /VIETNAM|VN/i.test(rows[0].cells[0]))
    ) {
      originDestRow = rows[0].cells;
      continue;
    }

    // Bảng tóm tắt phần đầu (Nơi gửi | Nơi nhận, Mã vận đơn | Barcode, Mã KH, Đầu mối CSKH)
    if (
      summaryTopRows.length === 0 &&
      (/Mã vận đơn\/Số hiệu|Đầu mối CSKH|Mã khách hàng/i.test(joinedText))
    ) {
      summaryTopRows = rows.map(r => r.cells);
      continue;
    }

    // Bảng thông tin chi tiết 2 cột trái/phải (Số hiệu, Nước chấp nhận, Bưu cục chấp nhận, Người gửi/nhận, Cước, Khối lượng...)
    if (
      summaryDetailRows.length === 0 &&
      (/Bưu cục chấp nhận|Nước chấp nhận|Cước chính|Khối lượng thực tế/i.test(joinedText))
    ) {
      summaryDetailRows = rows.map(r => r.cells);
      continue;
    }

    // Tìm tiêu đề ngay trước bảng (nếu có)
    const beforeSnippet = body.slice(Math.max(0, tblMatch.index - 250), tblMatch.index);
    const titleMatch = /<(?:h[1-6]|div|span|p|legend|b|strong)\b[^>]*>([^<]{3,120})<\/(?:h[1-6]|div|span|p|legend|b|strong)>\s*$/i.exec(beforeSnippet.trim());
    const detectedTitle = titleMatch ? decodeHtmlEntities(titleMatch[1]) : '';

    const hasHeader = rows[0].isHeader;
    const headers = rows[0].cells;
    const dataRows = rows.slice(1).map(r => r.cells);
    if (dataRows.length > 0 || hasHeader) {
      const idx = tables.length;
      const defaultTitle = DEFAULT_TRACE_TABLE_TITLES[idx] || detectedTitle || `Chi tiết định vị #${idx + 1}`;
      tables.push({
        title: defaultTitle,
        headers,
        rows: dataRows
      });
    }
  }

  // Đảm bảo dòng đầu tiên của summaryTopRows luôn là Nơi gửi | Nơi nhận
  const hasOriginDestFirst = summaryTopRows.length > 0 &&
    summaryTopRows[0].length === 2 &&
    !/Mã vận đơn|Mã khách hàng|Đầu mối CSKH/i.test(summaryTopRows[0][0] || '');

  if (!hasOriginDestFirst) {
    if (originDestRow) {
      summaryTopRows = [originDestRow, ...summaryTopRows];
    } else if (summaryDetailRows.length > 0) {
      const findVal = (prefixRe) => {
        for (const r of summaryDetailRows) {
          for (const c of r) {
            const m = prefixRe.exec(c || '');
            if (m && m[1]) return m[1].trim();
          }
        }
        return '';
      };
      const originBc = findVal(/Bưu cục chấp nhận\s*:\s*(.+)/i);
      const originCountry = findVal(/Nước chấp nhận\s*:\s*(.+)/i);
      const destBc = findVal(/Bưu cục phát\s*:\s*(.+)/i);
      const destCountry = findVal(/Nước phát\s*:\s*(.+)/i);
      const leftText = [originBc, originCountry].filter(Boolean).join(' - ');
      const rightText = [destBc, destCountry].filter(Boolean).join(' - ');
      if (leftText || rightText) {
        summaryTopRows = [[leftText, rightText], ...summaryTopRows];
      }
    }
  }

  return { itemCode, message, info, summaryTopRows, summaryDetailRows, tables };
}

const TRACE_FORM_CACHE_TTL_MS = 3 * 60 * 1000;
const MAX_TRACE_FORM_CACHE = 100;
const traceFormCache = new Map();

function setTraceFormCache(key, value) {
  if (traceFormCache.size >= MAX_TRACE_FORM_CACHE) {
    const now = Date.now();
    for (const [k, v] of traceFormCache.entries()) {
      if (now - v.ts >= TRACE_FORM_CACHE_TTL_MS) traceFormCache.delete(k);
    }
    if (traceFormCache.size >= MAX_TRACE_FORM_CACHE) traceFormCache.clear();
  }
  traceFormCache.set(key, value);
}

async function fetchTraceFormMeta(cookieMap) {
  const cookiesStr = cookieMapToString(cookieMap);
  const cached = traceFormCache.get(cookiesStr);
  if (cached && (Date.now() - cached.ts) < TRACE_FORM_CACHE_TTL_MS) {
    return cached;
  }

  const getResponse = await fetch(TRACE_DETAIL_URL, {
    method: 'GET',
    headers: { Cookie: cookiesStr, 'User-Agent': UA, Accept: HTML_ACCEPT },
    signal: AbortSignal.timeout(20000)
  });
  if (!getResponse.ok) {
    throw new Error(`BCCP VNPost trả về mã HTTP ${getResponse.status}. Kiểm tra lại Cookie.`);
  }
  updateCookies(getResponse.headers.getSetCookie(), cookieMap);

  const getHtml = await getResponse.text();
  if (getHtml.includes('btnLogin') || getHtml.includes('txtUsername') || getHtml.includes('txtUser')) {
    throw new Error('Phiên đăng nhập VNPost hết hạn hoặc không hợp lệ. Vui lòng kết nối lại luồng.');
  }

  const fields = parseAspNetFields(getHtml);

  let inputKey = Object.keys(fields).find(k =>
    /MainContent.*(?:txtItemCode|txtCode|txtInput|txtTrace|txtMaBG)/i.test(k)
  );
  if (!inputKey) {
    const textInputRe = /<input\s+([^>]*type=["']text["'][^>]*)>/gi;
    let m;
    while ((m = textInputRe.exec(getHtml)) !== null) {
      const nm = /name=["']([^"']+)["']/i.exec(m[1])?.[1];
      if (nm && /MainContent/i.test(nm)) {
        inputKey = nm;
        break;
      }
    }
  }
  if (!inputKey) inputKey = 'ctl00$MainContent$ctl00$txtItemCode';

  let submitName = null;
  let submitValue = 'Tìm kiếm';
  const submitRe = /<input\s+([^>]*type=["']submit["'][^>]*)>/gi;
  let sm;
  while ((sm = submitRe.exec(getHtml)) !== null) {
    const attrs = sm[1];
    const nm = /name=["']([^"']+)["']/i.exec(attrs)?.[1];
    const vl = /value=["']([^"']*)["']/i.exec(attrs)?.[1] || 'Tìm kiếm';
    if (nm && /MainContent/i.test(nm)) {
      submitName = nm;
      submitValue = vl;
      if (/trace|search|tim|find|view/i.test(nm) || /tìm|tra cứu|định vị/i.test(vl)) break;
    }
  }

  const meta = { fields, inputKey, submitName, submitValue, ts: Date.now() };
  setTraceFormCache(cookieMapToString(cookieMap), meta);
  return meta;
}

export async function traceItemFromVnpost(itemCode, cookieStringOrMap) {
  const cleanCode = String(itemCode || '').trim().toUpperCase();
  if (!cleanCode) throw new Error('Mã bưu gửi không hợp lệ.');

  const cookieMap = typeof cookieStringOrMap === 'string'
    ? updateCookies(cookieStringOrMap, {})
    : { ...cookieStringOrMap };
  const cacheKey = cookieMapToString(cookieMap);

  const executePost = async (meta) => {
    const form = new URLSearchParams();
    for (const [name, value] of Object.entries(meta.fields)) {
      if (value !== undefined && value !== null) form.set(name, value);
    }
    form.set(meta.inputKey, cleanCode);
    if (meta.submitName) form.set(meta.submitName, meta.submitValue);

    const postResponse = await fetch(TRACE_DETAIL_URL, {
      method: 'POST',
      headers: {
        Cookie: cookieMapToString(cookieMap),
        'Content-Type': 'application/x-www-form-urlencoded',
        'User-Agent': UA,
        Origin: BASE_URL,
        Referer: TRACE_DETAIL_URL,
        Accept: HTML_ACCEPT
      },
      body: form.toString(),
      signal: AbortSignal.timeout(30000)
    });
    if (!postResponse.ok) {
      throw new Error(`VNPost trả HTTP ${postResponse.status} khi định vị chi tiết bưu gửi.`);
    }
    const postHtml = await postResponse.text();
    if (postHtml.includes('btnLogin') || postHtml.includes('txtUsername') || postHtml.includes('txtUser')) {
      traceFormCache.delete(cacheKey);
      throw new Error('Phiên đăng nhập VNPost hết hạn. Vui lòng kết nối lại luồng.');
    }
    // Cập nhật lại ViewState mới từ trang kết quả cho lần tra cứu kế tiếp
    const freshFields = parseAspNetFields(postHtml);
    if (freshFields.__VIEWSTATE) {
      setTraceFormCache(cacheKey, { ...meta, fields: freshFields, ts: Date.now() });
    }
    return parseTraceDetailHtml(postHtml, cleanCode);
  };

  const usedCache = traceFormCache.has(cacheKey);
  try {
    const meta = await fetchTraceFormMeta(cookieMap);
    return await executePost(meta);
  } catch (err) {
    if (usedCache && !err.message.includes('hết hạn')) {
      traceFormCache.delete(cacheKey);
      const freshMeta = await fetchTraceFormMeta(cookieMap);
      return await executePost(freshMeta);
    }
    throw err;
  }
}
