'use strict';
const $ = s => document.querySelector(s);

/* ---------- Perforated stamp edge ----------
   Like a real postage stamp: fine punched holes along every edge.
   Each hole centre sits just outside the edge, so the notch is
   shallow and a small flat tooth is left between holes.
   White frame and footer sit inside the perforated edge. */
const PERF_X = 21, PERF_Y = 28;
function perforationPoints(w, h, nx = PERF_X, ny = PERF_Y, seg = 8) {
  const pts = [[0, 0]], px = w / nx, py = h / ny;
  const notch = p => { const r = p * 0.46, d = p * 0.13;
    return { r, d, a: Math.sqrt(r * r - d * d) }; };
  const arc = (r, d, a, t) => -d + Math.sqrt(Math.max(0, r * r - t * t));
  { const { r, d, a } = notch(px);                       // top, left → right
    for (let i = 0; i < nx; i++) { const cx = (i + 0.5) * px;
      pts.push([cx - a, 0]);
      for (let j = 1; j < seg; j++) { const t = -a + 2 * a * j / seg;
        pts.push([cx + t, arc(r, d, a, t)]); }
      pts.push([cx + a, 0]); } }
  pts.push([w, 0]);
  { const { r, d, a } = notch(py);                       // right, top → bottom
    for (let i = 0; i < ny; i++) { const cy = (i + 0.5) * py;
      pts.push([w, cy - a]);
      for (let j = 1; j < seg; j++) { const t = -a + 2 * a * j / seg;
        pts.push([w - arc(r, d, a, t), cy + t]); }
      pts.push([w, cy + a]); } }
  pts.push([w, h]);
  { const { r, d, a } = notch(px);                       // bottom, right → left
    for (let i = nx - 1; i >= 0; i--) { const cx = (i + 0.5) * px;
      pts.push([cx + a, h]);
      for (let j = 1; j < seg; j++) { const t = a - 2 * a * j / seg;
        pts.push([cx + t, h - arc(r, d, a, t)]); }
      pts.push([cx - a, h]); } }
  pts.push([0, h]);
  { const { r, d, a } = notch(py);                       // left, bottom → top
    for (let i = ny - 1; i >= 0; i--) { const cy = (i + 0.5) * py;
      pts.push([0, cy + a]);
      for (let j = 1; j < seg; j++) { const t = a - 2 * a * j / seg;
        pts.push([arc(r, d, a, t), cy + t]); }
      pts.push([0, cy - a]); } }
  return pts;
}
function applyPerforation(el) {
  const pts = perforationPoints(3, 4);
  el.style.clipPath = 'polygon(' + pts.map(([x, y]) =>
    (x / 3 * 100).toFixed(3) + '% ' + (y / 4 * 100).toFixed(3) + '%').join(',') + ')';
}
function perforateAll(root = document) { root.querySelectorAll('.stamp').forEach(applyPerforation); }
function applyTransforms(root = document) {
  root.querySelectorAll('img[data-transform]').forEach(img => { img.style.transform = img.dataset.transform; });
}

/* Camera frame guide: fine perforated outline */
(function guide() {
  const pts = perforationPoints(300, 400);
  $('#frameGuide').innerHTML =
    `<svg viewBox="0 0 300 400" width="100%" height="100%" preserveAspectRatio="none">
       <polygon points="${pts.map(p => p.map(n => n.toFixed(1)).join(',')).join(' ')}"
         fill="none" stroke="#fff" stroke-width="2.2" stroke-linejoin="round"/></svg>`;
})();

/* ---------- Local storage (IndexedDB) ---------- */
const dbp = new Promise((res, rej) => {
  const r = indexedDB.open('stamply', 2);
  r.onupgradeneeded = () => {
    if (!r.result.objectStoreNames.contains('stamps')) r.result.createObjectStore('stamps', { keyPath: 'id' });
    if (!r.result.objectStoreNames.contains('accountCache')) r.result.createObjectStore('accountCache', { keyPath: 'key' });
  };
  r.onblocked = () => rej(new Error('blocked'));
  r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
});
async function db(mode, fn, storeName = 'stamps') {
  const d = await dbp;
  return new Promise((res, rej) => {
    const tx = d.transaction(storeName, mode), store = tx.objectStore(storeName);
    const out = fn(store);
    tx.oncomplete = () => res(out && out.result !== undefined ? out.result : out);
    tx.onerror = () => rej(tx.error); tx.onabort = () => rej(tx.error || new Error('aborted'));
    if (out && 'onsuccess' in out) out.onsuccess = () => res(out.result);
  });
}
const getAll = () => db('readonly', s => s.getAll());
const putStamp = st => db('readwrite', s => s.put(st));
const delStamp = id => db('readwrite', s => s.delete(id));
const cacheAll = () => db('readonly', s => s.getAll(), 'accountCache');
const cachePut = rec => db('readwrite', s => s.put(rec), 'accountCache');
const cacheDel = key => db('readwrite', s => s.delete(key), 'accountCache');


