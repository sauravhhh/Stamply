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
  const r = indexedDB.open('stamply', 1);
  r.onupgradeneeded = () => { if (!r.result.objectStoreNames.contains('stamps')) r.result.createObjectStore('stamps', { keyPath: 'id' }); };
  r.onblocked = () => rej(new Error('blocked'));
  r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
});
async function db(mode, fn) {
  const d = await dbp;
  return new Promise((res, rej) => {
    const tx = d.transaction('stamps', mode), store = tx.objectStore('stamps');
    const out = fn(store);
    tx.oncomplete = () => res(out && out.result !== undefined ? out.result : out);
    tx.onerror = () => rej(tx.error); tx.onabort = () => rej(tx.error || new Error('aborted'));
    if (out && 'onsuccess' in out) out.onsuccess = () => res(out.result);
  });
}
const getAll = () => db('readonly', s => s.getAll());
const putStamp = st => db('readwrite', s => s.put(st));
const delStamp = id => db('readwrite', s => s.delete(id));


/* ---------- Cloudinary backend (unsigned upload) ----------
   Cloud: dfvvqstht · preset: stamply (unsigned, folder: stamply)
   The finished stamp image is uploaded on save; a local copy stays
   in IndexedDB so the collection still works offline. No API secret
   is used or needed in the browser. */
const CLOUDINARY_CLOUD = 'dfvvqstht';
const CLOUDINARY_PRESET = 'stamply';
let syncing = false;
async function uploadStampToCloud(st) {
  const canvas = await renderStampCanvas(st);
  const blob = await new Promise(res => canvas.toBlob(res, 'image/png'));
  if (!blob) throw new Error('image');
  const form = new FormData();
  form.append('file', blob, 'stamply-' + st.id + '.png');
  form.append('upload_preset', CLOUDINARY_PRESET);
  form.append('tags', 'stamply');
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 30000);
  try {
    const res = await fetch(
      'https://api.cloudinary.com/v1_1/' + CLOUDINARY_CLOUD + '/image/upload',
      { method: 'POST', body: form, signal: ctrl.signal });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.secure_url ||
        !data.secure_url.startsWith('https://res.cloudinary.com/' + CLOUDINARY_CLOUD + '/'))
      throw new Error((data.error && data.error.message) || 'upload failed');
    st.cloudUrl = data.secure_url;
    st.cloudPublicId = data.public_id || '';
    st.cloudSyncedAt = new Date().toISOString();
    await putStamp(st);
    return st;
  } finally { clearTimeout(timer); }
}
async function syncPendingStamps(announce) {
  if (syncing || !navigator.onLine) return;
  const pending = stamps.filter(st => !st.cloudUrl);
  if (!pending.length) return;
  syncing = true;
  let done = 0;
  try {
    for (const st of pending) {
      try { await uploadStampToCloud(st); done++; } catch (_) { break; }
    }
  } finally { syncing = false; }
  if (done && announce) toast(done === 1 ? 'Stamp saved to cloud' : done + ' stamps saved to cloud');
  else if (!done && announce) toast('Saved on this device — cloud save will retry when online');
}

/* ---------- State / render ---------- */
let stamps = [], current = null;
const fmtDate = iso => new Date(iso).toLocaleDateString('en-GB',
  { day: '2-digit', month: 'short', year: 'numeric' }).toUpperCase();

const isValidStamp = st => st && typeof st.id === 'string' && typeof st.photo === 'string'
  && st.photo.startsWith('data:image/') && Number.isFinite(st.zoom)
  && Number.isFinite(st.panX) && Number.isFinite(st.panY) && !isNaN(Date.parse(st.date));
const cleanPlace = v => String(v || '').replace(/[\x00-\x1f\x7f]/g, ' ')
  .replace(/\s+/g, ' ').trim().slice(0, 28);
