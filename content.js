// content.js — chạy trong isolated world. Nhận phụ đề từ inject.js,
// vẽ lớp phụ đề karaoke lên player và đồng bộ theo video.currentTime.
(() => {
  const SRC_PAGE = 'VKS_PAGE';
  const SRC_CS = 'VKS_CS';

  const DEFAULTS = {
    master: true,      // công tắc tổng: tắt là ngừng toàn bộ extension
    enabled: true,
    targetLang: 'vi',
    fontSize: 30,      // px ở player cao 720px, tự co giãn theo kích thước player
    bottom: 12,        // % tính từ đáy player
    showNext: true,
    hideNative: true,
    hlColor: '#ffd84d',
    bgOpacity: 0.55,
    offset: 0,         // giây, + là chữ chạy sớm hơn
    ttsEnabled: false,
    ttsKey: '',
    ttsVoice: '',      // '' = giọng mặc định của server
    ttsVolume: 1,      // 0..1
    ttsRate: 1,        // tốc độ phát 0.5..2
    ttsDuck: 1,        // âm lượng video gốc khi đang đọc (1 = giữ nguyên)
    muteVideo: false,  // tắt tiếng YouTube, chỉ mở lại ở đoạn [Nhạc] / ♪
    blockAds: false,   // bỏ qua quảng cáo video + ẩn quảng cáo hiển thị
    voiceCut: false,   // khi đang đọc: lọc bỏ giọng nói gốc, giữ nhạc nền/hiệu ứng
  };

  // R: cài đặt đúng như đã lưu (menu hiển thị theo R).
  // S: cài đặt có hiệu lực, khi công tắc tổng tắt thì mọi chức năng đều coi như tắt.
  let R = { ...DEFAULTS };
  let S = { ...DEFAULTS };
  const OFF_WHEN_MASTER_OFF = { enabled: false, ttsEnabled: false, muteVideo: false, voiceCut: false, blockAds: false };
  const effective = () => (S = R.master ? { ...R } : { ...R, ...OFF_WHEN_MASTER_OFF });
  let lines = [];
  let info = null;
  let videoId = null;
  let status = { state: 'idle', msg: '' };

  // Player đang dùng: trang Shorts có #shorts-player riêng, trang xem thường là #movie_player.
  const isShorts = () => location.pathname.startsWith('/shorts/');
  const isVideoPage = () =>
    location.pathname === '/watch' || isShorts() ||
    /^\/(live\/[\w-]+|(@[^/]+|channel\/[^/]+|c\/[^/]+|user\/[^/]+)\/live\/?)$/.test(location.pathname);
  const getPlayerEl = () => document.getElementById(isShorts() ? 'shorts-player' : 'movie_player');
  const getVideo = () => getPlayerEl()?.querySelector('video') || null;

  const toPage = (type, p = {}) => window.postMessage({ source: SRC_CS, type, ...p }, '*');

  // Sau khi reload extension, script cũ trong tab chưa F5 vẫn chạy nhưng mọi lệnh chrome.*
  // ném lỗi "Extension context invalidated". Khi đó dừng hẳn script cũ, trả lại tiếng video.
  let dead = false;
  const alive = () => {
    if (dead) return false;
    try { if (chrome.runtime?.id) return true; } catch {}
    dead = true;
    try { shutdown(); } catch {}
    return false;
  };

  // ---------- Cài đặt ----------
  function applyStyleVars() {
    document.documentElement.classList.toggle('vks-noads', !!S.blockAds);
    const r = document.documentElement.style;
    r.setProperty('--vks-hl', S.hlColor);
    r.setProperty('--vks-bottom', S.bottom + '%');
    r.setProperty('--vks-bg', `rgba(0,0,0,${S.bgOpacity})`);
  }

  chrome.storage.local.get(DEFAULTS, (v) => {
    R = { ...DEFAULTS, ...v };
    effective();
    applyStyleVars();
    toPage('config', { targetLang: S.targetLang });
  });

  chrome.storage.onChanged.addListener((ch, area) => {
    if (area !== 'local') return;
    for (const k in ch) R[k] = ch[k].newValue;
    effective();
    if (ch.ttsVolume || ch.ttsRate) ttsApplyAudio();
    if (ch.ttsVoice || ch.ttsKey) ttsReset();
    if (ch.ttsEnabled && !S.ttsEnabled) ttsStop();
    if (ch.targetLang) {
      lines = [];
      toPage('config', { targetLang: S.targetLang });
    }
    applyStyleVars();
    menuRefresh();
    lastIdx = -2;
  });

  // ---------- Tin nhắn từ inject.js ----------
  window.addEventListener('message', (e) => {
    if (e.source !== window || e.data?.source !== SRC_PAGE) return;
    const d = e.data;
    switch (d.type) {
      case 'hello':
        toPage('config', { targetLang: S.targetLang });
        break;
      case 'live':
        videoId = d.videoId;
        lines = [];
        info = d.info;
        status = { state: 'ready', msg: '' };
        lastIdx = -2;
        liveStart();
        break;
      case 'status':
        liveStop();
        videoId = d.videoId;
        lines = [];
        info = null;
        status = { state: d.state, msg: d.msg };
        lastIdx = -2;
        break;
      case 'captions':
        liveStop();
        videoId = d.videoId;
        lines = d.lines || [];
        info = d.info;
        status = { state: 'ready', msg: '' };
        lastIdx = -2;
        if (info?.selfTranslate) selfTranslate();
        break;
      case 'clear':
        liveStop();
        lines = [];
        info = null;
        videoId = null;
        status = { state: 'idle', msg: '' };
        break;
    }
  });

  // ---------- Tự dịch (khi YouTube chặn bản dịch) ----------
  // Chưa có thời gian từng chữ của bản dịch: chia đều theo độ dài chữ trong ~90% dòng.
  function evenWords(text, start, end) {
    const toks = text.split(/\s+/).filter(Boolean);
    const speech = Math.max(0.3, (end - start) * 0.9);
    const weights = toks.map((t) => t.length + 1);
    const total = weights.reduce((a, b) => a + b, 0) || 1;
    let acc = start;
    return toks.map((w, i) => {
      const d = (speech * weights[i]) / total;
      const o = { w, s: acc, e: acc + d };
      acc += d;
      return o;
    });
  }

  const sendBg = (msg) =>
    new Promise((res) => {
      if (!alive()) return res({ ok: false, error: 'Extension vừa được tải lại, hãy F5 trang' });
      try {
        chrome.runtime.sendMessage(msg, (r) =>
          res(chrome.runtime.lastError ? { ok: false, error: chrome.runtime.lastError.message } : r));
      } catch (e) {
        alive();
        res({ ok: false, error: String(e?.message || e) });
      }
    });

  // Hiện phụ đề gốc ngay, rồi dịch từng khối 40 dòng (bắt đầu từ đoạn đang xem)
  // và thay dần vào. Bị huỷ khi đổi video / tải lại (lines đổi sang mảng khác).
  async function selfTranslate() {
    const src = lines;
    const tl = S.targetLang;
    const CH = 40;
    info.trDone = 0;
    info.trTotal = src.length;
    const video = getVideo();
    const first = Math.floor(Math.max(0, findLine(video ? video.currentTime : 0)) / CH) * CH;
    const order = [];
    for (let s = first; s < src.length; s += CH) order.push(s);
    for (let s = 0; s < first; s += CH) order.push(s);

    for (const s of order) {
      const idxs = [];
      for (let i = s; i < Math.min(s + CH, src.length); i++) idxs.push(i);
      const res = await sendBg({ type: 'translate', texts: idxs.map((i) => src[i].text), tl });
      if (lines !== src) return;
      info.provider = res?.provider;
      if (!res?.ok) {
        info.trError = res?.error || 'lỗi không rõ';
        return;
      }
      idxs.forEach((i, k) => {
        const t = res.out[k];
        if (t) src[i] = { start: src[i].start, end: src[i].end, text: t, tr: true, words: evenWords(t, src[i].start, src[i].end) };
      });
      info.trDone += idxs.length;
      lastIdx = -2;
    }
  }

  // ---------- Livestream: đọc phụ đề đang hiện trên player, gom cụm, tự dịch ----------
  // Phụ đề trực tiếp chạy cuộn: dòng trên cùng bị đẩy lên là dòng đã chốt; dòng cuối còn
  // đang mọc thêm chữ, chỉ chốt khi đứng yên ~1.2s. Các mảnh đã chốt được gom thành cụm
  // ~10 từ (hoặc khi người nói ngừng) rồi dịch, sau đó thêm vào lines với thời điểm hiện
  // tại của video, nên lớp phụ đề và TTS ở trên dùng lại được nguyên vẹn.
  let live = null;

  const norm = (t) => (t || '').replace(/\s+/g, ' ').trim();
  const wc = (t) => (t ? t.split(' ').length : 0);

  function liveStop() {
    if (live) clearInterval(live.timer);
    live = null;
  }

  function liveStart() {
    liveStop();
    live = {
      arr: lines,          // mảng lines của phiên live này
      recent: [],          // các dòng hiển thị đã chốt gần đây (chống chốt trùng)
      lastText: '', lastChange: 0, partial: '',
      buf: [], bufAt: 0,   // mảnh chờ gom thành cụm
      queue: Promise.resolve(),
      timer: setInterval(liveTick, 250),
    };
    info.trDone = 0;
    info.trTotal = 0;
  }

  function liveVisualLines() {
    const box = getPlayerEl()?.querySelector('.ytp-caption-window-container');
    if (!box) return [];
    const vis = [...box.querySelectorAll('.caption-visual-line')].map((e) => norm(e.textContent)).filter(Boolean);
    if (vis.length) return vis;
    const seg = norm([...box.querySelectorAll('.ytp-caption-segment')].map((e) => e.textContent).join(' '));
    return seg ? [seg] : [];
  }

  // Chốt một dòng hiển thị: nếu trước đó đã chốt một phần đầu của nó thì chỉ lấy phần thêm.
  function liveCommit(text) {
    // So theo từ: phụ đề tự động hay sửa lại từ cuối ("Spider" -> "Spiderman"), nên cho
    // phép từ cuối của phần đã chốt khác đi, khi đó bỏ qua bản sửa thay vì chốt "man".
    let piece = text;
    if (live.partial) {
      const pw = live.partial.split(' '), tw = text.split(' ');
      let k = 0;
      while (k < pw.length && k < tw.length && pw[k] === tw[k]) k++;
      if (k >= pw.length - 1) piece = tw.slice(pw.length).join(' ');
    }
    live.partial = '';
    live.recent.push(text);
    if (live.recent.length > 8) live.recent.shift();
    if (piece) {
      if (!live.buf.length) live.bufAt = Date.now();
      live.buf.push(piece);
    }
  }

  function liveTick() {
    if (!live || lines !== live.arr) return liveStop();
    if (!alive()) return;
    if (!S.enabled) return; // đang tắt: không bật CC, không gọi dịch
    const now = Date.now();
    // YouTube hay tự tắt CC lại theo thiết lập của người dùng khi luồng bắt đầu: giữ CC bật.
    if (now - (live.ccAt || 0) > 3000) {
      live.ccAt = now;
      const btn = getPlayerEl()?.querySelector('.ytp-subtitles-button');
      if (btn && btn.getAttribute('aria-pressed') === 'false') btn.click();
    }
    const vis = liveVisualLines();

    // Các dòng phía trên dòng cuối đã cố định
    for (const l of vis.slice(0, -1)) {
      if (!live.recent.includes(l)) liveCommit(l);
    }
    // Dòng cuối: chờ đứng yên rồi chốt phần đã có
    const last = vis[vis.length - 1] || '';
    if (last !== live.lastText) {
      live.lastText = last;
      live.lastChange = now;
    } else if (last && now - live.lastChange > 1200 && !live.recent.includes(last) && last !== live.partial) {
      liveCommit(last);
      live.recent.pop(); // dòng này còn có thể mọc thêm chữ: chưa coi là chốt hẳn
      live.partial = last;
    }

    // Gom cụm: đủ ~10 từ, có dấu kết câu, hoặc đã chờ quá 2.5s
    const text = norm(live.buf.join(' '));
    if (text && (wc(text) >= 10 || /[.?!。]$/.test(text) || now - live.bufAt > 2500)) {
      live.buf = [];
      liveEmit(text);
    }
  }

  // Phụ đề truyền hình thường viết HOA toàn bộ: đưa về chữ thường, viết hoa đầu câu,
  // để bản dịch không ra toàn chữ hoa.
  function sentenceCase(text) {
    const letters = text.replace(/[^A-Za-z]/g, '');
    if (letters.length < 4 || letters.replace(/[^A-Z]/g, '').length / letters.length < 0.8) return text;
    return text
      .toLowerCase()
      .replace(/(^|[.?!]\s+|>>\s*)([a-z])/g, (_, a, b) => a + b.toUpperCase())
      .replace(/\bi\b/g, 'I')
      .replace(/\bi'(m|ll|ve|d)\b/g, "I'$1");
  }

  function liveEmit(text) {
    text = sentenceCase(text);
    const arr = live.arr;
    const tl = S.targetLang;
    info.trTotal = (info.trTotal || 0) + 1;
    live.queue = live.queue.then(async () => {
      let out = text, ok = false;
      if (tl === 'en') ok = true;
      else {
        const res = await sendBg({ type: 'translate', texts: [text], tl });
        info.provider = res?.provider;
        if (res?.ok && res.out?.[0]) { out = res.out[0]; ok = true; info.trError = null; }
        else info.trError = res?.error || 'lỗi không rõ';
      }
      if (lines !== arr) return;
      info.trDone = (info.trDone || 0) + 1;
      const video = getVideo();
      if (!video) return;
      const start = video.currentTime;
      // Tua lùi trong livestream: bắt đầu danh sách mới để giữ thứ tự thời gian
      if (arr.length && start < arr[arr.length - 1].start) arr.length = 0;
      const end = start + Math.min(8, Math.max(2.5, wc(out) * 0.45));
      arr.push({ start, end, text: out, tr: ok, words: evenWords(out, start, end) });
      lastIdx = -2;
    });
  }

  // ---------- Tin nhắn từ popup ----------
  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg?.type === 'getStatus') {
      sendResponse({ status, info, count: lines.length, videoId, tts: ttsState });
    } else if (msg?.type === 'reload') {
      lines = [];
      status = { state: 'loading', msg: 'Đang tải lại…' };
      toPage('reload');
      sendResponse({ ok: true });
    }
  });

  // Alt+V: bật/tắt nhanh
  window.addEventListener('keydown', (e) => {
    if (e.altKey && !e.ctrlKey && !e.metaKey && e.code === 'KeyV') {
      if (!alive()) return;
      chrome.storage.local.set(R.master ? { enabled: !R.enabled } : { master: true, enabled: true });
      e.preventDefault();
    }
  }, true);

  // ---------- Vẽ phụ đề ----------
  let overlay = null, curEl = null, nextEl = null;
  let wordEls = [];
  let lastIdx = -2;
  let lastFont = 0;

  function ensureOverlay(player) {
    if (overlay && overlay.parentNode === player) return;
    overlay = document.createElement('div');
    overlay.className = 'vks-overlay';
    curEl = document.createElement('div');
    curEl.className = 'vks-line vks-cur';
    nextEl = document.createElement('div');
    nextEl.className = 'vks-line vks-next';
    overlay.append(curEl, nextEl);
    player.appendChild(overlay);
    lastIdx = -2;
    lastFont = 0;
  }

  // chỉ số dòng cuối cùng có start <= t
  function findLine(t) {
    let lo = 0, hi = lines.length - 1, ans = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (lines[mid].start <= t) { ans = mid; lo = mid + 1; } else hi = mid - 1;
    }
    return ans;
  }

  function renderLine(idx, upcomingIdx) {
    curEl.textContent = '';
    wordEls = [];
    if (idx >= 0) {
      lines[idx].words.forEach((w, k) => {
        if (k) curEl.appendChild(document.createTextNode(' '));
        const sp = document.createElement('span');
        sp.className = 'vks-w';
        sp.textContent = w.w;
        curEl.appendChild(sp);
        wordEls.push(sp);
      });
      curEl.style.display = '';
    } else {
      curEl.style.display = 'none';
    }
    const nx = lines[upcomingIdx];
    if (S.showNext && idx >= 0 && nx) {
      nextEl.textContent = nx.text;
      nextEl.style.display = '';
    } else {
      nextEl.textContent = '';
      nextEl.style.display = 'none';
    }
  }

  // ---------- TTS (đọc phụ đề, tts.hichinese.net qua background.js) ----------
  // Đọc dòng khi video chạy tới dòng đó. Nếu câu trước chưa đọc xong thì xếp hàng
  // câu mới; câu đã trôi qua quá 1.5s thì bỏ để không lệch xa video.
  const ttsCache = new Map(); // `${voice}|${text}` -> Promise<blobUrl|null>
  const audio = new Audio();
  audio.preservesPitch = true;
  let ttsPlayingIdx = -1, ttsPendingIdx = -1, ttsLastIdx = -1, ttsLines = null;
  let ttsBaseVol = null; // âm lượng video trước khi giảm
  let ttsState = { state: 'off', msg: '' };

  function ttsApplyAudio() {
    audio.volume = Math.min(1, Math.max(0, Number(S.ttsVolume)));
    audio.playbackRate = Math.min(2, Math.max(0.5, Number(S.ttsRate) || 1));
  }
  ttsApplyAudio();

  // ---------- Xử lý tiếng video gốc bằng Web Audio ----------
  // video -> dry ---------------------------------------> loa   (tiếng gốc)
  //       -> (L - R) + bass(L+R < 160Hz) -> wet -------> loa   (bỏ giọng ở giữa)
  // Giọng thoại thường nằm giữa 2 kênh nên L-R gần như mất giọng, còn nhạc/hiệu ứng.
  // Chrome áp volume/muted của <video> trước nguồn này nên thanh âm lượng YouTube vẫn đúng.
  // Chỉ nối khi AudioContext đang chạy (đã có thao tác người dùng), tránh làm video câm.
  let fx = null; // { ctx, video, dry, wet }
  function getFx(video) {
    if (fx?.video === video) {
      if (fx.ctx.state === 'suspended') fx.ctx.resume().catch(() => {});
      return fx.ctx.state === 'running' ? fx : null;
    }
    if (fx) return null; // YouTube đổi thẻ video: dùng cách giảm volume
    if (!navigator.userActivation?.hasBeenActive) return null;
    try {
      const ctx = new AudioContext();
      if (ctx.state !== 'running') { ctx.close(); return null; }
      const src = ctx.createMediaElementSource(video);
      const dry = ctx.createGain();
      const wet = ctx.createGain();
      wet.gain.value = 0;
      src.connect(dry).connect(ctx.destination);

      const split = ctx.createChannelSplitter(2);
      const inv = ctx.createGain();
      inv.gain.value = -1;
      const side = ctx.createGain();
      side.channelCount = 1;
      side.channelCountMode = 'explicit';
      side.gain.value = 1.4;
      src.connect(split);
      split.connect(side, 0);
      split.connect(inv, 1).connect(side);
      const bass = ctx.createBiquadFilter();
      bass.type = 'lowpass';
      bass.frequency.value = 160;
      src.connect(bass);
      side.connect(wet);
      bass.connect(wet);
      wet.connect(ctx.destination);
      fx = { ctx, video, dry, wet };
      return fx;
    } catch {
      return null;
    }
  }

  const ramp = (param, v, ctx) => param.setTargetAtTime(v, ctx.currentTime, 0.08);

  function duck(video, on) {
    if (!video) return;
    const level = Math.min(1, Math.max(0, Number(S.ttsDuck)));
    const f = (on && (level < 1 || S.voiceCut)) || fx?.video === video ? getFx(video) : null;
    if (f) {
      // Có Web Audio: chuyển mượt, không đụng vào video.volume
      if (ttsBaseVol != null) { video.volume = ttsBaseVol; ttsBaseVol = null; }
      ramp(f.dry.gain, on ? (S.voiceCut ? 0 : level) : 1, f.ctx);
      ramp(f.wet.gain, on && S.voiceCut ? level : 0, f.ctx);
      return;
    }
    if (on && level < 1) {
      if (ttsBaseVol == null) ttsBaseVol = video.volume;
      video.volume = ttsBaseVol * level;
    } else if (!on && ttsBaseVol != null) {
      video.volume = ttsBaseVol;
      ttsBaseVol = null;
    }
  }

  function ttsStop() {
    audio.pause();
    audio.removeAttribute('src');
    audio.load();
    ttsPlayingIdx = ttsPendingIdx = -1;
    duck(getVideo(), false);
  }

  function ttsReset() {
    ttsStop();
    for (const p of ttsCache.values()) p.then((u) => u && URL.revokeObjectURL(u));
    ttsCache.clear();
    ttsLastIdx = -1;
  }

  // Dòng không có lời: chỉ gồm thẻ [Nhạc] / [Music] / (Vỗ tay)…, hoặc lời bài hát có ♪.
  const NOTE = /[♪♫♬🎵🎶]/u;
  const isMusic = (L) =>
    !!L && (NOTE.test(L.text) || !L.text.replace(/\[[^\]]*\]|\([^)]*\)|【[^】]*】|（[^）]*）/g, '').replace(/[\s\-–—.,:;!?…]/g, ''));

  // Chỉ đọc dòng có lời và đã là tiếng Việt (dòng chưa tự dịch xong vẫn là tiếng gốc thì bỏ qua).
  // Làm sạch câu trước khi đọc: bỏ dấu đổi người nói ">>" (kể cả bản dịch thành "»" hay
  // "&gt;&gt;"), thẻ [Nhạc]/(cười), ký hiệu ♪, gạch đầu dòng hội thoại.
  const ttsText = (text) =>
    text
      .replace(/&gt;|&lt;/gi, ' ')
      .replace(/[<>«»›‹]+/g, ' ')
      .replace(/\[[^\]]*\]|\([^)]*\)|【[^】]*】|（[^）]*）/g, ' ')
      .replace(/[♪♫♬🎵🎶]/gu, ' ')
      .replace(/(^|\s)[-–—]+(?=\s)/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

  const speakable = (L) => L && !isMusic(L) && (!info?.selfTranslate || L.tr) && !!ttsText(L.text);

  // ---------- Chế độ tắt tiếng YouTube ----------
  let weMuted = false; // chỉ mở lại tiếng nếu chính extension đã tắt
  function setMute(video, want) {
    if (!video) return;
    if (want) {
      if (!video.muted) { video.muted = true; weMuted = true; }
    } else if (weMuted) {
      video.muted = false;
      weMuted = false;
    }
  }
  // Tắt tiếng, trừ khi đang ở dòng [Nhạc] / ♪ thì mở. Khoảng trống giữa các dòng vẫn tắt.
  function muteTick(video, t) {
    if (!S.muteVideo) return setMute(video, false);
    const i = findLine(t);
    const cur = i >= 0 && t < lines[i].end ? lines[i] : null;
    setMute(video, !isMusic(cur));
  }

  function ttsGet(text) {
    const key = `${S.ttsVoice}|${text}`;
    if (!ttsCache.has(key)) {
      const p = sendBg({ type: 'tts', text, voice: S.ttsVoice }).then((r) => {
        if (!r?.ok) {
          ttsState = { state: 'error', msg: r?.error || 'TTS lỗi' };
          ttsCache.delete(key); // cho phép thử lại sau
          return null;
        }
        ttsState = { state: 'ok', msg: '' };
        const bin = atob(r.b64);
        const buf = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) buf[i] = bin.charCodeAt(i);
        return URL.createObjectURL(new Blob([buf], { type: r.mime || 'audio/wav' }));
      });
      ttsCache.set(key, p);
      // Giữ tối đa 40 câu trong bộ nhớ (mỗi câu WAV vài trăm KB).
      while (ttsCache.size > 40) {
        const [k0, p0] = ttsCache.entries().next().value;
        ttsCache.delete(k0);
        p0.then((u) => u && setTimeout(() => URL.revokeObjectURL(u), 30000));
      }
    }
    return ttsCache.get(key);
  }

  // Tải trước vài câu sắp tới (server xử lý từng câu một).
  function ttsPrefetch(from) {
    for (let k = from; k < Math.min(lines.length, from + 3); k++) {
      if (speakable(lines[k])) ttsGet(ttsText(lines[k].text));
    }
  }

  async function ttsPlay(idx, video) {
    const L = lines[idx];
    ttsPlayingIdx = idx;
    const url = await ttsGet(ttsText(L.text));
    if (ttsPlayingIdx !== idx || lines !== ttsLines) return;
    const t = video.currentTime + Number(S.offset || 0);
    if (!url || video.paused || t > L.end + 1.5) { ttsPlayingIdx = -1; return ttsNext(video); }
    audio.src = url;
    ttsApplyAudio();
    duck(video, true);
    audio.play().catch(() => { ttsPlayingIdx = -1; });
  }

  function ttsNext(video) {
    const n = ttsPendingIdx;
    ttsPendingIdx = -1;
    if (n >= 0) ttsPlay(n, video);
    else duck(video, false);
  }

  audio.addEventListener('ended', () => {
    ttsPlayingIdx = -1;
    ttsNext(getVideo());
  });

  function ttsTick(video, t) {
    if (!S.ttsEnabled || !S.ttsKey || S.targetLang !== 'vi') {
      if (ttsPlayingIdx >= 0 || !audio.paused) ttsStop();
      ttsState = { state: 'off', msg: '' };
      return;
    }
    if (ttsState.state === 'off') ttsState = { state: 'ok', msg: '' };
    if (lines !== ttsLines) {
      // Video khác (hoặc tải lại) thì xoá bộ nhớ tạm; còn khi chỉ đang tự dịch thì mảng giữ nguyên.
      ttsReset();
      ttsLines = lines;
    }

    if (video.paused || video.seeking) {
      if (!audio.paused) audio.pause();
      return;
    }
    if (audio.paused && audio.src && ttsPlayingIdx >= 0 && !audio.ended) audio.play().catch(() => {});

    const i = findLine(t);
    const cur = i >= 0 && t < lines[i].end ? i : -1;
    // tua: nhảy quá xa thì bỏ câu đang đọc
    if (ttsLastIdx >= 0 && (i < ttsLastIdx - 1 || i > ttsLastIdx + 3)) { ttsStop(); ttsLastIdx = -1; }
    if (cur < 0 || cur === ttsLastIdx) return;
    ttsLastIdx = cur;
    ttsPrefetch(cur + 1);
    if (!speakable(lines[cur])) return;
    if (ttsPlayingIdx >= 0) ttsPendingIdx = cur;
    else ttsPlay(cur, video);
  }

  // TTS chạy bằng setInterval thay vì requestAnimationFrame: rAF dừng hẳn khi tab bị ẩn,
  // còn timer của tab đang phát âm thanh thì Chrome không bóp nên vẫn đọc khi sang tab khác.
  // ---------- Chặn quảng cáo ----------
  // Quảng cáo video: bấm "Bỏ qua" nếu có; nếu chưa có nút thì tắt tiếng, chạy 16x và tua
  // tới cuối. Hết quảng cáo thì trả lại tiếng và tốc độ cũ.
  let adSaved = null; // { muted, rate } trước khi xử lý quảng cáo
  const SKIP_BTN = [
    '.ytp-skip-ad-button', '.ytp-ad-skip-button', '.ytp-ad-skip-button-modern',
    '.ytp-ad-skip-button-container button', '.ytp-ad-skip-button-slot button',
    '[id^="skip-button"] button', 'button[class*="skip-ad"]', 'button[class*="ad-skip"]',
  ].join(',');
  const AD_UI = '.ytp-ad-player-overlay, .ytp-ad-player-overlay-layout';
  const visible = (el) => !!el && el.offsetParent !== null;

  // YouTube hay đổi class: ngoài ad-showing thì xét thêm các lớp giao diện quảng cáo đang hiện.
  const isAdPlaying = (player) =>
    player.classList.contains('ad-showing') ||
    player.classList.contains('ad-interrupting') ||
    [...player.querySelectorAll(AD_UI)].some(visible);

  function findSkip(player) {
    const list = [...player.querySelectorAll(SKIP_BTN)];
    // Dự phòng: nút trong khu quảng cáo có chữ/nhãn "Bỏ qua" / "Skip"
    for (const b of player.querySelectorAll('.video-ads button, .ytp-ad-module button, [class*="ytp-ad"] button')) {
      const label = `${b.className} ${b.getAttribute('aria-label') || ''} ${b.textContent || ''}`;
      if (/skip|bỏ qua/i.test(label)) list.push(b);
    }
    return list.find(visible) || null;
  }

  function press(el) {
    const r = el.getBoundingClientRect();
    const o = { bubbles: true, cancelable: true, composed: true, clientX: r.x + r.width / 2, clientY: r.y + r.height / 2 };
    for (const t of ['pointerover', 'pointerdown', 'mousedown', 'pointerup', 'mouseup']) {
      el.dispatchEvent(new (t.startsWith('pointer') ? PointerEvent : MouseEvent)(t, o));
    }
    el.click();
  }

  let adLogged = false;
  function skipAd(player, video) {
    if (!adSaved) adSaved = { muted: video.muted, rate: video.playbackRate };
    const btn = findSkip(player);
    if (!adLogged) {
      adLogged = true;
      // Thông tin để chẩn đoán khi YouTube đổi giao diện quảng cáo (xem trong Console của trang).
      console.info('[VKS-ad]', {
        classes: player.className.match(/ad-\S+/g),
        duration: video.duration,
        skipButton: btn ? `${btn.tagName}.${btn.className}` : null,
        adButtons: [...player.querySelectorAll('[class*="ytp-ad"] button, .video-ads button')].map((b) => `${b.className} | ${(b.textContent || '').trim().slice(0, 20)}`),
      });
    }
    if (btn) press(btn);
    video.muted = true;
    if (video.playbackRate !== 16) video.playbackRate = 16;
    if (isFinite(video.duration) && video.duration > 0 && video.currentTime < video.duration - 0.2) {
      video.currentTime = video.duration - 0.1;
    }
  }

  function adDone(video) {
    adLogged = false;
    if (!adSaved || !video) return;
    video.muted = adSaved.muted;
    video.playbackRate = adSaved.rate === 16 ? 1 : adSaved.rate;
    adSaved = null;
  }

  function shutdown() {
    clearInterval(ticker);
    const video = getVideo();
    try { ttsStop(); } catch {}
    try { setMute(video, false); adDone(video); } catch {}
    try { fx?.dry.gain.setValueAtTime(1, fx.ctx.currentTime); fx?.wet.gain.setValueAtTime(0, fx.ctx.currentTime); } catch {}
    overlay?.remove();
    menuBtn?.remove();
    menuEl?.remove();
    document.documentElement.classList.remove('vks-hide-native', 'vks-noads');
  }

  const ticker = setInterval(() => {
    if (!alive()) return;
    const player = getPlayerEl();
    const video = player?.querySelector('video');
    if (S.blockAds && video && isAdPlaying(player)) {
      skipAd(player, video);
      if (!audio.paused) audio.pause();
      return;
    }
    adDone(video);
    const active = !!(S.enabled && lines.length && player && video && isVideoPage());
    if (!active) {
      if (ttsPlayingIdx >= 0 || !audio.paused) ttsStop();
      setMute(video, false);
      return;
    }
    if (player.classList.contains('ad-showing')) {
      if (!audio.paused) audio.pause();
      setMute(video, false);
      return;
    }
    const t = video.currentTime + Number(S.offset || 0);
    muteTick(video, t);
    ttsTick(video, t);
  }, 100);

  // ---------- Nút "VI" trên player + menu bật/tắt nhanh ----------
  // Trạng thái lưu trong chrome.storage.local (chung với popup) nên được nhớ lâu dài.
  const MENU_ITEMS = [
    ['master', 'Bật extension'],
    ['enabled', 'Phụ đề dịch (karaoke)'],
    ['ttsEnabled', 'Đọc phụ đề (TTS)'],
    ['voiceCut', 'Lọc giọng gốc khi đọc'],
    ['muteVideo', 'Tắt tiếng YouTube (trừ [Nhạc])'],
    ['blockAds', 'Chặn quảng cáo'],
  ];
  let menuBtn = null, menuEl = null;

  // YouTube bật Trusted Types: không dùng innerHTML, tạo phần tử thủ công.
  const el = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text) e.textContent = text;
    return e;
  };

  // Chặn click lan xuống player (YouTube sẽ hiểu là bấm play/pause).
  const swallow = (el) =>
    ['click', 'mousedown', 'mouseup', 'pointerdown', 'pointerup', 'dblclick'].forEach((t) =>
      el.addEventListener(t, (e) => e.stopPropagation()));

  function menuRefresh() {
    if (menuBtn) {
      menuBtn.classList.toggle('vks-on', !!S.enabled);
      menuBtn.title = `Karaoke Sub: ${!R.master ? 'đang tắt toàn bộ' : S.enabled ? 'đang bật' : 'phụ đề đang tắt'} (Alt+V)`;
    }
    if (!menuEl) return;
    for (const row of menuEl.querySelectorAll('[data-k]')) {
      const k = row.dataset.k;
      row.classList.toggle('vks-checked', !!R[k]);
      row.setAttribute('aria-checked', String(!!R[k]));
      row.classList.toggle('vks-disabled', k !== 'master' && !R.master);
      const note = row.querySelector('.vks-note');
      if (note) note.textContent = k === 'ttsEnabled' && !S.ttsKey ? 'chưa có key' : '';
    }
  }

  function menuToggle(show) {
    if (!menuEl) return;
    const open = show ?? menuEl.hidden;
    menuEl.hidden = !open;
    if (open) menuRefresh();
  }

  function ensureMenu(player) {
    if (menuBtn?.isConnected && menuEl?.parentNode === player) return;
    menuBtn?.remove();
    menuEl?.remove();

    menuBtn = document.createElement('button');
    menuBtn.className = 'ytp-button vks-btn';
    menuBtn.setAttribute('aria-label', 'Karaoke Sub');
    menuBtn.appendChild(el('span', 'vks-btn-label', 'VI'));
    swallow(menuBtn);
    menuBtn.addEventListener('click', () => menuToggle());

    menuEl = document.createElement('div');
    menuEl.className = 'vks-menu';
    menuEl.hidden = true;
    menuEl.setAttribute('role', 'menu');
    swallow(menuEl);
    for (const [k, label] of MENU_ITEMS) {
      const row = document.createElement('div');
      row.className = 'vks-item';
      row.dataset.k = k;
      row.setAttribute('role', 'menuitemcheckbox');
      row.append(el('span', 'vks-label', label), el('span', 'vks-note'), el('span', 'vks-switch'));
      row.addEventListener('click', () => {
        if (!alive()) return;
        chrome.storage.local.set({ [k]: !R[k] });
      });
      menuEl.appendChild(row);
    }

    // Trang xem thường: đặt cạnh các nút bên phải thanh điều khiển. Shorts: nút nổi góc trên.
    const right = player.querySelector('.ytp-right-controls');
    if (right) right.prepend(menuBtn);
    else { menuBtn.classList.add('vks-btn-float'); player.appendChild(menuBtn); }
    player.appendChild(menuEl);
    menuRefresh();
  }

  document.addEventListener('click', (e) => {
    if (menuEl && !menuEl.hidden && !menuEl.contains(e.target) && !menuBtn?.contains(e.target)) menuToggle(false);
  }, true);

  function frame() {
    if (dead) return;
    requestAnimationFrame(frame);

    const player = getPlayerEl();
    const video = player?.querySelector('video');
    if (player && isVideoPage()) ensureMenu(player);
    const active = !!(S.enabled && lines.length && player && video && isVideoPage());

    document.documentElement.classList.toggle('vks-hide-native', active && S.hideNative);
    if (!active) {
      if (overlay) overlay.style.display = 'none';
      return;
    }

    ensureOverlay(player);
    if (player.classList.contains('ad-showing')) {
      overlay.style.display = 'none';
      return;
    }
    overlay.style.display = '';

    const font = Math.round((S.fontSize * player.clientHeight) / 720);
    if (font !== lastFont && font > 0) {
      overlay.style.fontSize = font + 'px';
      lastFont = font;
    }

    const t = video.currentTime + Number(S.offset || 0);
    const i = findLine(t);
    let idx = -1;
    if (i >= 0 && t < lines[i].end) idx = i;
    else if (i + 1 < lines.length && lines[i + 1].start - t < 1.0) idx = i + 1; // hiện trước 1s

    if (idx !== lastIdx) {
      renderLine(idx, idx + 1);
      lastIdx = idx;
    }

    if (idx >= 0) {
      const ws = lines[idx].words;
      for (let k = 0; k < ws.length; k++) {
        const w = ws[k];
        const p = t <= w.s ? 0 : t >= w.e ? 100 : ((t - w.s) / (w.e - w.s)) * 100;
        const ps = p.toFixed(1);
        const el = wordEls[k];
        if (el && el._p !== ps) {
          el._p = ps;
          el.style.setProperty('--p', ps + '%');
        }
      }
    }
  }

  requestAnimationFrame(frame);
})();
