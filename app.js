(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const started = Date.now();

  function toast(t) {
    const el = $('toast'); el.textContent = t; el.classList.add('show');
    clearTimeout(toast._t); toast._t = setTimeout(() => el.classList.remove('show'), 1800);
  }
  function setMsg(t, cls) { const m = $('msg'); m.textContent = t || ''; m.className = 'msg' + (cls ? ' ' + cls : ''); }
  function setStatus(text, cls) { $('statusText').textContent = text; $('dot').className = 'dot' + (cls ? ' ' + cls : ''); }
  function show(step) { ['s1', 's2', 's3'].forEach((s) => { $(s).hidden = s !== step; }); }

  async function api(path, body) {
    const opt = body
      ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
      : {};
    const r = await fetch(path, opt);
    let data = {};
    try { data = await r.json(); } catch (_) { /* ignore */ }
    if (!r.ok) throw new Error(data.error || 'Something went wrong');
    return data;
  }

  /* title: *X* makes the part red */
  function renderTitle(text) {
    const h = $('title'); h.textContent = '';
    String(text).split(/(\*[^*]+\*)/).forEach((part) => {
      if (!part) return;
      if (part.length > 2 && part[0] === '*' && part[part.length - 1] === '*') {
        const b = document.createElement('b'); b.textContent = part.slice(1, -1); h.appendChild(b);
      } else h.appendChild(document.createTextNode(part));
    });
    document.title = String(text).replace(/\*/g, '');
  }

  async function copyText(t) {
    try { await navigator.clipboard.writeText(t); return true; } catch (_) { /* fallback */ }
    const ta = document.createElement('textarea');
    ta.value = t; ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch (_) { /* ignore */ }
    ta.remove();
    return ok;
  }

  function showResult(claim, already) {
    show('s3');
    $('theKey').textContent = claim.key;
    $('resultLabel').textContent = already ? 'You already claimed your free key' : 'Your free key';
    $('resultFor').textContent = claim.product ? claim.product : '';
    setStatus(already ? 'Already claimed' : 'Key delivered', 'ok');
    setMsg('');
    localStorage.setItem('claimed', '1');
  }

  let accessCode = '';

  async function verify() {
    const code = $('code').value.trim();
    if (!code) { setMsg('Paste your access key first', 'err'); return; }
    $('verifyBtn').disabled = true; setMsg('Checking...');
    try {
      const d = await api('/api/verify', { code });
      if (d.claimed) { showResult(d.claim, true); return; }
      accessCode = code;
      const sel = $('product'); sel.textContent = '';
      d.products.forEach((p) => {
        const o = document.createElement('option');
        o.value = p.id; o.textContent = p.name + (p.inStock ? '' : '  (out of stock)'); o.disabled = !p.inStock;
        sel.appendChild(o);
      });
      const firstFree = Array.from(sel.options).find((o) => !o.disabled);
      if (firstFree) sel.value = firstFree.value;
      $('prodWrap').hidden = d.products.length <= 1;
      if (!d.products.length) { setMsg('No products available right now', 'err'); setStatus('No stock', 'red'); }
      else { show('s2'); setStatus('Access verified', 'ok'); setMsg(''); }
    } catch (e) {
      setMsg(e.message, 'err'); setStatus('Not verified yet', '');
    } finally { $('verifyBtn').disabled = false; }
  }

  async function claim() {
    const name = $('name').value.trim(), phone = $('phone').value.trim(), productId = $('product').value;
    if (name.length < 2) { setMsg('Enter your name', 'err'); return; }
    if (phone.replace(/\D/g, '').length < 7) { setMsg('Enter a valid mobile number', 'err'); return; }
    if (!productId) { setMsg('Choose a product', 'err'); return; }
    $('claimBtn').disabled = true; setMsg('Getting your key...');
    try {
      const d = await api('/api/claim', { code: accessCode, name, phone, productId });
      showResult(d.claim, false);
    } catch (e) {
      setMsg(e.message, 'err'); $('claimBtn').disabled = false;
    }
  }

  $('pasteBtn').addEventListener('click', async () => {
    try {
      const t = (await navigator.clipboard.readText() || '').trim();
      if (!t) { toast('Clipboard is empty'); return; }
      $('code').value = t.slice(0, 40);
      verify();
    } catch (_) {
      $('code').focus();
      toast('Long-press the box and tap Paste');
    }
  });
  $('verifyBtn').addEventListener('click', verify);
  $('code').addEventListener('keydown', (e) => { if (e.key === 'Enter') verify(); });
  $('claimBtn').addEventListener('click', claim);
  $('copyBtn').addEventListener('click', async () => {
    const ok = await copyText($('theKey').textContent);
    toast(ok ? 'Key copied' : 'Copy failed - select it manually');
    if (ok) $('copyBtn').textContent = 'COPIED ✓';
  });

  async function init() {
    try {
      const [pub, mine] = await Promise.all([api('/api/public'), api('/api/mine')]);
      renderTitle(pub.title);
      $('subtitle').textContent = pub.subtitle || '';
      const img = '/avatar?v=' + pub.avatarV;
      $('avatar').src = img; $('ldAvatar').src = img;
      $('foot').textContent = '© ' + pub.title.replace(/\*/g, '');
      if (mine.claim) showResult(mine.claim, true);
      else { show('s1'); setStatus('Not verified yet', ''); }
    } catch (e) {
      setMsg('Could not load. Refresh the page.', 'err');
    }
    // keep the loader for at least ~1.2s so the animation feels intentional
    const wait = Math.max(0, 1200 - (Date.now() - started));
    setTimeout(() => {
      $('app').hidden = false;
      $('loader').classList.add('done');
      setTimeout(() => $('loader').remove(), 600);
    }, wait);
  }
  init();
})();
