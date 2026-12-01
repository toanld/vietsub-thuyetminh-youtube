// search.js — dịch từ khoá trong ô tìm kiếm YouTube sang các ngôn ngữ khác để tìm.
// Gõ (vd tiếng Việt) -> dải bản dịch hiện dưới ô tìm kiếm / dưới gợi ý -> bấm một bản
// dịch là tìm luôn bằng bản dịch đó. Dịch qua background.js (Microsoft nếu có key, nếu
// không thì Google).
(() => {
  const DEF = { master: true, searchTranslate: true, searchLangs: 'en,ja,zh-CN,ko' };
  let S = { ...DEF };

  const LANGS = {
    en: '🇬🇧 English', ja: '🇯🇵 日本語', 'zh-CN': '🇨🇳 中文', 'zh-TW': '🇹🇼 繁中', ko: '🇰🇷 한국어',
    fr: '🇫🇷 Français', de: '🇩🇪 Deutsch', es: '🇪🇸 Español', ru: '🇷🇺 Русский', th: '🇹🇭 ไทย',
    id: '🇮🇩 Indonesia', pt: '🇵🇹 Português', it: '🇮🇹 Italiano', hi: '🇮🇳 हिन्दी', vi: '🇻🇳 Tiếng Việt',
  };

  const on = () => S.master && S.searchTranslate;
  const langs = () => String(S.searchLangs || '').split(/[\s,;]+/).map((x) => x.trim()).filter(Boolean).slice(0, 8);

  try {
    chrome.storage.local.get(DEF, (v) => { S = { ...DEF, ...v }; });
    chrome.storage.onChanged.addListener((ch, area) => {
      if (area !== 'local') return;
      for (const k in ch) if (k in DEF) S[k] = ch[k].newValue;
      if (!on()) hide();
    });
  } catch {}

  const alive = () => { try { return !!chrome.runtime?.id; } catch { return false; } };
  const sendBg = (msg) =>
    new Promise((res) => {
      if (!alive()) return res({ ok: false });
      try {
        chrome.runtime.sendMessage(msg, (r) => res(chrome.runtime.lastError ? { ok: false } : r));
      } catch { res({ ok: false }); }
    });

  // YouTube bật Trusted Types: tạo phần tử thủ công, không dùng innerHTML.
  const el = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text) e.textContent = text;
    return e;
  };

  const getInput = () => document.querySelector('input[name="search_query"]');

  let bar = null, timer = 0, seq = 0, lastQ = '';
  const cache = new Map(); // `${lang}|${q}` -> Promise<string|null>

  function translate(q, tl) {
    const key = `${tl}|${q}`;
    if (!cache.has(key)) {
      cache.set(key, sendBg({ type: 'translate', texts: [q], tl }).then((r) => {
        const t = r?.ok ? (r.out?.[0] || '').trim() : null;
        if (!t) cache.delete(key);
        return t;
      }));
      if (cache.size > 200) cache.delete(cache.keys().next().value);
    }
    return cache.get(key);
  }

  function ensureBar() {
    if (bar) {
      // YouTube vẽ lại khung gợi ý có thể gỡ mất dải: gắn lại, giữ nguyên nội dung.
      if (!bar.isConnected) document.body.appendChild(bar);
      return bar;
    }
    bar = el('div', 'vks-sbar');
    bar.hidden = true;
    // mousedown giữ focus ở ô tìm kiếm để thanh không bị ẩn trước khi click.
    bar.addEventListener('mousedown', (e) => e.preventDefault());
    document.body.appendChild(bar);
    return bar;
  }

  function hide() {
    if (bar) bar.hidden = true;
  }

  // Có gợi ý của YouTube: chèn dải vào đầu khung gợi ý (cuộn cùng, không bị tràn màn hình).
  // Không có gợi ý: hiện nổi ngay dưới ô tìm kiếm.
  function place() {
    const inp = getInput();
    if (!bar || bar.hidden || !inp) return;
    const sugg = document.querySelector('.ytSearchboxComponentSuggestionsContainer');
    if (sugg && sugg.offsetParent !== null && sugg.getBoundingClientRect().height > 0) {
      if (bar.parentNode !== sugg || sugg.firstChild !== bar) sugg.prepend(bar);
      bar.classList.add('vks-sbar-inline');
      bar.style.top = bar.style.left = bar.style.width = '';
      return;
    }
    if (bar.parentNode !== document.body) document.body.appendChild(bar);
    bar.classList.remove('vks-sbar-inline');
    const box = inp.closest('.ytSearchboxComponentInputBox, form') || inp;
    const r = box.getBoundingClientRect();
    bar.style.top = Math.round(r.bottom + 6) + 'px';
    bar.style.left = Math.round(r.left) + 'px';
    bar.style.width = Math.round(Math.max(r.width, 360)) + 'px';
  }

  function search(q) {
    const inp = getInput();
    hide();
    if (inp) {
      inp.value = q;
      inp.dispatchEvent(new Event('input', { bubbles: true }));
    }
    const btn = document.querySelector('.ytSearchboxComponentSearchButton, #search-icon-legacy');
    if (btn && inp) {
      btn.click();
      // Dự phòng nếu YouTube không nhận giá trị đã đặt.
      setTimeout(() => {
        const u = new URL(location.href);
        if (u.pathname !== '/results' || u.searchParams.get('search_query') !== q) {
          location.assign('/results?search_query=' + encodeURIComponent(q));
        }
      }, 800);
    } else {
      location.assign('/results?search_query=' + encodeURIComponent(q));
    }
  }

  async function update() {
    const inp = getInput();
    const q = (inp?.value || '').trim();
    if (!on() || !inp || document.activeElement !== inp || q.length < 2 || !/\p{L}/u.test(q)) return hide();
    if (q === lastQ && bar && !bar.hidden) return place();
    lastQ = q;
    const my = ++seq;
    const b = ensureBar();
    b.textContent = '';
    b.appendChild(el('span', 'vks-sbar-title', 'Tìm bằng:'));
    const chips = langs().map((code) => {
      const chip = el('button', 'vks-chip vks-chip-loading');
      chip.type = 'button';
      chip.append(el('span', 'vks-chip-lang', LANGS[code] || code.toUpperCase()), el('span', 'vks-chip-text', '…'));
      b.appendChild(chip);
      return { code, chip };
    });
    b.hidden = false;
    place();

    await Promise.all(chips.map(async ({ code, chip }) => {
      const t = await translate(q, code);
      if (my !== seq) return;
      chip.classList.remove('vks-chip-loading');
      // Không dịch được, hoặc bản dịch y hệt từ khoá (đã cùng ngôn ngữ) thì bỏ.
      if (!t || t.toLowerCase() === q.toLowerCase()) return chip.remove();
      chip.querySelector('.vks-chip-text').textContent = t;
      chip.title = `Tìm "${t}"`;
      chip.addEventListener('click', () => search(t));
    }));
    if (my !== seq) return;
    if (!b.querySelector('.vks-chip')) {
      b.appendChild(el('span', 'vks-sbar-err', 'Không dịch được (kiểm tra mạng / dịch vụ dịch).'));
    }
    place();
  }

  // Ô tìm kiếm là của YouTube và có thể được vẽ lại: nghe sự kiện ở cấp document.
  document.addEventListener('input', (e) => {
    if (e.target?.name !== 'search_query' || !e.isTrusted) return;
    clearTimeout(timer);
    timer = setTimeout(update, 450);
  }, true);
  document.addEventListener('focusin', (e) => {
    if (e.target?.name === 'search_query') { lastQ = ''; clearTimeout(timer); timer = setTimeout(update, 200); }
  }, true);
  document.addEventListener('focusout', (e) => {
    if (e.target?.name === 'search_query') setTimeout(() => { if (document.activeElement !== getInput()) hide(); }, 150);
  }, true);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' || (e.key === 'Enter' && e.target?.name === 'search_query')) hide();
  }, true);
  window.addEventListener('resize', place);
  setInterval(place, 300); // gợi ý của YouTube hiện/ẩn liên tục khi gõ
})();
