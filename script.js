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
  r.onupgradeneeded = () => r.result.createObjectStore('stamps', { keyPath: 'id' });
  r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
});
async function db(mode, fn) {
  const d = await dbp;
  return new Promise((res, rej) => {
    const tx = d.transaction('stamps', mode), store = tx.objectStore('stamps');
    const out = fn(store);
    tx.oncomplete = () => res(out && out.result !== undefined ? out.result : out);
    tx.onerror = () => rej(tx.error);
    if (out && 'onsuccess' in out) out.onsuccess = () => res(out.result);
  });
}
const getAll = () => db('readonly', s => s.getAll());
const putStamp = st => db('readwrite', s => s.put(st));
const delStamp = id => db('readwrite', s => s.delete(id));

/* ---------- State / render ---------- */
let stamps = [], current = null;
const fmtDate = iso => new Date(iso).toLocaleDateString('en-GB',
  { day: '2-digit', month: 'short', year: 'numeric' }).toUpperCase();

function stampHTML(st) {
  return `<div class="photo-wrap"><img src="${st.photo}" alt="${escapeHtml(st.place)}"
    style="transform:translate(${st.panX * 100}%,${st.panY * 100}%) scale(${st.zoom})"></div>
    <div class="stamp-foot"><span class="place">${escapeHtml(st.place)}</span><span class="date">${fmtDate(st.date)}</span></div>`;
}
function escapeHtml(s) { return String(s).replace(/[&<>"']/g, c =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }

async function render() {
  stamps = (await getAll()).sort((a, b) => b.date.localeCompare(a.date));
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
  perforateAll();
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
  stopCamera();
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    $('#stageMsg').textContent = 'Camera not available — tap the gallery icon to upload.';
    return;
  }
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: 'environment', width: { ideal: 1280 }, height: { ideal: 1707 } },
      audio: false });
    cam.srcObject = stream; await cam.play();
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
    $('#stageMsg').textContent = 'Camera blocked — tap the gallery icon to upload a photo.';
  }
}
function stopCamera() {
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

function toDataURL(source, sw, sh, sx = 0, sy = 0) {
  const max = 1100, scale = Math.min(1, max / Math.max(sw, sh));
  const c = document.createElement('canvas');
  c.width = Math.round(sw * scale); c.height = Math.round(sh * scale);
  c.getContext('2d').drawImage(source, sx, sy, sw, sh, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', 0.85);
}
function updatePreviewFoot() {
  $('#previewPlace').textContent = $('#place').value.trim() || 'Somewhere';
  $('#previewDate').textContent = fmtDate(new Date().toISOString());
}
$('#place').addEventListener('input', updatePreviewFoot);
function beginEdit(photo) {
  draft = { photo, zoom: 1, panX: 0, panY: 0 };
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
    beginEdit(toDataURL(cam, w, h, (cam.videoWidth - w) / 2, (cam.videoHeight - h) / 2));
  } else {
    beginEdit(toDataURL(cam, cam.videoWidth, cam.videoHeight));
  }
};
$('#galleryBtn').onclick = () => $('#fileInput').click();
$('#heroUpload').onclick = () => { openEditor(); $('#fileInput').click(); };
$('#fileInput').onchange = async e => {
  const file = e.target.files[0]; e.target.value = '';
  if (!file) return;
  if (editor.hidden) { editor.hidden = false; document.body.style.overflow = 'hidden'; }
  try {
    let bmp;
    try { bmp = await createImageBitmap(file, { imageOrientation: 'from-image' }); }
    catch (_) { bmp = await createImageBitmap(file); }
    beginEdit(toDataURL(bmp, bmp.width, bmp.height));
  } catch (_) { toast('Could not read that photo'); }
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
let drag = null;
preview.addEventListener('pointerdown', e => {
  drag = { x: e.clientX, y: e.clientY, panX: draft.panX, panY: draft.panY,
           w: preview.clientWidth, h: preview.clientHeight };
  preview.setPointerCapture(e.pointerId);
});
preview.addEventListener('pointermove', e => {
  if (!drag || !draft) return;
  draft.panX = drag.panX + (e.clientX - drag.x) / drag.w;
  draft.panY = drag.panY + (e.clientY - drag.y) / drag.h;
  clampPan(); updatePreview();
});
preview.addEventListener('pointerup', () => drag = null);
preview.addEventListener('pointercancel', () => drag = null);
$('#retakeBtn').onclick = () => { draft = null; setEditorMode('msg');
  $('#stageMsg').textContent = 'Starting camera…'; startCamera(); };
$('#editorClose').onclick = closeEditor;
$('#saveBtn').onclick = async () => {
  if (!draft) return;
  const st = { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 7),
    photo: draft.photo, zoom: draft.zoom, panX: draft.panX, panY: draft.panY,
    place: $('#place').value.trim() || 'Somewhere', date: new Date().toISOString() };
  try { await putStamp(st); } catch (_) { toast('Storage full — delete a stamp first'); return; }
  closeEditor(); await render(); toast('Stamp added to your collection');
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

/* ---------- Detail / export ---------- */
function openDetail(st) {
  current = st;
  $('#detailStamp').innerHTML = `<div class="stamp">${stampHTML(st)}</div>`;
  $('#detailMeta').textContent = `${st.place} · ${fmtDate(st.date)}`;
  $('#detail').hidden = false; document.body.style.overflow = 'hidden';
  perforateAll($('#detail'));
}
function closeDetail() { $('#detail').hidden = true; document.body.style.overflow = ''; }
$('#detailClose').onclick = closeDetail;
$('#deleteBtn').onclick = async () => {
  if (!current || !confirm('Delete this stamp?')) return;
  await delStamp(current.id); closeDetail(); await render(); toast('Stamp deleted');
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
  if (!current) return;
  const c = await renderStampCanvas(current);
  c.toBlob(async blob => {
    const file = new File([blob], 'stamply-stamp.png', { type: 'image/png' });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      try { await navigator.share({ files: [file], title: 'My stamp — ' + current.place }); }
      catch (_) {}
    } else {
      toast('Sharing is not supported on this device');
    }
  }, 'image/png');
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
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});

perforateAll();
render().catch(() => toast('Could not load your stamps'));