/* ---------- Private account backend ----------
   Worker + D1 + private KV: images have no public URL and are served
   only to the logged-in owner. Google sign-in stays hidden until a
   Client ID with origin https://sauravhhh.com is configured. */
const API_BASE = 'https://stamply-api.saurabhh.workers.dev';
const GOOGLE_CLIENT_ID = ''; // set when OAuth client for sauravhhh.com exists
let auth = null;
try { auth = JSON.parse(localStorage.getItem('stamply-auth') || 'null'); } catch (_) { auth = null; }
if (!auth || !auth.token || !auth.user || !auth.user.id) auth = null;

async function api(path, opts = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), opts.timeout || 30000);
  try {
    const res = await fetch(API_BASE + path, {
      method: opts.method || 'GET',
      headers: {
        ...(opts.body ? { 'Content-Type': 'application/json' } : {}),
        ...(auth && !opts.noAuth ? { 'Authorization': 'Bearer ' + auth.token } : {}),
      },
      body: opts.body ? JSON.stringify(opts.body) : undefined,
      signal: ctrl.signal,
    });
    if (opts.blob) {
      if (!res.ok) throw Object.assign(new Error('request failed'), { status: res.status });
      return res.blob();
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(data.error || 'Something went wrong. Try again.'), { status: res.status });
    return data;
  } finally { clearTimeout(timer); }
}
function setAuth(next) {
  auth = next;
  if (auth) localStorage.setItem('stamply-auth', JSON.stringify(auth));
  else localStorage.removeItem('stamply-auth');
  updateAccountUI();
}
function blobToBase64(blob) {
  return new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(String(r.result).split(',')[1] || '');
    r.onerror = rej; r.readAsDataURL(blob);
  });
}
async function uploadStampImage(st, blob) {
  const data = await api('/stamps', { method: 'POST', timeout: 60000, body: {
    clientId: st.clientId, place: st.place, date: st.date,
    imageBase64: await blobToBase64(blob),
  } });
  return data.stamp;
}

/* ---------- State / render ---------- */
let stamps = [], current = null, legacyStamps = [];
const fmtDate = iso => new Date(iso).toLocaleDateString('en-GB',
  { day: '2-digit', month: 'short', year: 'numeric' }).toUpperCase();

const isValidStamp = st => st && typeof st.id === 'string' && typeof st.photo === 'string'
  && st.photo.startsWith('data:image/') && Number.isFinite(st.zoom)
  && Number.isFinite(st.panX) && Number.isFinite(st.panY) && !isNaN(Date.parse(st.date));
const cleanPlace = v => String(v || '').replace(/[\x00-\x1f\x7f]/g, ' ')
  .replace(/\s+/g, ' ').trim().slice(0, 28);
