// background.js — dịch phụ đề khi YouTube không trả bản dịch (vd lỗi 429).
// Nhà cung cấp: Microsoft Translator (nếu người dùng nhập key trong popup), nếu không thì
// Google Translate (bản web miễn phí).

const GOOGLE = 'https://translate.googleapis.com/translate_a/single';
const MS = 'https://api.cognitive.microsofttranslator.com/translate';

class HttpError extends Error {
  constructor(status, msg) { super(msg || 'HTTP ' + status); this.status = status; }
}

// Mã ngôn ngữ YouTube -> mã của từng dịch vụ
const googleLang = (l) => ({ 'zh-Hans': 'zh-CN', 'zh-Hant': 'zh-TW' }[l] || l);

async function googleOne(text, tl) {
  const u = new URL(GOOGLE);
  u.search = new URLSearchParams({ client: 'gtx', sl: 'auto', tl: googleLang(tl), dt: 't', q: text });
  const r = await fetch(u);
  if (!r.ok) throw new HttpError(r.status, r.status === 429 ? 'Google chặn tạm thời (429)' : null);
  const data = await r.json();
  return (data?.[0] || []).map((s) => s?.[0] || '').join('');
}

// Ghép nhiều dòng bằng "\n" vào một yêu cầu; nếu số dòng trả về không khớp thì dịch từng dòng.
async function googleTranslate(texts, tl) {
  const out = new Array(texts.length);
  let i = 0;
  while (i < texts.length) {
    const start = i;
    let len = 0;
    while (i < texts.length && (i === start || len + texts[i].length < 1500)) len += texts[i++].length + 1;
    const chunk = texts.slice(start, i);
    const parts = (await googleOne(chunk.join('\n'), tl)).split('\n').map((s) => s.trim());
    if (parts.length === chunk.length) {
      parts.forEach((p, k) => (out[start + k] = p));
    } else {
      for (let k = 0; k < chunk.length; k++) out[start + k] = (await googleOne(chunk[k], tl)).trim();
    }
  }
  return out;
}

async function msTranslate(texts, tl, key, region) {
  const out = [];
  for (let i = 0; i < texts.length; i += 100) {
    const chunk = texts.slice(i, i + 100);
    const u = new URL(MS);
    // Microsoft dùng zh-Hans / zh-Hant thay cho zh-CN / zh-TW
    const msTo = { 'zh-CN': 'zh-Hans', 'zh-TW': 'zh-Hant' }[tl] || tl;
    u.search = new URLSearchParams({ 'api-version': '3.0', to: msTo });
    const headers = { 'Content-Type': 'application/json', 'Ocp-Apim-Subscription-Key': key };
    if (region) headers['Ocp-Apim-Subscription-Region'] = region;
    const r = await fetch(u, { method: 'POST', headers, body: JSON.stringify(chunk.map((Text) => ({ Text }))) });
    if (!r.ok) {
      const msg = r.status === 401 ? 'Key Microsoft không hợp lệ (401)' : r.status === 429 ? 'Microsoft hết hạn mức (429)' : null;
      throw new HttpError(r.status, msg);
    }
    const data = await r.json();
    data.forEach((d) => out.push(d?.translations?.[0]?.text || ''));
  }
  return out;
}

// ---------- TTS: tts.hichinese.net (key nằm trong chrome.storage, chỉ gửi kèm header) ----------
const TTS = 'https://tts.hichinese.net';

function ttsErrorMsg(status, body) {
  const m = {
    401: 'Sai hoặc thiếu API key TTS (401)',
    400: 'Yêu cầu TTS không hợp lệ (400)',
    503: 'Máy TTS đang tắt, thử lại sau (503)',
    504: 'Máy TTS đang bận (504)',
  }[status];
  return m || body?.error || 'TTS lỗi HTTP ' + status;
}

function toBase64(buf) {
  const bytes = new Uint8Array(buf);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

async function ttsKey() {
  const { ttsKey = '' } = await chrome.storage.local.get({ ttsKey: '' });
  return ttsKey.trim();
}

async function tts({ text, voice }) {
  const key = await ttsKey();
  if (!key) return { ok: false, error: 'Chưa nhập API key TTS' };
  const body = { text: String(text || '').slice(0, 5000) };
  if (voice) body.voice = voice;
  const r = await fetch(TTS + '/tts', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!r.ok) return { ok: false, status: r.status, error: ttsErrorMsg(r.status, await r.json().catch(() => null)) };
  return { ok: true, mime: r.headers.get('content-type') || 'audio/wav', b64: toBase64(await r.arrayBuffer()) };
}

async function voices() {
  const key = await ttsKey();
  if (!key) return { ok: false, error: 'Chưa nhập API key TTS' };
  const r = await fetch(TTS + '/voices', { headers: { Authorization: 'Bearer ' + key } });
  if (!r.ok) return { ok: false, status: r.status, error: ttsErrorMsg(r.status, await r.json().catch(() => null)) };
  const d = await r.json();
  return { ok: true, default: d.default, voices: d.voices || {} };
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type === 'tts' || msg?.type === 'voices') {
    (msg.type === 'tts' ? tts(msg) : voices())
      .catch((e) => ({ ok: false, error: 'Không kết nối được máy TTS: ' + (e.message || e) }))
      .then(sendResponse);
    return true;
  }
  if (msg?.type !== 'translate') return;
  (async () => {
    const { msKey = '', msRegion = '' } = await chrome.storage.local.get({ msKey: '', msRegion: '' });
    const provider = msKey.trim() ? 'Microsoft' : 'Google';
    try {
      const out = provider === 'Microsoft'
        ? await msTranslate(msg.texts, msg.tl, msKey.trim(), msRegion.trim())
        : await googleTranslate(msg.texts, msg.tl);
      sendResponse({ ok: true, out, provider });
    } catch (e) {
      sendResponse({ ok: false, provider, status: e.status || 0, error: e.message || String(e) });
    }
  })();
  return true; // trả lời bất đồng bộ
});

// ---------- Badge "OFF" trên biểu tượng khi công tắc tổng tắt ----------
function updateBadge(master) {
  chrome.action.setBadgeText({ text: master === false ? 'OFF' : '' });
  chrome.action.setBadgeBackgroundColor({ color: '#8e8e93' });
}
chrome.storage.local.get({ master: true }).then((v) => updateBadge(v.master));
chrome.storage.onChanged.addListener((ch, area) => {
  if (area === 'local' && ch.master) updateBadge(ch.master.newValue);
});
