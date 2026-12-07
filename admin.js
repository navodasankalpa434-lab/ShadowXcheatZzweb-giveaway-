(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const started = Date.now();
  let S = null; // latest admin state

  /* tiny DOM helper - everything uses textContent, so names/keys can never inject HTML */
  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    Object.entries(attrs || {}).forEach(([k, v]) => {
      if (k === 'class') el.className = v;
      else if (k === 'on') Object.entries(v).forEach(([ev, fn]) => el.addEventListener(ev, fn));
      else el.setAttribute(k, v);
    });
    kids.flat().forEach((c) => { if (c != null) el.appendChild(typeof c === 'string' ? document.createTextNode(c) : c); });
    return el;
  }
  const fmt = (t) => (t ? new Date(t).toLocaleString() : '');
  function toast(t) {
    const el = $('toast'); el.textContent = t; el.classList.add('show');
    clearTimeout(toast._t); toast._t = setTimeout(() => el.classList.remove('show'), 1800);
  }
  function setMsg(t, cls) { const m = $('msg'); m.textContent = t || ''; m.className = 'msg' + (cls ? ' ' + cls : ''); }
  async function copyText(t) {
    try { await navigator.clipboard.writeText(t); toast('Copied'); return; } catch (_) { /* fallback */ }
    const ta = document.createElement('textarea'); ta.value = t; ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select();
    try { document.execCommand('copy'); toast('Copied'); } catch (_) { toast('Copy failed'); }
    ta.remove();
  }

  async function api(path, body) {
    const opt = body !== undefined
      ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
      : {};
    const r = await fetch(path, opt);
    let d = {};
    try { d = await r.json(); } catch (_) { /* ignore */ }
    if (r.status === 401 && path !== '/api/admin/login') { showLogin(); throw new Error('Please log in'); }
    if (!r.ok) throw new Error(d.error || 'Something went wrong');
    return d;
  }
  async function act(path, body, okText) {
    try {
      const d = await api(path, body);
      if (d.settings) { S = d; render(); }
      if (okText) toast(okText);
      return d;
    } catch (e) { setMsg(e.message, 'err'); toast(e.message); return null; }
  }

  /* ---------------- screens ---------------- */
  function showLogin() { $('dash').hidden = true; $('login').hidden = false; $('pw').focus(); }
  async function showDash() {
    const d = await api('/api/admin/state');
    S = d; $('login').hidden = true; $('dash').hidden = false; render();
  }

  $('loginBtn').addEventListener('click', async () => {
    $('loginBtn').disabled = true; $('loginMsg').textContent = '';
    try {
      await api('/api/admin/login', { password: $('pw').value });
      $('pw').value = '';
      await showDash();
    } catch (e) { $('loginMsg').textContent = e.message; $('loginMsg').className = 'msg err'; }
    $('loginBtn').disabled = false;
  });
  $('pw').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('loginBtn').click(); });
  $('logoutBtn').addEventListener('click', async () => { await api('/api/admin/logout', {}); showLogin(); });

  /* tabs */
  $('tabs').addEventListener('click', (e) => {
    const t = e.target.closest('.tab'); if (!t) return;
    document.querySelectorAll('.tab').forEach((b) => b.classList.toggle('on', b === t));
    ['access', 'products', 'keys', 'claims', 'settings'].forEach((n) => { $('tab-' + n).hidden = n !== t.dataset.tab; });
    setMsg('');
  });

  /* ---------------- render ---------------- */
  function badge(status) {
    const label = { available: 'IN STOCK', claimed: 'FREE GIVEN', sold: 'SOLD' }[status] || status;
    return h('span', { class: 'badge ' + status }, label);
  }

  function render() {
    if (!S) return;
    const v = S.settings.avatarV;
    const title = S.settings.title.replace(/\*/g, '');
    $('topTitle').textContent = title;
    ['topAvatar', 'setAvatar', 'loginAvatar'].forEach((id) => { $(id).src = '/avatar?v=' + v; });
    document.title = 'Admin - ' + title;
    if (document.activeElement !== $('setTitle')) $('setTitle').value = S.settings.title;
    if (document.activeElement !== $('setSub')) $('setSub').value = S.settings.subtitle;

    $('stAccess').textContent = S.stats.accessKeys;
    $('stAvail').textContent = S.stats.available;
    $('stClaimed').textContent = S.stats.claimed;
    $('stSold').textContent = S.stats.sold;

    renderAccess(); renderProducts(); renderKeys(); renderClaims();
  }

  function renderAccess() {
    const box = $('accessList'); box.textContent = '';
    if (!S.accessKeys.length) box.appendChild(h('div', { class: 'hint' }, 'No access keys yet. Generate one above.'));
    S.accessKeys.forEach((a) => {
      const left = a.maxUses - a.used;
      const status = a.disabled ? 'off' : left <= 0 ? 'claimed' : 'available';
      const label = a.disabled ? 'DISABLED' : left <= 0 ? 'USED UP' : 'ACTIVE';
      box.appendChild(h('div', { class: 'item' },
        h('div', { class: 'grow' },
          h('div', { class: 't' }, a.code),
          h('div', { class: 's' }, 'Used ' + a.used + ' / ' + a.maxUses + (a.note ? '  -  ' + a.note : ''))),
        h('span', { class: 'badge ' + status }, label),
        h('div', { class: 'acts' },
          h('button', { class: 'btn sm', type: 'button', on: { click: () => copyText(a.code) } }, 'COPY'),
          h('button', { class: 'btn sm', type: 'button', on: { click: () => {
            const n = prompt('How many total uses for this key?', a.maxUses);
            if (n !== null) act('/api/admin/access/update', { id: a.id, maxUses: n }, 'Updated');
          } } }, 'USES'),
          h('button', { class: 'btn sm', type: 'button', on: { click: () => act('/api/admin/access/update', { id: a.id, disabled: !a.disabled }) } }, a.disabled ? 'ENABLE' : 'DISABLE'),
          h('button', { class: 'btn sm danger', type: 'button', on: { click: () => { if (confirm('Delete ' + a.code + '?')) act('/api/admin/access/delete', { id: a.id }, 'Deleted'); } } }, 'DELETE'))));
    });
  }

  function renderProducts() {
    const box = $('prodList'); box.textContent = '';
    if (!S.products.length) box.appendChild(h('div', { class: 'panel hint' }, 'No products yet. Add one above, then add keys to its stock.'));
    S.products.forEach((p) => {
      const ta = h('textarea', { placeholder: 'Paste keys here, one per line' });
      box.appendChild(h('div', { class: 'panel' },
        h('div', { class: 'row', style: 'align-items:center' },
          h('div', { style: 'flex:3 1 160px' }, h('h3', {}, p.name), h('div', { class: 'hint' }, p.available + ' in stock  /  ' + p.total + ' total')),
          h('div', { style: 'flex:0 0 auto' }, h('button', { class: 'btn sm danger acts', type: 'button', style: 'background:#220c11;border:1px solid #3a0f15;color:#ff7b87', on: { click: () => {
            if (confirm('Remove "' + p.name + '" and its unused keys? Given/sold records stay in history.')) act('/api/admin/product/remove', { id: p.id }, 'Removed');
          } } }, 'REMOVE'))),
        ta,
        h('button', { class: 'btn', type: 'button', on: { click: async () => {
          if (!ta.value.trim()) { toast('Paste some keys first'); return; }
          const d = await act('/api/admin/stock/add', { productId: p.id, keys: ta.value });
          if (d) toast('Added ' + d.added + (d.dup ? ', skipped ' + d.dup + ' duplicates' : ''));
        } } }, 'Add to stock')));
    });
  }

  function renderKeys() {
    // product filter options (keep selection)
    const fp = $('fProduct'), cur = fp.value;
    fp.textContent = '';
    fp.appendChild(h('option', { value: '' }, 'All products'));
    const names = Array.from(new Set(S.stock.map((s) => s.productName)));
    names.forEach((n) => fp.appendChild(h('option', { value: n }, n)));
    fp.value = names.includes(cur) ? cur : '';

    const st = $('fStatus').value, pr = fp.value, q = $('fSearch').value.trim().toLowerCase();
    const rows = S.stock.filter((s) =>
      (!st || s.status === st) && (!pr || s.productName === pr) &&
      (!q || [s.key, s.name, s.phone].some((x) => String(x || '').toLowerCase().includes(q))));
    const box = $('keyList'); box.textContent = '';
    if (!rows.length) box.appendChild(h('div', { class: 'hint' }, 'Nothing here.'));
    rows.slice(0, 300).forEach((s) => {
      const acts = [h('button', { class: 'btn sm', type: 'button', on: { click: () => copyText(s.key) } }, 'COPY')];
      if (s.status === 'available') {
        acts.push(h('button', { class: 'btn sm', type: 'button', on: { click: () => {
          const name = prompt('Buyer name:'); if (name === null) return;
          const phone = prompt('Buyer phone number:'); if (phone === null) return;
          act('/api/admin/stock/sold', { id: s.id, name, phone }, 'Marked sold');
        } } }, 'MARK SOLD'));
        acts.push(h('button', { class: 'btn sm danger', type: 'button', on: { click: () => { if (confirm('Delete this key?')) act('/api/admin/stock/delete', { id: s.id }, 'Deleted'); } } }, 'DELETE'));
      }
      const who = s.status === 'available' ? '' : (s.name || '-') + '  |  ' + (s.phone || '-') + '  |  ' + fmt(s.claimedAt);
      box.appendChild(h('div', { class: 'item' },
        h('div', { class: 'grow' },
          h('div', { class: 't' }, s.key),
          h('div', { class: 's' }, s.productName + (who ? '  -  ' + who : '') + (s.accessCode ? '  -  via ' + s.accessCode : ''))),
        badge(s.status),
        h('div', { class: 'acts' }, acts)));
    });
    if (rows.length > 300) box.appendChild(h('div', { class: 'hint' }, 'Showing first 300. Use search or download the CSV for everything.'));
  }

  function renderClaims() {
    const box = $('claimList'); box.textContent = '';
    if (!S.claims.length) box.appendChild(h('div', { class: 'hint' }, 'No free claims yet.'));
    S.claims.forEach((c) => {
      box.appendChild(h('div', { class: 'item' },
        h('div', { class: 'grow' },
          h('div', { class: 't' }, c.name + '  |  ' + c.phone),
          h('div', { class: 's' }, c.productName + '  -  ' + c.key + '  -  via ' + c.accessCode + '  -  ' + fmt(c.at))),
        h('div', { class: 'acts' },
          h('button', { class: 'btn sm', type: 'button', on: { click: () => copyText(c.phone) } }, 'COPY PHONE'),
          h('button', { class: 'btn sm danger', type: 'button', on: { click: () => { if (confirm('Reset ' + c.name + '? They can claim again.')) act('/api/admin/claim/reset', { id: c.id }, 'Reset done'); } } }, 'RESET'))));
    });
  }

  ['fStatus', 'fProduct'].forEach((id) => $(id).addEventListener('change', renderKeys));
  $('fSearch').addEventListener('input', renderKeys);

  /* ---------------- actions ---------------- */
  $('genBtn').addEventListener('click', async () => {
    const d = await act('/api/admin/access/generate', {
      count: $('genCount').value, maxUses: $('genUses').value, note: $('genNote').value, code: $('genCustom').value
    });
    if (d && d.made) {
      $('madeBox').textContent = d.made.join('\n');
      $('madeWrap').hidden = false;
      $('genCustom').value = '';
      toast('Generated ' + d.made.length);
    }
  });
  $('madeCopy').addEventListener('click', () => copyText($('madeBox').textContent));

  $('prodAdd').addEventListener('click', async () => {
    const d = await act('/api/admin/product/add', { name: $('prodName').value }, 'Product added');
    if (d) $('prodName').value = '';
  });

  $('setSave').addEventListener('click', () => act('/api/admin/settings', { title: $('setTitle').value, subtitle: $('setSub').value }, 'Saved'));

  /* profile picture: shrink in the browser before uploading */
  $('avPick').addEventListener('click', () => $('avFile').click());
  $('avRemove').addEventListener('click', () => { if (confirm('Remove profile picture?')) act('/api/admin/settings', { avatar: null }, 'Removed'); });
  $('avFile').addEventListener('change', () => {
    const f = $('avFile').files[0]; if (!f) return;
    const img = new Image(), url = URL.createObjectURL(f);
    img.onload = () => {
      const size = 400, c = document.createElement('canvas'); c.width = c.height = size;
      const ctx = c.getContext('2d'), s = Math.min(img.width, img.height);
      ctx.drawImage(img, (img.width - s) / 2, (img.height - s) / 2, s, s, 0, 0, size, size);
      URL.revokeObjectURL(url);
      act('/api/admin/settings', { avatar: c.toDataURL('image/jpeg', 0.88) }, 'Profile picture updated');
      $('avFile').value = '';
    };
    img.onerror = () => { toast('Could not read that image'); URL.revokeObjectURL(url); };
    img.src = url;
  });

  /* ---------------- start ---------------- */
  (async function init() {
    try { await showDash(); } catch (_) { showLogin(); }
    const wait = Math.max(0, 1000 - (Date.now() - started));
    setTimeout(() => {
      $('loader').classList.add('done');
      setTimeout(() => $('loader').remove(), 600);
    }, wait);
  })();
})();