function escapeHtml(s) { return String(s).replace(/[&<>"']/g, c =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }

function clearStampURLs() {
  stamps.forEach(st => { if (st.imageUrl) URL.revokeObjectURL(st.imageUrl); });
}
function render() {
  const loggedIn = !!auth;
  $('#hero').hidden = loggedIn && stamps.length > 0;
  $('#collection').hidden = !loggedIn || stamps.length === 0;
  $('#fab').hidden = !loggedIn || stamps.length === 0;
  $('#count').textContent = stamps.length;
  const grid = $('#grid'); grid.innerHTML = '';
  stamps.forEach((st, i) => {
    const b = document.createElement('button');
    b.className = 'stamp finished'; b.style.animationDelay = (i % 12) * 40 + 'ms';
    b.innerHTML = st.imageUrl
      ? `<img src="${st.imageUrl}" alt="${escapeHtml(st.place)}" loading="lazy" decoding="async">`
      : '';
    b.setAttribute('aria-label', 'Stamp: ' + st.place);
    b.onclick = () => openDetail(st);
    grid.appendChild(b);
  });
  updateClaimBanner();
}
function updateClaimBanner() {
  const show = !!auth && legacyStamps.length > 0;
  $('#claimBanner').hidden = !show;
  if (show) $('#claimText').textContent =
    legacyStamps.length + (legacyStamps.length === 1 ? ' stamp is' : ' stamps are') +
    ' on this device from before accounts. Add ' +
    (legacyStamps.length === 1 ? 'it' : 'them') + ' to @' + auth.user.username +
    '? Only you will see ' + (legacyStamps.length === 1 ? 'it.' : 'them.');
}
async function loadLegacyStamps() {
  try { legacyStamps = (await getAll()).filter(isValidStamp); }
  catch (_) { legacyStamps = []; }
}
async function cacheRecord(st) {
  if (!auth || !st.blob) return;
  await cachePut({ key: auth.user.id + ':' + st.clientId, userId: auth.user.id,
    id: st.id || '', clientId: st.clientId, place: st.place, date: st.date,
    pending: !!st.pending, blob: st.blob }).catch(() => {});
}
async function loadAccountStamps() {
  clearStampURLs(); stamps = [];
  if (!auth) { render(); return; }
  const userId = auth.user.id;
  // Offline-first: this account's cache only, never another user's.
  let cached = [];
  try { cached = (await cacheAll()).filter(r => r.userId === userId && r.blob); } catch (_) {}
  const byClient = new Map(cached.map(r => [r.clientId, r]));
  let serverStamps = null;
  try {
    const data = await api('/stamps');
    serverStamps = data.stamps;
  } catch (e) {
    if (e.status === 401) { await handleSessionExpired(); return; }
  }
  if (serverStamps) {
    const seen = new Set();
    for (const meta of serverStamps) {
      seen.add(meta.clientId);
      let rec = byClient.get(meta.clientId);
      let blob = rec && rec.blob;
      if (!blob) {
        try { blob = await api('/stamps/' + meta.id + '/image', { blob: true }); }
        catch (_) { continue; }
      }
      const st = { ...meta, blob, pending: false, imageUrl: URL.createObjectURL(blob) };
      stamps.push(st); cacheRecord(st);
    }
    // Pending uploads from this account stay visible and retry.
    for (const rec of cached) {
      if (rec.pending && !seen.has(rec.clientId)) {
        stamps.push({ id: '', clientId: rec.clientId, place: rec.place, date: rec.date,
          blob: rec.blob, pending: true, imageUrl: URL.createObjectURL(rec.blob) });
      }
    }
    // Drop cache rows the server no longer has (deleted on another device).
    for (const rec of cached) {
      if (!rec.pending && !seen.has(rec.clientId)) cacheDel(rec.key).catch(() => {});
    }
  } else {
    for (const rec of cached) {
      stamps.push({ id: rec.id || '', clientId: rec.clientId, place: rec.place, date: rec.date,
        blob: rec.blob, pending: !!rec.pending, imageUrl: URL.createObjectURL(rec.blob) });
    }
  }
  stamps.sort((a, b) => b.date.localeCompare(a.date));
  render();
  retryPendingUploads();
}
let retrying = false;
async function retryPendingUploads() {
  if (retrying || !auth || !navigator.onLine) return;
  const pending = stamps.filter(st => st.pending && st.blob);
  if (!pending.length) return;
  retrying = true;
  try {
    for (const st of pending) {
      try {
        const saved = await uploadStampImage(st, st.blob);
        st.id = saved.id; st.pending = false; await cacheRecord(st);
      } catch (e) { if (e.status === 401) { await handleSessionExpired(); } break; }
    }
  } finally { retrying = false; }
}
async function handleSessionExpired() {
  const userId = auth && auth.user.id;
  setAuth(null); clearStampURLs(); stamps = [];
  if (userId) {
    try { (await cacheAll()).filter(r => r.userId === userId && !r.pending)
      .forEach(r => cacheDel(r.key).catch(() => {})); } catch (_) {}
  }
  render(); toast('Session expired — log in again');
}

/* ---------- Toast ---------- */
let toastTimer;
function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), 2400);
}

