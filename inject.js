// inject.js — chạy trong MAIN world của trang YouTube (đọc được biến/API của player).
// Nhiệm vụ: tìm track phụ đề, tải về (dịch sang ngôn ngữ đích nếu cần), chuẩn hoá
// thành danh sách dòng + thời gian từng chữ, rồi gửi sang content.js qua postMessage.
(() => {
  if (window.__vksInjected) return;
  window.__vksInjected = true;

  const SRC_PAGE = 'VKS_PAGE'; // tin nhắn từ script này
  const SRC_CS = 'VKS_CS';     // tin nhắn từ content.js

  const origFetch = window.fetch.bind(window);
  // videoId -> URL timedtext mà chính player đã gọi. YouTube giờ bắt buộc token `pot`
  // (gắn với từng video); URL không có pot chỉ trả về rỗng nên không dùng được.
  const capturedUrls = new Map();
  const hasPot = (url) => { try { return new URL(url).searchParams.has('pot'); } catch { return false; } };
  const potUrl = (vid) => { const u = capturedUrls.get(vid); return u && hasPot(u) ? u : null; };
  // video đang chờ token (lần tải trước thất bại) -> tự tải lại khi bắt được URL có pot
  let waitingVid = null;

  let targetLang = 'vi';
  let currentVid = null;
  let loadToken = 0;

  const post = (type, payload = {}) =>
    window.postMessage({ source: SRC_PAGE, type, ...payload }, '*');
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  // ---------- Bắt URL timedtext do player tự gọi ----------
  function capture(rawUrl) {
    if (!rawUrl) return;
    const s = String(rawUrl);
    if (!s.includes('/api/timedtext')) return;
    try {
      const u = new URL(s, location.origin);
      const v = u.searchParams.get('v');
      if (!v) return;
      const pot = u.searchParams.has('pot');
      // Không để URL thiếu pot ghi đè URL đã có pot.
      if (pot || !potUrl(v)) capturedUrls.set(v, u.toString());
      if (pot && v === waitingVid) {
        waitingVid = null;
        setTimeout(() => { if (v === currentVid) { currentVid = null; tick(); } }, 0);
      }
    } catch {}
  }

  window.fetch = function (input, init) {
    try {
      capture(input instanceof Request ? input.url : input?.href || input);
    } catch {}
    return origFetch(input, init);
  };

  const origOpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url) {
    try { capture(url?.href || url); } catch {}
    return origOpen.apply(this, arguments);
  };

  // ---------- Player helpers ----------
  // Trang Shorts dùng player riêng (#shorts-player); #movie_player vẫn có nhưng bị ẩn.
  const isShorts = () => location.pathname.startsWith('/shorts/');
  const getPlayer = () => document.getElementById(isShorts() ? 'shorts-player' : 'movie_player');

  function getVideoIdFromUrl() {
    const path = location.pathname;
    if (path === '/watch') return new URLSearchParams(location.search).get('v');
    const m = path.match(/^\/(?:shorts|live)\/([\w-]{6,})/);
    if (m) return m[1];
    // Trang live của kênh (/@kenh/live, /channel/.../live): địa chỉ không chứa mã video,
    // lấy từ player.
    if (/^\/(@[^/]+|channel\/[^/]+|c\/[^/]+|user\/[^/]+)\/live\/?$/.test(path)) {
      try { return getPlayer()?.getVideoData?.()?.video_id || null; } catch { return null; }
    }
    return null;
  }

  function getPlayerResponse(vid) {
    const p = getPlayer();
    let r = null;
    try { r = p?.getPlayerResponse?.(); } catch {}
    if (r?.videoDetails?.videoId === vid) return r;
    r = window.ytInitialPlayerResponse;
    if (r?.videoDetails?.videoId === vid) return r;
    return null;
  }

  const trackName = (t) =>
    t?.name?.simpleText ||
    t?.name?.runs?.map((x) => x.text).join('') ||
    t?.languageCode ||
    '?';

  const baseLang = (c) => (c || '').toLowerCase().split('-')[0];

  // Ưu tiên: phụ đề thủ công đúng ngôn ngữ > tự động đúng ngôn ngữ >
  // dịch từ phụ đề thủ công (tiếng Anh trước) > dịch từ phụ đề tự động.
  function pickTrack(tracks, target) {
    const same = tracks.filter((t) => baseLang(t.languageCode) === baseLang(target));
    const manualSame = same.find((t) => t.kind !== 'asr');
    if (manualSame) return { track: manualSame, tlang: null };
    const asrSame = same.find((t) => t.kind === 'asr');
    if (asrSame) return { track: asrSame, tlang: null };

    const tr = tracks.filter((t) => t.isTranslatable !== false);
    const src =
      tr.find((t) => t.kind !== 'asr' && baseLang(t.languageCode) === 'en') ||
      tr.find((t) => t.kind !== 'asr') ||
      tr.find((t) => baseLang(t.languageCode) === 'en') ||
      tr[0];
    return src ? { track: src, tlang: target } : null;
  }

  // Lấy baseUrl (đã ký) của track, ép json3, thêm tlang, và mượn các tham số
  // còn thiếu (pot, c, cver...) từ URL mà player đã gọi.
  function buildUrl(track, tlang, borrowFrom) {
    const u = new URL(track.baseUrl, location.origin);
    u.searchParams.set('fmt', 'json3');
    if (tlang) u.searchParams.set('tlang', tlang);
    else u.searchParams.delete('tlang');
    if (borrowFrom) {
      try {
        const b = new URL(borrowFrom);
        for (const [k, v] of b.searchParams) {
          if (k === 'tlang' || k === 'fmt') continue;
          if (!u.searchParams.has(k)) u.searchParams.set(k, v);
        }
      } catch {}
    }
    return u.toString();
  }

  async function fetchJson3(url) {
    try {
      const r = await origFetch(url, { credentials: 'include' });
      if (!r.ok) return null;
      const txt = await r.text();
      if (!txt.trim()) return null;
      const data = JSON.parse(txt);
      return data?.events?.length ? data : null;
    } catch {
      return null;
    }
  }

  // Bắt player tự tải phụ đề để YouTube sinh URL có token pot.
  async function triggerPlayerCaptions(track, vid) {
    const player = getPlayer();
    try { player?.loadModule?.('captions'); } catch {}
    try {
      const opt = { languageCode: track.languageCode };
      if (track.kind) opt.kind = track.kind;
      player?.setOption?.('captions', 'track', opt);
    } catch {}
    for (let i = 0; i < 15 && !potUrl(vid); i++) await sleep(200);

    if (!potUrl(vid)) {
      // Bật CC; nếu CC đã bật sẵn thì tắt rồi bật lại để player gọi lại timedtext.
      const btn = getPlayer()?.querySelector('.ytp-subtitles-button');
      if (btn) {
        if (btn.getAttribute('aria-pressed') === 'true') {
          btn.click();
          await sleep(300);
        }
        btn.click();
      }
    }
    for (let i = 0; i < 40 && !potUrl(vid); i++) await sleep(200);
    return potUrl(vid);
  }

  // Bật CC cho livestream. Trả về false nếu luồng không có phụ đề trực tiếp: khi đó player
  // không có track phụ đề nào (getOption('captions','track') rỗng) dù đã nạp module.
  async function enableLiveCaptions() {
    const player = getPlayer();
    const track = () => { try { return player?.getOption?.('captions', 'track'); } catch { return null; } };
    try { player?.loadModule?.('captions'); } catch {}
    for (let i = 0; i < 40; i++) {
      const btn = player?.querySelector('.ytp-subtitles-button');
      // bấm cách nhau 1.5s để không bật/tắt liên tục khi player cập nhật nút chậm
      if (i % 6 === 0 && btn && btn.getAttribute('aria-pressed') === 'false') btn.click();
      if (track()?.languageCode) return true;
      await sleep(250);
    }
    return false;
  }

  // ---------- Chuẩn hoá json3 -> dòng + chữ có thời gian ----------
  function makeWords(L, end) {
    const timed = L.segs.length > 1 && L.segs.some((s) => s.off != null);
    if (timed) {
      // Phụ đề tự động (ASR) có sẵn thời điểm từng chữ.
      const ws = [];
      for (const s of L.segs) {
        const t0 = L.start + (s.off || 0);
        s.text.trim().split(/\s+/).filter(Boolean).forEach((w) => ws.push({ w, s: t0 }));
      }
      for (let i = 0; i < ws.length; i++) {
        const nx = ws[i + 1];
        ws[i].e = nx
          ? Math.max(nx.s, ws[i].s + 0.05)
          : Math.max(ws[i].s + 0.3, Math.min(end, ws[i].s + 1.0));
      }
      return ws;
    }
    // Không có thời gian từng chữ (phụ đề thủ công / bản dịch):
    // chia đều theo độ dài chữ trong ~90% thời lượng dòng.
    const toks = L.text.split(' ').filter(Boolean);
    const speech = Math.max(0.3, (end - L.start) * 0.9);
    const weights = toks.map((t) => t.length + 1);
    const total = weights.reduce((a, b) => a + b, 0) || 1;
    let acc = L.start;
    return toks.map((w, i) => {
      const d = (speech * weights[i]) / total;
      const o = { w, s: acc, e: acc + d };
      acc += d;
      return o;
    });
  }

  function buildLines(data) {
    const raw = [];
    for (const ev of data.events || []) {
      if (!ev.segs || ev.aAppend) continue;
      const start = (ev.tStartMs || 0) / 1000;
      const dur = (ev.dDurationMs || 0) / 1000;
      const segs = ev.segs.map((s) => ({
        text: (s.utf8 || '').replace(/\n/g, ' '),
        off: s.tOffsetMs != null ? s.tOffsetMs / 1000 : null,
      }));
      const text = segs.map((s) => s.text).join('').replace(/\s+/g, ' ').trim();
      if (!text) continue;
      raw.push({ start, dur, segs, text });
    }
    raw.sort((a, b) => a.start - b.start);

    const lines = [];
    for (let i = 0; i < raw.length; i++) {
      const L = raw[i];
      const next = raw[i + 1];
      let end = L.start + (L.dur || 2);
      // Phụ đề tự động hay chồng lên nhau: cắt dòng khi dòng sau bắt đầu.
      if (next && next.start < end) end = Math.max(next.start, L.start + 0.3);
      lines.push({ start: L.start, end, text: L.text, words: makeWords(L, end) });
    }
    return lines;
  }

  // ---------- Luồng chính ----------
  async function load(vid, token) {
    const stale = () => token !== loadToken;
    if (waitingVid !== vid) waitingVid = null;
    const status = (state, msg) => post('status', { videoId: vid, state, msg });

    status('loading', 'Đang tìm phụ đề…');

    let pr = null;
    // Chờ lâu hơn: khi đang chạy quảng cáo player chưa trả về thông tin video chính.
    for (let i = 0; i < 150 && !(pr = getPlayerResponse(vid)); i++) {
      await sleep(200);
      if (stale()) return;
    }
    if (!pr) return status('error', 'Không đọc được thông tin video');

    // Livestream: phụ đề đi kèm luồng video, không có file timedtext để tải.
    // Bật CC trên player rồi để content.js đọc chữ đang hiện và tự dịch.
    if (pr.videoDetails?.isLive) {
      const ok = await enableLiveCaptions();
      if (stale()) return;
      if (!ok) return status('none', 'Livestream này không có phụ đề trực tiếp (nút CC báo "Không có phụ đề").');
      return post('live', {
        videoId: vid,
        info: { source: 'Phụ đề trực tiếp', live: true, asr: true, translated: false, selfTranslate: true, target: targetLang },
      });
    }

    const tracks = pr?.captions?.playerCaptionsTracklistRenderer?.captionTracks || [];
    if (!tracks.length) return status('none', 'Video này không có phụ đề nào');

    const pick = pickTrack(tracks, targetLang);
    if (!pick) return status('none', 'Không có phụ đề nào dịch được');

    let data = await fetchJson3(buildUrl(pick.track, pick.tlang, potUrl(vid)));
    if (stale()) return;

    if (!data) {
      status('loading', 'Đang lấy token phụ đề từ player…');
      const cap = await triggerPlayerCaptions(pick.track, vid);
      if (stale()) return;
      if (cap) data = await fetchJson3(buildUrl(pick.track, pick.tlang, cap));
      if (stale()) return;
    }

    // Có token mà vẫn không tải được bản dịch: YouTube chặn dịch tự động (thường là 429).
    // Lấy phụ đề gốc, content.js sẽ tự dịch qua background.js.
    let selfTranslate = false;
    if (!data && pick.tlang && potUrl(vid)) {
      status('loading', 'YouTube chặn bản dịch, đang tải phụ đề gốc…');
      data = await fetchJson3(buildUrl(pick.track, null, potUrl(vid)));
      if (stale()) return;
      selfTranslate = !!data;
    }

    if (!data) {
      waitingVid = vid; // bắt được token sau (vd người dùng bật CC) thì tự tải lại
      return status('error', 'YouTube chưa cấp token phụ đề. Bật nút CC trên player, phụ đề sẽ tự tải lại.');
    }

    const lines = buildLines(data);
    if (!lines.length) return status('none', 'Phụ đề rỗng');

    post('captions', {
      videoId: vid,
      lines,
      info: {
        source: trackName(pick.track),
        sourceLang: pick.track.languageCode,
        asr: pick.track.kind === 'asr',
        translated: !!pick.tlang && !selfTranslate,
        selfTranslate,
        target: targetLang,
      },
    });
  }

  function tick() {
    const vid = getVideoIdFromUrl();
    if (!vid) {
      if (currentVid) {
        currentVid = null;
        loadToken++;
        post('clear');
      }
      return;
    }
    if (vid === currentVid) return;
    currentVid = vid;
    load(vid, ++loadToken);
  }

  window.addEventListener('message', (e) => {
    if (e.source !== window || e.data?.source !== SRC_CS) return;
    const d = e.data;
    if (d.type === 'config' && d.targetLang && d.targetLang !== targetLang) {
      targetLang = d.targetLang;
      currentVid = null;
    }
    if (d.type === 'reload') currentVid = null;
    tick();
  });

  document.addEventListener('yt-navigate-finish', () => setTimeout(tick, 300));
  setInterval(tick, 1000);
  post('hello');

  // Để debug trong DevTools Console: __vksDebug
  window.__vksDebug = { buildLines, pickTrack, buildUrl, capturedUrls };
})();
