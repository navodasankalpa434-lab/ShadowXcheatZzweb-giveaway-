'use strict';
/*
  Free-key site: admin generates access keys -> customer pastes one,
  enters name + phone, claims ONE free key from stock.
  No dependencies needed. Optional: Postgres (DATABASE_URL + "pg") for permanent storage on Heroku.
*/
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = process.env.PORT || 3000;
const PUBLIC_DIR = path.join(__dirname, 'public');
const DATA_FILE = process.env.DATA_FILE || path.join(__dirname, 'data', 'db.json');

let ADMIN_PASSWORD = process.env.ADMIN_PASSWORD;
if (!ADMIN_PASSWORD) {
  ADMIN_PASSWORD = crypto.randomBytes(5).toString('hex');
  console.log('\n[!] ADMIN_PASSWORD is not set. Temporary admin password: ' + ADMIN_PASSWORD);
  console.log('[!] Set it permanently:  heroku config:set ADMIN_PASSWORD=yourpassword\n');
}
const SECRET = process.env.SESSION_SECRET ||
  crypto.createHash('sha256').update('sx-session:' + ADMIN_PASSWORD).digest('hex');

/* ------------------------------ storage ------------------------------ */
const defaults = () => ({
  settings: { title: 'Shadow*X*cheatZz', subtitle: 'Claim your free key', avatar: null, avatarV: 0 },
  accessKeys: [], // {id, code, note, maxUses, used, disabled, createdAt}
  products: [],   // {id, name, createdAt}
  stock: [],      // {id, productId, productName, key, status: available|claimed|sold, name, phone, claimedAt, accessCode}
  claims: []      // {id, name, phone, phoneKey, did, accessKeyId, accessCode, productId, productName, stockId, key, at}
});
let db = defaults();
let pool = null;
let saving = false;
let dirty = false;

async function loadDb() {
  if (process.env.DATABASE_URL) {
    try {
      const { Pool } = require('pg');
      pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
      await pool.query('create table if not exists kv (k text primary key, v jsonb not null)');
      const r = await pool.query("select v from kv where k = 'db'");
      if (r.rows[0]) db = Object.assign(defaults(), r.rows[0].v);
      console.log('Storage: Postgres (permanent)');
      return;
    } catch (e) {
      pool = null;
      console.error('Postgres not available, using file storage instead:', e.message);
    }
  }
  try {
    db = Object.assign(defaults(), JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')));
  } catch (_) { /* first run */ }
  console.log('Storage: file ' + DATA_FILE + (process.env.DYNO ? '  (WARNING: Heroku wipes files on restart)' : ''));
}

function save() {
  if (pool) { dirty = true; flush(); return; }
  fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
  const tmp = DATA_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(db));
  fs.renameSync(tmp, DATA_FILE);
}
async function flush() {
  if (saving) return;
  saving = true;
  try {
    while (dirty) {
      dirty = false;
      await pool.query(
        "insert into kv (k, v) values ('db', $1) on conflict (k) do update set v = excluded.v",
        [JSON.stringify(db)]
      );
    }
  } catch (e) { console.error('Save failed:', e.message); }
  saving = false;
}

