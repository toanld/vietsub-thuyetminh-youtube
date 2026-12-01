const DEFAULTS = {
  master: true,
  enabled: true,
  targetLang: 'vi',
  fontSize: 30,
  bottom: 12,
  showNext: true,
  hideNative: true,
  hlColor: '#ffd84d',
  bgOpacity: 0.55,
  offset: 0,
  msKey: '',
  msRegion: '',
  ttsEnabled: true,
  ttsKey: '',
  ttsVoice: '',
  ttsVolume: 1,
  ttsRate: 1,
  ttsDuck: 1,
  muteVideo: false,
  searchTranslate: true,
  searchLangs: 'en,ja,zh-CN,ko',
  blockAds: true,
  voiceCut: false,
};

const $ = (id) => document.getElementById(id);
const fmt = {
  fontSize: (v) => v + 'px',
  bottom: (v) => v + '%',
  bgOpacity: (v) => Math.round(v * 100) + '%',
  ttsVolume: (v) => Math.round(v * 100) + '%',
  ttsDuck: (v) => Math.round(v * 100) + '%',
  ttsRate: (v) => Number(v).toFixed(2) + 'x',
};

// Lấy danh sách giọng từ server TTS (cần key) và điền vào ô chọn.
async function loadVoices(selected) {
  const sel = $('ttsVoice');
  const r = await chrome.runtime.sendMessage({ type: 'voices' }).catch((e) => ({ ok: false, error: e.message }));
  sel.length = 1;
  if (!r?.ok) {
    $('ttsStatus').textContent = r?.error || '';
    return;
  }
  $('ttsStatus').textContent = '';
  sel.options[0].textContent = `Mặc định (${r.default || '?'})`;
  for (const [name, desc] of Object.entries(r.voices)) sel.add(new Option(`${name} · ${desc}`, name));
  sel.value = [...sel.options].some((o) => o.value === selected) ? selected : '';
}
let voiceTimer = 0;

function showValue(k, v) {
  const el = $(k + '_v');
  if (el) el.textContent = fmt[k] ? fmt[k](v) : v;
}

// Công tắc tổng tắt: làm mờ các cài đặt còn lại (vẫn giữ giá trị để bật lại như cũ).
const applyMaster = (on) => document.body.classList.toggle('master-off', !on);

chrome.storage.local.get(DEFAULTS, (s) => {
  applyMaster(s.master);
  if (s.ttsKey) loadVoices(s.ttsVoice);
  for (const k of Object.keys(DEFAULTS)) {
    const el = $(k);
    if (!el) continue;
    if (el.type === 'checkbox') el.checked = !!s[k];
    else el.value = s[k];
    showValue(k, s[k]);
    if (k === 'ttsKey') el.addEventListener('input', () => {
      clearTimeout(voiceTimer);
      voiceTimer = setTimeout(() => loadVoices($('ttsVoice').value), 600);
    });

    el.addEventListener('input', () => {
      let v;
      if (el.type === 'checkbox') v = el.checked;
      else if (el.type === 'range' || el.type === 'number') v = Number(el.value);
      else v = el.value;
      showValue(k, v);
      if (k === 'master') applyMaster(v);
      chrome.storage.local.set({ [k]: v });
    });
  }
});

const LANG_NAMES = { vi: 'tiếng Việt', en: 'English', 'zh-Hans': 'giản thể', 'zh-Hant': 'phồn thể', ja: 'tiếng Nhật', ko: 'tiếng Hàn' };

async function activeTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab;
}

function setStatus(text, cls = '') {
  const el = $('status');
  el.textContent = text;
  el.className = 'status ' + cls;
}

async function refreshStatus() {
  const tab = await activeTab();
  if (!tab?.url || !/^https:\/\/www\.youtube\.com\//.test(tab.url)) {
    return setStatus('Mở một video YouTube để dùng.');
  }
  if (!/\/(watch|shorts\/|live)/.test(tab.url)) return setStatus('Mở một video, Shorts hoặc livestream.');
  chrome.tabs.sendMessage(tab.id, { type: 'getStatus' }, (res) => {
    if (chrome.runtime.lastError || !res) {
      return setStatus('Tải lại trang YouTube (F5) để extension hoạt động.', 'err');
    }
    const { status, info, count, tts } = res;
    if (tts?.state === 'error') $('ttsStatus').textContent = '⚠ ' + tts.msg;
    else if (tts?.state === 'ok' && $('ttsStatus').textContent.startsWith('⚠')) $('ttsStatus').textContent = '';
    if (status.state === 'ready' && info?.live) {
      const lang = LANG_NAMES[info.target] || info.target;
      const by = info.provider ? ` (${info.provider})` : '';
      if (info.trError) setStatus(`🔴 Livestream · dịch lỗi${by}: ${info.trError}. Đang hiện phụ đề gốc.`, 'err');
      else if (!info.trTotal) setStatus('🔴 Livestream · đang chờ phụ đề trực tiếp (cần có người nói)…');
      else setStatus(`🔴 Livestream · đã dịch ${info.trDone}/${info.trTotal} cụm sang ${lang}${by}`, 'ok');
    } else if (status.state === 'ready' && info?.selfTranslate) {
      const src = `${info.source}${info.asr ? ' (tự động)' : ''}`;
      const lang = LANG_NAMES[info.target] || info.target;
      const by = info.provider ? ` (${info.provider})` : '';
      if (info.trError) {
        setStatus(`YouTube chặn bản dịch, tự dịch${by} cũng lỗi: ${info.trError}. Đang hiện phụ đề gốc: ${src}.`, 'err');
      } else if ((info.trDone || 0) < (info.trTotal || 0)) {
        setStatus(`YouTube chặn bản dịch · đang tự dịch${by} ${info.trDone}/${info.trTotal} dòng…`);
      } else {
        setStatus(`✓ ${count} dòng · nguồn: ${src} → tự dịch sang ${lang}${by}`, 'ok');
      }
    } else if (status.state === 'ready' && info) {
      const src = `${info.source}${info.asr ? ' (tự động)' : ''}`;
      const tr = info.translated ? ` → dịch sang ${LANG_NAMES[info.target] || info.target}` : '';
      setStatus(`✓ ${count} dòng · nguồn: ${src}${tr}`, 'ok');
    } else if (status.state === 'error' || status.state === 'none') {
      setStatus(status.msg || 'Không có phụ đề', 'err');
    } else {
      setStatus(status.msg || 'Đang chờ…');
    }
  });
}

$('reload').addEventListener('click', async () => {
  const tab = await activeTab();
  if (tab?.id) chrome.tabs.sendMessage(tab.id, { type: 'reload' }, () => void chrome.runtime.lastError);
  setStatus('Đang tải lại…');
});

refreshStatus();
setInterval(refreshStatus, 1000);