/* ---------- Account UI ---------- */
let authMode = 'login';
function updateAccountUI() {
  $('#accountBtn').textContent = auth ? '@' + auth.user.username : 'Log in';
  $('#authLoggedOut').hidden = !!auth;
  $('#authLoggedIn').hidden = !auth;
  if (auth) $('#authHello').textContent = 'Hello, @' + auth.user.username;
}
function setAuthMode(mode) {
  authMode = mode;
  $('#tabLogin').classList.toggle('active', mode === 'login');
  $('#tabSignup').classList.toggle('active', mode === 'signup');
  $('#authSubmitText').textContent = mode === 'login' ? 'LOG IN' : 'CREATE ACCOUNT';
  $('#authPassword').autocomplete = mode === 'login' ? 'current-password' : 'new-password';
  $('#authError').hidden = true;
}
function openAuth() {
  updateAccountUI();
  $('#authSheet').hidden = false; document.body.style.overflow = 'hidden';
  if (!auth) { setAuthMode('login'); setTimeout(() => $('#authUsername').focus(), 50); }
  initGoogleSignIn();
}
function closeAuth() { $('#authSheet').hidden = true; document.body.style.overflow = ''; }
$('#accountBtn').onclick = openAuth;
$('#authClose').onclick = closeAuth;
$('#tabLogin').onclick = () => setAuthMode('login');
$('#tabSignup').onclick = () => setAuthMode('signup');
$('#authForm').addEventListener('submit', async e => {
  e.preventDefault();
  const username = $('#authUsername').value.trim().toLowerCase();
  const password = $('#authPassword').value;
  const err = $('#authError');
  err.hidden = true;
  if (!/^[a-z0-9][a-z0-9_.-]{2,23}$/.test(username)) {
    err.textContent = 'Username must be 3-24 letters, numbers, dot, dash or underscore.';
    err.hidden = false; return;
  }
  if (password.length < 8) {
    err.textContent = 'Password must be at least 8 characters.';
    err.hidden = false; return;
  }
  $('#authSubmit').disabled = true;
  try {
    const data = await api(authMode === 'login' ? '/auth/login' : '/auth/signup',
      { method: 'POST', noAuth: true, body: { username, password } });
    $('#authPassword').value = '';
    clearStampURLs(); stamps = [];
    setAuth({ token: data.token, user: data.user });
    closeAuth();
    toast(authMode === 'login' ? 'Welcome back, @' + data.user.username
                               : 'Account created — your stamps are private');
    await loadAccountStamps();
  } catch (ex) {
    err.textContent = ex.message || 'Something went wrong. Try again.';
    err.hidden = false;
  } finally { $('#authSubmit').disabled = false; }
});
$('#logoutBtn').onclick = async () => {
  const userId = auth && auth.user.id;
  try { await api('/auth/logout', { method: 'POST', body: {} }); } catch (_) {}
  setAuth(null);
  clearStampURLs(); stamps = []; current = null;
  if (userId) {
    try { (await cacheAll()).filter(r => r.userId === userId && !r.pending)
      .forEach(r => cacheDel(r.key).catch(() => {})); } catch (_) {}
  }
  closeAuth(); render(); toast('Logged out');
};
/* Google OAuth: hidden until GOOGLE_CLIENT_ID is configured. */
let googleInitDone = false;
function initGoogleSignIn() {
  if (!GOOGLE_CLIENT_ID || googleInitDone || auth) return;
  googleInitDone = true;
  const script = document.createElement('script');
  script.src = 'https://accounts.google.com/gsi/client';
  script.onload = () => {
    if (!window.google || !google.accounts) return;
    google.accounts.id.initialize({
      client_id: GOOGLE_CLIENT_ID,
      callback: async resp => {
        try {
          const data = await api('/auth/google', { method: 'POST', noAuth: true,
            body: { idToken: resp.credential } });
          clearStampURLs(); stamps = [];
          setAuth({ token: data.token, user: data.user });
          closeAuth(); toast('Welcome, @' + data.user.username);
          await loadAccountStamps();
        } catch (ex) { toast(ex.message || 'Google sign-in failed'); }
      },
    });
    $('#googleSignIn').hidden = false;
    google.accounts.id.renderButton($('#googleSignIn'),
      { theme: 'outline', size: 'large', text: 'continue_with', width: 280 });
  };
  document.head.appendChild(script);
}
/* Claim pre-account device stamps into the logged-in account. */
$('#claimDismiss').onclick = () => { $('#claimBanner').hidden = true; };
$('#claimBtn').onclick = async () => {
  if (!auth || busy) return;
  busy = true; $('#claimBtn').disabled = true;
  let done = 0;
  try {
    for (const legacy of [...legacyStamps]) {
      const canvas = await renderStampCanvas(legacy);
      const blob = await new Promise(res => canvas.toBlob(res, 'image/png'));
      if (!blob) continue;
      const st = { clientId: legacy.id, place: legacy.place, date: legacy.date, blob };
      const saved = await uploadStampImage(st, blob); // server dedups by clientId
      st.id = saved.id;
      await cacheRecord(st);
      await delStamp(legacy.id);
      legacyStamps = legacyStamps.filter(x => x.id !== legacy.id);
      done++;
    }
    toast(done === 1 ? 'Stamp added to your account' : done + ' stamps added to your account');
    await loadAccountStamps();
  } catch (e) {
    toast(e.status === 401 ? 'Session expired — log in again'
                           : 'Could not add stamps — check connection and retry');
    if (e.status === 401) await handleSessionExpired();
    updateClaimBanner();
  } finally { busy = false; $('#claimBtn').disabled = false; }
};

/* ---------- Editor ---------- */
let stream = null, draft = null;
let camZoom = 1, camZoomCaps = null, torchOn = false;
let facingMode = 'environment', cameraGen = 0, busy = false;
const editor = $('#editor'), cam = $('#cam'), preview = $('#preview');