function stampHTML(st, thumb = false) {
  const src = thumb && typeof st.thumb === 'string' && st.thumb.startsWith('data:image/') ? st.thumb : st.photo;
  return `<div class="photo-wrap"><img src="${src}" alt="${escapeHtml(st.place)}" loading="lazy" decoding="async"
    data-transform="translate(${st.panX * 100}%,${st.panY * 100}%) scale(${st.zoom})"></div>
    <div class="stamp-foot"><span class="place">${escapeHtml(st.place)}</span><span class="date">${fmtDate(st.date)}</span></div>`;
}
function escapeHtml(s) { return String(s).replace(/[&<>"']/g, c =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }

async function render() {
  stamps = (await getAll()).filter(isValidStamp).sort((a, b) => b.date.localeCompare(a.date));
  $('#hero').hidden = stamps.length > 0;
  $('#collection').hidden = stamps.length === 0;
  $('#fab').hidden = stamps.length === 0;
  $('#count').textContent = stamps.length;
  const grid = $('#grid'); grid.innerHTML = '';
  stamps.forEach((st, i) => {
    const b = document.createElement('button');
    b.className = 'stamp'; b.style.animationDelay = (i % 12) * 40 + 'ms';
    b.innerHTML = stampHTML(st, true);
    b.setAttribute('aria-label', 'Stamp: ' + st.place);
    b.onclick = () => openDetail(st);
    grid.appendChild(b);
  });
  perforateAll(); applyTransforms();
}

/* ---------- Toast ---------- */
let toastTimer;
function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), 2400);
}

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
  busy = true; $('#saveBtn').disabled = true;
  try {
    if (navigator.storage && navigator.storage.estimate) {
      const { usage = 0, quota = 0 } = await navigator.storage.estimate();
      if (quota && usage / quota > 0.92) { toast('Storage almost full — delete a stamp first'); return; }
    }
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
    const st = { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 7),
      photo: draft.photo, thumb: draft.thumb, zoom: draft.zoom, panX: draft.panX, panY: draft.panY,
      place: cleanPlace($('#place').value) || 'Somewhere', date: new Date().toISOString() };
    await putStamp(st);
    closeEditor(); await render(); toast('Stamp added — saving to cloud…');
    syncPendingStamps(true);
  } catch (_) { toast('Could not save — storage may be full'); }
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
  $('#detailStamp').innerHTML = `<div class="stamp">${stampHTML(st)}</div>`;
  $('#detailMeta').textContent = `${st.place} · ${fmtDate(st.date)} · ${st.cloudUrl ? 'Saved to cloud' : 'On this device'}`;
  $('#detail').hidden = false; document.body.style.overflow = 'hidden'; $('#detailClose').focus();
  perforateAll($('#detail')); applyTransforms($('#detail'));
}
function closeDetail() { $('#detail').hidden = true; document.body.style.overflow = ''; }
$('#detailClose').onclick = closeDetail;
$('#deleteBtn').onclick = async () => {
  if (!current || busy || !confirm(current.cloudUrl
    ? 'Delete this stamp from this device? The cloud copy stays in Cloudinary.'
    : 'Delete this stamp?')) return;
  busy = true; $('#deleteBtn').disabled = true;
  try { await delStamp(current.id); closeDetail(); await render(); toast('Stamp deleted'); }
  catch (_) { toast('Could not delete that stamp'); }
  finally { busy = false; $('#deleteBtn').disabled = false; }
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
  const c = await renderStampCanvas(current);
  c.toBlob(async blob => {
    busy = false; $('#shareBtn').disabled = false;
    if (!blob) { toast('Could not prepare that stamp'); return; }
    const file = new File([blob], 'stamply-stamp.png', { type: 'image/png' });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      try { await navigator.share({ files: [file], title: 'My stamp — ' + current.place }); }
      catch (_) {}
    } else {
      toast('Sharing is not supported on this device');
    }
  }, 'image/png');
  } catch (_) { busy = false; $('#shareBtn').disabled = false; toast('Could not prepare that stamp'); }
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
  if (e.key === 'Escape') { closeEditor(); closeDetail(); }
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
addEventListener('offline', () => toast('You are offline — stamps still work on this device'));
addEventListener('online', () => { toast('Back online'); syncPendingStamps(true); });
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
render().then(() => syncPendingStamps(false))
  .catch(() => toast('Could not load your stamps'));