/* ------------------------------ helpers ------------------------------ */
const uid = () => crypto.randomBytes(6).toString('hex');
const ALPHA = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
function genCode() {
  const b = crypto.randomBytes(8);
  let s = '';
  for (let i = 0; i < 8; i++) s += ALPHA[b[i] % ALPHA.length];
  return 'SX-' + s.slice(0, 4) + '-' + s.slice(4);
}
const normCode = (s) => String(s || '').toUpperCase().replace(/\s+/g, '');
const cleanText = (s, max) => String(s == null ? '' : s).replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);
function phoneKey(phone) {
  let d = String(phone || '').replace(/\D/g, '');
  if (d.startsWith('00')) d = d.slice(2);
  return d.length >= 7 && d.length <= 15 ? d.slice(-9) : null; // compare last 9 digits
}
class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
const fail = (status, msg) => { throw new HttpError(status, msg); };

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(body);
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > 2.5 * 1024 * 1024) { reject(new HttpError(413, 'Too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        const o = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        resolve(o && typeof o === 'object' ? o : {});
      } catch (_) { reject(new HttpError(400, 'Bad JSON')); }
    });
    req.on('error', reject);
  });
}
function parseCookies(req) {
  const out = {};
  String(req.headers.cookie || '').split(';').forEach((p) => {
    const i = p.indexOf('=');
    if (i > 0) out[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim());
  });
  return out;
}
function addCookie(res, line) {
  const prev = res.getHeader('Set-Cookie');
  res.setHeader('Set-Cookie', prev ? [].concat(prev, line) : [line]);
}
const isHttps = (req) => (req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https';
function clientIp(req) {
  const xf = String(req.headers['x-forwarded-for'] || '').split(',').map((s) => s.trim()).filter(Boolean);
  return xf.length ? xf[xf.length - 1] : req.socket.remoteAddress; // Heroku appends the real client IP last
}

/* simple in-memory rate limiter */
const hits = new Map();
function limit(bucket, ip, max, windowMs) {
  const k = bucket + '|' + ip, now = Date.now();
  let h = hits.get(k);
  if (!h || h.until < now) h = { n: 0, until: now + windowMs };
  h.n++; hits.set(k, h);
  if (h.n > max) fail(429, 'Too many attempts. Try again later.');
}
setInterval(() => { const n = Date.now(); for (const [k, v] of hits) if (v.until < n) hits.delete(k); }, 60000).unref();

/* admin session = signed expiry in a cookie */
const sign = (v) => crypto.createHmac('sha256', SECRET).update(v).digest('hex');
function makeToken() { const exp = String(Date.now() + 12 * 3600 * 1000); return exp + '.' + sign(exp); }
function isAdmin(req) {
  const t = parseCookies(req).adm;
  if (!t) return false;
  const [exp, sig] = t.split('.');
  if (!exp || !sig || Number(exp) < Date.now()) return false;
  const good = sign(exp);
  return sig.length === good.length && crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(good));
}
function safeEqual(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

/* ------------------------------ core logic ------------------------------ */
const findAccess = (code) => { const c = normCode(code); return c ? db.accessKeys.find((a) => a.code === c) : null; };
const inStock = (pid) => db.stock.some((s) => s.productId === pid && s.status === 'available');

function checkAccess(ak) {
  if (!ak) fail(404, 'Invalid access key');
  if (ak.disabled) fail(403, 'This access key is disabled');
  if (ak.used >= ak.maxUses) fail(403, 'This access key has already been used');
}
const mineFor = (did) => db.claims.find((c) => c.did === did);
const publicClaim = (c) => ({ name: c.name, product: c.productName, key: c.key, at: c.at });

function doClaim(did, body) {
  const ak = findAccess(body.code);
  checkAccess(ak);
  if (mineFor(did)) fail(409, 'You already claimed your free key');
  const name = cleanText(body.name, 60);
  if (name.length < 2) fail(400, 'Please enter your name');
  const pk = phoneKey(body.phone);
  if (!pk) fail(400, 'Please enter a valid phone number (with country code)');
  if (db.claims.some((c) => c.phoneKey === pk)) fail(409, 'This phone number already claimed a key');
  const prod = db.products.find((p) => p.id === body.productId);
  if (!prod) fail(400, 'Please choose a product');
  const item = db.stock.find((s) => s.productId === prod.id && s.status === 'available');
  if (!item) fail(410, 'Sorry, this product is out of stock');

  const now = Date.now();
  item.status = 'claimed'; item.name = name; item.phone = cleanText(body.phone, 30);
  item.claimedAt = now; item.accessCode = ak.code;
  ak.used++;
  const claim = {
    id: uid(), name, phone: item.phone, phoneKey: pk, did, accessKeyId: ak.id, accessCode: ak.code,
    productId: prod.id, productName: prod.name, stockId: item.id, key: item.key, at: now
  };
  db.claims.push(claim);
  save();
  return claim;
}

/* ------------------------------ API ------------------------------ */
async function api(req, res, p, did) {
  const m = req.method;
  const ip = clientIp(req);
  const needsBody = m === 'POST';
  if (needsBody && !String(req.headers['content-type'] || '').includes('application/json')) fail(415, 'JSON only');
  const body = needsBody ? await readBody(req) : {};

  /* ---- public ---- */
  if (m === 'GET' && p === '/api/public') {
    const s = db.settings;
    return sendJson(res, 200, { title: s.title, subtitle: s.subtitle, avatarV: s.avatarV });
  }
  if (m === 'GET' && p === '/api/mine') {
    const c = mineFor(did);
    return sendJson(res, 200, { claim: c ? publicClaim(c) : null });
  }
  if (m === 'POST' && p === '/api/verify') {
    limit('verify', ip, 30, 10 * 60 * 1000);
    const c = mineFor(did);
    if (c) return sendJson(res, 200, { claimed: true, claim: publicClaim(c) });
    const ak = findAccess(body.code);
    checkAccess(ak);
    return sendJson(res, 200, {
      ok: true,
      products: db.products.map((x) => ({ id: x.id, name: x.name, inStock: inStock(x.id) }))
    });
  }
  if (m === 'POST' && p === '/api/claim') {
    limit('claim', ip, 20, 10 * 60 * 1000);
    const c = doClaim(did, body);
    return sendJson(res, 200, { ok: true, claim: publicClaim(c) });
  }

  /* ---- admin auth ---- */
  if (m === 'POST' && p === '/api/admin/login') {
    limit('login', ip, 6, 10 * 60 * 1000);
    if (!safeEqual(body.password || '', ADMIN_PASSWORD)) fail(401, 'Wrong password');
    addCookie(res, 'adm=' + makeToken() + '; Path=/; Max-Age=43200; HttpOnly; SameSite=Strict' + (isHttps(req) ? '; Secure' : ''));
    return sendJson(res, 200, { ok: true });
  }
  if (m === 'POST' && p === '/api/admin/logout') {
    addCookie(res, 'adm=; Path=/; Max-Age=0; HttpOnly; SameSite=Strict');
    return sendJson(res, 200, { ok: true });
  }
  if (!p.startsWith('/api/admin/')) fail(404, 'Not found');
  if (!isAdmin(req)) fail(401, 'Not logged in');

  /* ---- admin data ---- */
  if (m === 'GET' && p === '/api/admin/state') return sendJson(res, 200, adminState());

  if (m === 'GET' && p === '/api/admin/export.csv') {
    const esc = (v) => {
      let s = String(v == null ? '' : v);
      if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; // block spreadsheet formula injection
      return '"' + s.replace(/"/g, '""') + '"';
    };
    const rows = [['Key', 'Product', 'Status', 'Name', 'Phone', 'Access key used', 'Date']];
    db.stock.forEach((s) => rows.push([s.key, s.productName, s.status, s.name || '', s.phone || '', s.accessCode || '', s.claimedAt ? new Date(s.claimedAt).toISOString() : '']));
    res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="keys.csv"' });
    return res.end(rows.map((r) => r.map(esc).join(',')).join('\n'));
  }

  if (m === 'POST' && p === '/api/admin/settings') {
    const s = db.settings;
    if (body.title !== undefined) s.title = cleanText(body.title, 40) || s.title;
    if (body.subtitle !== undefined) s.subtitle = cleanText(body.subtitle, 80);
    if (body.avatar === null) { s.avatar = null; s.avatarV++; }
    else if (typeof body.avatar === 'string') {
      if (!/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(body.avatar) || body.avatar.length > 700000) fail(400, 'Bad image');
      s.avatar = body.avatar; s.avatarV++;
    }
    save();
    return sendJson(res, 200, adminState());
  }

  /* access keys */
  if (m === 'POST' && p === '/api/admin/access/generate') {
    const count = Math.min(Math.max(parseInt(body.count, 10) || 1, 1), 200);
    const maxUses = Math.min(Math.max(parseInt(body.maxUses, 10) || 1, 1), 1000);
    const note = cleanText(body.note, 60);
    const made = [];
    if (body.code) {
      const code = normCode(body.code);
      if (!/^[A-Z0-9-]{4,32}$/.test(code)) fail(400, 'Custom key: 4-32 letters/numbers/dashes');
      if (findAccess(code)) fail(409, 'That access key already exists');
      made.push(code);
    } else {
      while (made.length < count) { const c = genCode(); if (!findAccess(c) && !made.includes(c)) made.push(c); }
    }
    made.forEach((code) => db.accessKeys.push({ id: uid(), code, note, maxUses, used: 0, disabled: false, createdAt: Date.now() }));
    save();
    return sendJson(res, 200, Object.assign(adminState(), { made }));
  }
  if (m === 'POST' && p === '/api/admin/access/update') {
    const ak = db.accessKeys.find((a) => a.id === body.id);
    if (!ak) fail(404, 'Not found');
    if (body.maxUses !== undefined) ak.maxUses = Math.min(Math.max(parseInt(body.maxUses, 10) || 1, 1), 1000);
    if (body.disabled !== undefined) ak.disabled = !!body.disabled;
    if (body.note !== undefined) ak.note = cleanText(body.note, 60);
    save();
    return sendJson(res, 200, adminState());
  }
  if (m === 'POST' && p === '/api/admin/access/delete') {
    db.accessKeys = db.accessKeys.filter((a) => a.id !== body.id);
    save();
    return sendJson(res, 200, adminState());
  }

  /* products + stock */
  if (m === 'POST' && p === '/api/admin/product/add') {
    const name = cleanText(body.name, 60);
    if (!name) fail(400, 'Enter a product name');
    db.products.push({ id: uid(), name, createdAt: Date.now() });
    save();
    return sendJson(res, 200, adminState());
  }
  if (m === 'POST' && p === '/api/admin/product/remove') {
    // removes the product and its UNUSED stock; given/sold records are kept for history
    db.products = db.products.filter((x) => x.id !== body.id);
    db.stock = db.stock.filter((s) => !(s.productId === body.id && s.status === 'available'));
    save();
    return sendJson(res, 200, adminState());
  }
  if (m === 'POST' && p === '/api/admin/stock/add') {
    const prod = db.products.find((x) => x.id === body.productId);
    if (!prod) fail(404, 'Product not found');
    const existing = new Set(db.stock.filter((s) => s.productId === prod.id).map((s) => s.key));
    let added = 0, dup = 0;
    String(body.keys || '').split(/\r?\n/).map((l) => cleanText(l, 200)).filter(Boolean).forEach((k) => {
      if (existing.has(k)) { dup++; return; }
      existing.add(k);
      db.stock.push({ id: uid(), productId: prod.id, productName: prod.name, key: k, status: 'available', createdAt: Date.now() });
      added++;
    });
    save();
    return sendJson(res, 200, Object.assign(adminState(), { added, dup }));
  }
  if (m === 'POST' && p === '/api/admin/stock/delete') {
    const it = db.stock.find((s) => s.id === body.id);
    if (!it) fail(404, 'Not found');
    if (it.status !== 'available') fail(400, 'Only unused keys can be deleted');
    db.stock = db.stock.filter((s) => s.id !== body.id);
    save();
    return sendJson(res, 200, adminState());
  }
  if (m === 'POST' && p === '/api/admin/stock/sold') {
    const it = db.stock.find((s) => s.id === body.id);
    if (!it) fail(404, 'Not found');
    if (it.status !== 'available') fail(400, 'Key is not available');
    it.status = 'sold'; it.name = cleanText(body.name, 60); it.phone = cleanText(body.phone, 30); it.claimedAt = Date.now();
    save();
    return sendJson(res, 200, adminState());
  }

  /* claims: reset = person can claim again, access-key use is refunded */
  if (m === 'POST' && p === '/api/admin/claim/reset') {
    const c = db.claims.find((x) => x.id === body.id);
    if (!c) fail(404, 'Not found');
    db.claims = db.claims.filter((x) => x.id !== c.id);
    const ak = db.accessKeys.find((a) => a.id === c.accessKeyId);
    if (ak && ak.used > 0) ak.used--;
    save();
    return sendJson(res, 200, adminState());
  }

  fail(404, 'Not found');
}

function adminState() {
  const s = db.settings;
  const count = (st) => db.stock.filter((x) => x.status === st).length;
  return {
    settings: { title: s.title, subtitle: s.subtitle, hasAvatar: !!s.avatar, avatarV: s.avatarV },
    stats: { accessKeys: db.accessKeys.length, available: count('available'), claimed: count('claimed'), sold: count('sold') },
    accessKeys: db.accessKeys.slice().reverse(),
    products: db.products.map((x) => ({
      id: x.id, name: x.name,
      available: db.stock.filter((s) => s.productId === x.id && s.status === 'available').length,
      total: db.stock.filter((s) => s.productId === x.id).length
    })),
    stock: db.stock.slice().reverse(),
    claims: db.claims.slice().reverse().map((c) => ({ id: c.id, name: c.name, phone: c.phone, accessCode: c.accessCode, productName: c.productName, key: c.key, at: c.at }))
  };
}

/* ------------------------------ static + server ------------------------------ */
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' };
const DEFAULT_AVATAR = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200"><defs><radialGradient id="g" cx="50%" cy="40%" r="70%"><stop offset="0" stop-color="#3a0a10"/><stop offset="1" stop-color="#0b0204"/></radialGradient></defs><rect width="200" height="200" fill="url(#g)"/><text x="100" y="118" text-anchor="middle" font-family="Arial Black,Arial,sans-serif" font-weight="900" font-size="70" fill="#ff2b3d">SX</text></svg>';

function setSecurityHeaders(res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; frame-ancestors 'none'");
}
function ensureDid(req, res) {
  let did = parseCookies(req).did;
  if (!did || !/^[a-f0-9]{32}$/.test(did)) {
    did = crypto.randomBytes(16).toString('hex');
    addCookie(res, 'did=' + did + '; Path=/; Max-Age=315360000; HttpOnly; SameSite=Lax' + (isHttps(req) ? '; Secure' : ''));
  }
  return did;
}
function sendFile(res, file) {
  fs.readFile(file, (err, buf) => {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain' }); return res.end('Not found'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(buf);
  });
}

const server = http.createServer(async (req, res) => {
  try {
    const p = new URL(req.url, 'http://x').pathname;
    setSecurityHeaders(res);
    const did = ensureDid(req, res);
    if (p.startsWith('/api/')) return await api(req, res, p, did);
    if (p === '/avatar') {
      const a = db.settings.avatar;
      if (!a) { res.writeHead(200, { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'no-cache' }); return res.end(DEFAULT_AVATAR); }
      const mt = a.slice(5, a.indexOf(';'));
      res.writeHead(200, { 'Content-Type': mt, 'Cache-Control': 'public, max-age=31536000, immutable' });
      return res.end(Buffer.from(a.slice(a.indexOf(',') + 1), 'base64'));
    }
    if (p === '/' ) return sendFile(res, path.join(PUBLIC_DIR, 'index.html'));
    if (p === '/admin' || p === '/admin/') return sendFile(res, path.join(PUBLIC_DIR, 'admin.html'));
    const file = path.normalize(path.join(PUBLIC_DIR, p));
    if (!file.startsWith(PUBLIC_DIR + path.sep) || path.basename(file).startsWith('.')) { res.writeHead(404); return res.end('Not found'); }
    return sendFile(res, file);
  } catch (e) {
    if (e instanceof HttpError) return sendJson(res, e.status, { error: e.message });
    console.error(e);
    sendJson(res, 500, { error: 'Server error' });
  }
});

loadDb().then(() => server.listen(PORT, () => console.log('Running on port ' + PORT)));