function setEditorMode(mode) { // 'camera' | 'edit' | 'msg'
  cam.hidden = mode !== 'camera';
  preview.hidden = mode !== 'edit';
  $('#frameGuide').hidden = mode === 'edit';
  $('#shutter').hidden = mode !== 'camera';
  $('#saveBtn').hidden = mode !== 'edit';
  $('#retakeBtn').hidden = mode !== 'edit';
  $('#zoomRow').hidden = mode !== 'edit';
  $('#camZoomRow').hidden = mode !== 'camera';
  $('#flashBtn').hidden = mode !== 'camera';
  $('#flipBtn').hidden = mode !== 'camera';
  $('#dragHint').hidden = mode !== 'edit';
  $('#placeRow').hidden = mode !== 'edit';
  $('#stageMsg').hidden = mode === 'edit';
  $('#stage').classList.toggle('editing', mode === 'edit');
}
async function openEditor() {
  if (!auth) { openAuth(); toast('Log in first — your stamps stay private'); return; }
  editor.hidden = false; document.body.style.overflow = 'hidden';
  draft = null; $('#place').value = '';
  setEditorMode('msg'); $('#stageMsg').textContent = 'Starting camera…';
  startCamera();
}
async function startCamera() {
  const gen = ++cameraGen;
  stopCamera(false);
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    $('#stageMsg').textContent = 'Camera not available — tap the gallery icon to upload.';
    return;
  }
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode, width: { ideal: 1280 }, height: { ideal: 1707 } },
      audio: false });
    if (gen !== cameraGen || editor.hidden) { stream.getTracks().forEach(t => t.stop()); stream = null; return; }
    cam.srcObject = stream; await cam.play();
    stream.getVideoTracks()[0].addEventListener('ended', () => {
      if (gen === cameraGen && !editor.hidden) $('#stageMsg').textContent = 'Camera stopped — tap the gallery icon to upload.';
    });
    const track = stream.getVideoTracks()[0];
    const caps = track.getCapabilities ? track.getCapabilities() : {};
    camZoomCaps = caps.zoom || null;
    const settings = track.getSettings ? track.getSettings() : {};
    camZoom = camZoomCaps ? (settings.zoom || camZoomCaps.min || 1) : 1;
    cam.style.transform = '';
    torchOn = false; updateFlashBtn();
    setEditorMode('camera');
    updateCamZoomUI();
    $('#stageMsg').textContent = 'Frame your place inside the stamp';
  } catch (e) {
    if (gen !== cameraGen) return;
    $('#stageMsg').textContent = e && e.name === 'NotAllowedError'
      ? 'Camera permission denied — allow camera, or tap the gallery icon to upload.'
      : 'Camera not available — tap the gallery icon to upload a photo.';
  }
}
function stopCamera(invalidate = true) {
  if (invalidate) cameraGen++;
  if (stream) { stream.getTracks().forEach(t => t.stop()); stream = null; }
  cam.srcObject = null; cam.style.transform = '';
  torchOn = false; updateFlashBtn();
}
/* Camera zoom: hardware zoom where available, digital crop otherwise */
function camZoomRange() {
  return camZoomCaps
    ? { min: camZoomCaps.min || 1, max: camZoomCaps.max || 1 }
    : { min: 1, max: 4 };
}
function updateCamZoomUI() {
  const { min, max } = camZoomRange();
  $('#camZoomLevel').textContent = camZoom.toFixed(1) + '×';
  $('#camZoomOut').disabled = camZoom <= min + 0.001;
  $('#camZoomIn').disabled = camZoom >= max - 0.001;
}
async function setCamZoom(z) {
  const { min, max } = camZoomRange();
  camZoom = Math.max(min, Math.min(max, z));
  if (camZoomCaps && stream) {
    try {
      await stream.getVideoTracks()[0].applyConstraints({ advanced: [{ zoom: camZoom }] });
      cam.style.transform = '';
    } catch (_) { cam.style.transform = 'scale(' + (camZoom / min) + ')'; }
  } else {
    cam.style.transform = camZoom > 1 ? 'scale(' + camZoom + ')' : '';
  }
  updateCamZoomUI();
}
$('#camZoomIn').onclick = () => setCamZoom(camZoom * 1.3);
$('#camZoomOut').onclick = () => setCamZoom(camZoom / 1.3);
/* Flashlight (torch): bolt icon when on, crossed bolt when off */
const FLASH_ON = '<svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor"><path d="M13 2 4.5 13.5H11L9.5 22 19 9.5h-6.5L13 2z"/></svg>';
const FLASH_OFF = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M13 2 5.2 12.4M9.2 13.5H11L9.5 22 17.6 11.2M19 9.5h-4.4" fill="currentColor" stroke="none" opacity=".45"/><path d="M4 4l16 16"/></svg>';
function updateFlashBtn() {
  const b = $('#flashBtn');
  b.innerHTML = torchOn ? FLASH_ON : FLASH_OFF;
  b.classList.toggle('torch-on', torchOn);
  b.setAttribute('aria-pressed', String(torchOn));
  b.setAttribute('aria-label', torchOn ? 'Turn flashlight off' : 'Turn flashlight on');
}
function closeEditor() { stopCamera(); editor.hidden = true; document.body.style.overflow = ''; }

function toDataURL(source, sw, sh, sx = 0, sy = 0, max = 1100) { const scale = Math.min(1, max / Math.max(sw, sh));
  const c = document.createElement('canvas');
  c.width = Math.round(sw * scale); c.height = Math.round(sh * scale);
  c.getContext('2d').drawImage(source, sx, sy, sw, sh, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', 0.85);
}
function updatePreviewFoot() {
  $('#previewPlace').textContent = cleanPlace($('#place').value) || 'Somewhere';
  $('#previewDate').textContent = fmtDate(new Date().toISOString());
}
$('#place').addEventListener('input', updatePreviewFoot);
function beginEdit(photo, thumb) {
  draft = { photo, thumb: thumb || photo, zoom: 1, panX: 0, panY: 0 };
  updatePreviewFoot();
  $('#previewImg').src = photo;
  $('#zoom').value = 1; updatePreview();
  stopCamera(); setEditorMode('edit'); perforateAll(editor);
}
function updatePreview() {
  if (!draft) return;
  $('#previewImg').style.transform =
    `translate(${draft.panX * 100}%,${draft.panY * 100}%) scale(${draft.zoom})`;
}
$('#shutter').onclick = () => {
  if (!cam.videoWidth) return;
  if (!camZoomCaps && camZoom > 1) { // digital zoom: capture the centre crop shown
    const w = cam.videoWidth / camZoom, h = cam.videoHeight / camZoom;
    const sx = (cam.videoWidth - w) / 2, sy = (cam.videoHeight - h) / 2;
    beginEdit(toDataURL(cam, w, h, sx, sy), toDataURL(cam, w, h, sx, sy, 420));
  } else {
    beginEdit(toDataURL(cam, cam.videoWidth, cam.videoHeight),
              toDataURL(cam, cam.videoWidth, cam.videoHeight, 0, 0, 420));
  }
};
$('#galleryBtn').onclick = () => $('#fileInput').click();
$('#heroUpload').onclick = () => { openEditor(); $('#fileInput').click(); };
$('#fileInput').onchange = async e => {
  const file = e.target.files[0]; e.target.value = '';
  if (!file) return;
  if (!/^image\//.test(file.type)) { toast('Please choose an image file'); return; }
  if (file.size > 25 * 1024 * 1024) { toast('Photo is too large (max 25 MB)'); return; }
  if (editor.hidden) { editor.hidden = false; document.body.style.overflow = 'hidden'; }
  try {
    let bmp;
    try { bmp = await createImageBitmap(file, { imageOrientation: 'from-image' }); }
    catch (_) { bmp = await createImageBitmap(file); }
    if (!bmp.width || !bmp.height || bmp.width > 16000 || bmp.height > 16000) throw new Error('size');
    beginEdit(toDataURL(bmp, bmp.width, bmp.height), toDataURL(bmp, bmp.width, bmp.height, 0, 0, 420));
    if (bmp.close) bmp.close();
  } catch (_) { toast('Could not read that photo — try JPG or PNG'); }
};
function setZoom(z) {
  if (!draft) return;
  draft.zoom = Math.max(1, Math.min(2.6, z));
  $('#zoom').value = draft.zoom;
  clampPan(); updatePreview();
}
$('#zoom').oninput = e => setZoom(parseFloat(e.target.value));
function clampPan() {
  const m = Math.max(0, (draft.zoom - 1) / 2);
  draft.panX = Math.max(-m, Math.min(m, draft.panX));
  draft.panY = Math.max(-m, Math.min(m, draft.panY));
}
let drag = null; const pointers = new Map(); let pinchDist = 0;
preview.addEventListener('pointerdown', e => {
  if (!draft) return;
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  preview.setPointerCapture(e.pointerId);
  if (pointers.size === 2) {
    const [a, b] = [...pointers.values()];
    pinchDist = Math.hypot(a.x - b.x, a.y - b.y); drag = null;
  } else {
    drag = { x: e.clientX, y: e.clientY, panX: draft.panX, panY: draft.panY,
             w: preview.clientWidth, h: preview.clientHeight };
  }
});
preview.addEventListener('pointermove', e => {
  if (!draft || !pointers.has(e.pointerId)) return;
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (pointers.size === 2) {
    const [a, b] = [...pointers.values()];
    const d = Math.hypot(a.x - b.x, a.y - b.y);
    if (pinchDist > 0) setZoom(draft.zoom * d / pinchDist);
    pinchDist = d; return;
  }
  if (!drag) return;
  draft.panX = drag.panX + (e.clientX - drag.x) / drag.w;
  draft.panY = drag.panY + (e.clientY - drag.y) / drag.h;
  clampPan(); updatePreview();
});
const endPointer = e => { pointers.delete(e.pointerId); drag = null; pinchDist = 0; };
preview.addEventListener('pointerup', endPointer);
preview.addEventListener('pointercancel', endPointer);
$('#retakeBtn').onclick = () => { draft = null; setEditorMode('msg');
  $('#stageMsg').textContent = 'Starting camera…'; startCamera(); };
$('#editorClose').onclick = closeEditor;
$('#saveBtn').onclick = async () => {
  if (!draft || busy) return;
  if (!auth) { closeEditor(); openAuth(); return; }
  busy = true; $('#saveBtn').disabled = true;
  try {
    const st = { id: '', clientId: Date.now().toString(36) + Math.random().toString(36).slice(2, 9),
      place: cleanPlace($('#place').value) || 'Somewhere', date: new Date().toISOString(),
      pending: true, blob: null, imageUrl: '' };
    const legacyShape = { photo: draft.photo, zoom: draft.zoom, panX: draft.panX,
      panY: draft.panY, place: st.place, date: st.date };
    const canvas = await renderStampCanvas(legacyShape);
    st.blob = await new Promise(res => canvas.toBlob(res, 'image/png'));
    if (!st.blob) throw new Error('image');
    st.imageUrl = URL.createObjectURL(st.blob);
    stamps.unshift(st);
    await cacheRecord(st);
    closeEditor(); render();
    try {
      const saved = await uploadStampImage(st, st.blob);
      st.id = saved.id; st.pending = false; await cacheRecord(st);
      toast('Stamp saved privately to your account');
    } catch (e) {
      if (e.status === 401) { await handleSessionExpired(); }
      else toast('Saved on this device — will upload to your account when online');
    }
  } catch (_) { toast('Could not save that stamp'); }
  finally { busy = false; $('#saveBtn').disabled = false; }
};
$('#flashBtn').onclick = async () => {
  if (!stream) { toast('Open the camera first'); return; }
  const next = !torchOn;
  try {
    await stream.getVideoTracks()[0].applyConstraints({ advanced: [{ torch: next }] });
    torchOn = next; updateFlashBtn();
    toast(torchOn ? 'Flashlight on' : 'Flashlight off');
  } catch (_) {
    toast('Flashlight not available on this device');
  }
};
updateFlashBtn();
$('#flipBtn').onclick = () => {
  facingMode = facingMode === 'environment' ? 'user' : 'environment';
  setEditorMode('msg'); $('#stageMsg').textContent = 'Switching camera…'; startCamera();
};
document.addEventListener('visibilitychange', () => {
  if (document.hidden && stream) { stopCamera(); if (!editor.hidden) {
    setEditorMode('msg'); $('#stageMsg').textContent = 'Camera paused — close and reopen, or upload a photo.'; } }
});

/* ---------- Detail / export ---------- */
function openDetail(st) {
  current = st;
  $('#detailStamp').innerHTML =
    `<div class="stamp finished"><img src="${st.imageUrl}" alt="${escapeHtml(st.place)}"></div>`;
  $('#detailMeta').textContent = `${st.place} · ${fmtDate(st.date)} · ` +
    (st.pending ? 'Waiting to upload' : 'Private to @' + (auth ? auth.user.username : 'you'));
  $('#detail').hidden = false; document.body.style.overflow = 'hidden'; $('#detailClose').focus();
}
function closeDetail() { $('#detail').hidden = true; document.body.style.overflow = ''; }
$('#detailClose').onclick = closeDetail;
$('#deleteBtn').onclick = async () => {
  if (!current || busy || !confirm('Delete this stamp from your account?')) return;
  busy = true; $('#deleteBtn').disabled = true;
  const st = current;
  try {
    if (st.id) await api('/stamps/' + st.id, { method: 'DELETE' });
    if (auth) await cacheDel(auth.user.id + ':' + st.clientId).catch(() => {});
    stamps = stamps.filter(x => x !== st);
    if (st.imageUrl) URL.revokeObjectURL(st.imageUrl);
    closeDetail(); render(); toast('Stamp deleted');
  } catch (e) {
    if (e.status === 401) { closeDetail(); await handleSessionExpired(); }
    else if (e.status === 404) {
      stamps = stamps.filter(x => x !== st); closeDetail(); render(); toast('Stamp deleted');
    } else toast('Could not delete — check connection and retry');
  } finally { busy = false; $('#deleteBtn').disabled = false; }
};

function renderStampCanvas(st) {
  return new Promise((resolve, reject) => {
    const W = 900, H = 1200, c = document.createElement('canvas');
    c.width = W; c.height = H;
    const ctx = c.getContext('2d');
    const pts = perforationPoints(W, H, PERF_X, PERF_Y, 12);
    const path = () => { ctx.beginPath();
      pts.forEach(([x, y], i) => i ? ctx.lineTo(x, y) : ctx.moveTo(x, y));
      ctx.closePath(); };
    const pad = W * 0.07, pw = W - pad * 2;
    const footH = W * 0.056 * 1.2, gap = W * 0.05, bot = W * 0.06;
    const ph = H - pad - bot - footH - gap;
    const img = new Image();
    img.onload = () => {
      ctx.save(); path(); ctx.clip();
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, W, H);
      ctx.save(); ctx.beginPath(); ctx.rect(pad, pad, pw, ph); ctx.clip();
      const cover = Math.max(pw / img.width, ph / img.height) * st.zoom;
      const dw = img.width * cover, dh = img.height * cover;
      ctx.drawImage(img, pad + (pw - dw) / 2 + st.panX * pw,
                         pad + (ph - dh) / 2 + st.panY * ph, dw, dh);
      ctx.restore();
      ctx.fillStyle = '#3a3d42';
      ctx.font = '600 ' + Math.round(W * 0.056) + 'px -apple-system, "Segoe UI", Roboto, Arial, sans-serif';
      ctx.textBaseline = 'top';
      const fy = pad + ph + gap, date = fmtDate(st.date);
      ctx.textAlign = 'right'; ctx.fillText(date, W - pad, fy);
      const maxPlace = pw - ctx.measureText(date).width - 24;
      let place = String(st.place).toUpperCase();
      while (place.length > 1 && ctx.measureText(place).width > maxPlace)
        place = place.slice(0, -2).trimEnd() + '…';
      ctx.textAlign = 'left'; ctx.fillText(place, pad, fy);
      ctx.restore();
      resolve(c);
    };
    img.onerror = reject; img.src = st.photo;
  });
}
$('#shareBtn').onclick = async () => {
  if (!current || busy) return;
  busy = true; $('#shareBtn').disabled = true;
  try {
    let blob = current.blob;
    if (!blob && current.id) blob = await api('/stamps/' + current.id + '/image', { blob: true });
    if (!blob) throw new Error('image');
    const file = new File([blob], 'stamply-stamp.png', { type: 'image/png' });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      try { await navigator.share({ files: [file], title: 'My stamp — ' + current.place }); }
      catch (_) {}
    } else {
      toast('Sharing is not supported on this device');
    }
  } catch (_) { toast('Could not prepare that stamp'); }
  finally { busy = false; $('#shareBtn').disabled = false; }
};

/* ---------- Misc ---------- */
$('#fab').onclick = openEditor;
$('#heroStart').onclick = openEditor;
$('#menuBtn').onclick = async () => {
  const url = location.href;
  if (navigator.share) { try { await navigator.share({ title: 'Stamply', url }); } catch (_) {} }
  else { try { await navigator.clipboard.writeText(url); toast('Link copied'); }
         catch (_) { toast(url); } }
};
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') { closeEditor(); closeDetail(); closeAuth(); }
});
let deferredInstall = null;
addEventListener('beforeinstallprompt', e => {
  e.preventDefault(); deferredInstall = e; $('#installBtn').hidden = false;
});
$('#installBtn').onclick = async () => {
  if (!deferredInstall) return;
  deferredInstall.prompt(); await deferredInstall.userChoice;
  deferredInstall = null; $('#installBtn').hidden = true;
};
addEventListener('offline', () => toast('You are offline — your stamps stay on this device'));
addEventListener('online', () => { toast('Back online'); retryPendingUploads(); });
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js').then(reg => {
    reg.addEventListener('updatefound', () => {
      const sw = reg.installing;
      if (sw) sw.addEventListener('statechange', () => {
        if (sw.state === 'installed' && navigator.serviceWorker.controller)
          toast('Stamply updated — reopen for the latest version');
      });
    });
  }).catch(() => {});
}

perforateAll();
updateAccountUI();
(async () => {
  await loadLegacyStamps();
  if (auth) {
    try {
      const me = await api('/me');
      if (me.user && me.user.id === auth.user.id) auth.user.username = me.user.username;
      updateAccountUI();
    } catch (e) {
      if (e.status === 401) { await handleSessionExpired(); return; }
    }
    await loadAccountStamps();
  } else {
    render();
  }
})().catch(() => toast('Could not load your stamps'));
