'use strict';
const $ = s => document.querySelector(s);

/* ---------- Perforated stamp edge ---------- */
function scallopPoints(w, h, nx, ny, seg = 7) {
  const pts = [], rx = w / nx / 2, ry = h / ny / 2;
  for (let i = 0; i < nx; i++) { const cx = rx + i * 2 * rx;
    for (let j = 0; j <= seg; j++) { const t = Math.PI - j / seg * Math.PI;
      pts.push([cx + rx * Math.cos(t), rx * Math.sin(t)]); } }
  for (let i = 0; i < ny; i++) { const cy = ry + i * 2 * ry;
    for (let j = 1; j <= seg; j++) { const t = -Math.PI / 2 + j / seg * Math.PI;
      pts.push([w - rx * Math.cos(t), cy + ry * Math.sin(t)]); } }
  for (let i = nx - 1; i >= 0; i--) { const cx = rx + i * 2 * rx;
    for (let j = 1; j <= seg; j++) { const t = j / seg * Math.PI;
      pts.push([cx + rx * Math.cos(t), h - rx * Math.sin(t)]); } }
  for (let i = ny - 1; i >= 0; i--) { const cy = ry + i * 2 * ry;
    for (let j = 1; j < seg; j++) { const t = Math.PI / 2 + j / seg * Math.PI;
      pts.push([-rx * Math.cos(t), cy + ry * Math.sin(t)]); } }
  return pts;
}
function applyPerforation(el) {
  const pts = scallopPoints(3, 4, 9, 12);
  el.style.clipPath = 'polygon(' + pts.map(([x, y]) =>
    (x / 3 * 100).toFixed(2) + '% ' + (y / 4 * 100).toFixed(2) + '%').join(',') + ')';
}
function perforateAll(root = document) { root.querySelectorAll('.stamp').forEach(applyPerforation); }

/* Camera frame guide: white scalloped outline */
(function guide() {
  const pts = scallopPoints(300, 400, 9, 12);
  $('#frameGuide').innerHTML =
    `<svg viewBox="0 0 300 400" width="100%" height="100%" preserveAspectRatio="none">
       <polygon points="${pts.map(p => p.map(n => n.toFixed(1)).join(',')).join(' ')}"
         fill="none" stroke="#fff" stroke-width="3" stroke-linejoin="round"/></svg>`;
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

function stampHTML(st, short) {
  return `<div class="photo-wrap"><img src="${st.photo}" alt="${escapeHtml(st.place)}"
    style="transform:translate(${st.panX * 100}%,${st.panY * 100}%) scale(${st.zoom})"></div>
    <div class="stamp-foot"><span>${escapeHtml(st.place)}</span><span>${short ? new Date(st.date).toLocaleDateString('en-GB',{day:'2-digit',month:'2-digit',year:'2-digit'}).replace(/\//g,'.') : fmtDate(st.date)}</span></div>`;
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
const editor = $('#editor'), cam = $('#cam'), preview = $('#preview');

function setEditorMode(mode) { // 'camera' | 'edit' | 'msg'
  cam.hidden = mode !== 'camera';
  preview.hidden = mode !== 'edit';
  $('#frameGuide').hidden = mode === 'edit';
  $('#shutter').hidden = mode !== 'camera';
  $('#saveBtn').hidden = mode !== 'edit';
  $('#retakeBtn').hidden = mode !== 'edit';
  $('#zoomRow').hidden = mode !== 'edit';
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
    setEditorMode('camera');
    $('#stageMsg').textContent = 'Frame your place inside the stamp';
    const track = stream.getVideoTracks()[0];
    const caps = track.getCapabilities ? track.getCapabilities() : {};
    $('#flashBtn').hidden = !caps.torch;
  } catch (e) {
    $('#stageMsg').textContent = 'Camera blocked — tap the gallery icon to upload a photo.';
  }
}
function stopCamera() {
  if (stream) { stream.getTracks().forEach(t => t.stop()); stream = null; }
  cam.srcObject = null;
}
function closeEditor() { stopCamera(); editor.hidden = true; document.body.style.overflow = ''; }

function toDataURL(source, sw, sh) {
  const max = 1100, scale = Math.min(1, max / Math.max(sw, sh));
  const c = document.createElement('canvas');
  c.width = Math.round(sw * scale); c.height = Math.round(sh * scale);
  c.getContext('2d').drawImage(source, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', 0.85);
}
function beginEdit(photo) {
  draft = { photo, zoom: 1, panX: 0, panY: 0 };
  $('#previewImg').src = photo;
  $('#zoom').value = 1; updatePreview();
  $('#footDate').textContent = fmtDate(new Date().toISOString());
  $('#footPlace').textContent = $('#place').value.trim() || 'Somewhere';
  stopCamera(); setEditorMode('edit'); perforateAll(editor);
}
function updatePreview() {
  if (!draft) return;
  $('#previewImg').style.transform =
    `translate(${draft.panX * 100}%,${draft.panY * 100}%) scale(${draft.zoom})`;
}
$('#shutter').onclick = () => {
  if (!cam.videoWidth) return;
  beginEdit(toDataURL(cam, cam.videoWidth, cam.videoHeight));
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
$('#zoom').oninput = e => {
  if (!draft) return;
  draft.zoom = parseFloat(e.target.value); clampPan(); updatePreview();
};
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
$('#place').oninput = e => $('#footPlace').textContent = e.target.value.trim() || 'Somewhere';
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
let torchOn = false;
$('#flashBtn').onclick = async () => {
  if (!stream) return;
  torchOn = !torchOn;
  try { await stream.getVideoTracks()[0].applyConstraints({ advanced: [{ torch: torchOn }] }); }
  catch (_) { toast('Flash not available'); }
};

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
    const pts = scallopPoints(W, H, 9, 12, 10);
    const path = () => { ctx.beginPath();
      pts.forEach(([x, y], i) => i ? ctx.lineTo(x, y) : ctx.moveTo(x, y));
      ctx.closePath(); };
    path(); ctx.fillStyle = '#ffffff'; ctx.fill();
    const pad = 64, pw = W - pad * 2, ph = H * 0.84 - pad;
    const img = new Image();
    img.onload = () => {
      ctx.save(); ctx.beginPath(); ctx.rect(pad, pad, pw, ph); ctx.clip();
      const cover = Math.max(pw / img.width, ph / img.height) * st.zoom;
      const dw = img.width * cover, dh = img.height * cover;
      ctx.drawImage(img, pad + (pw - dw) / 2 + st.panX * pw,
                         pad + (ph - dh) / 2 + st.panY * ph, dw, dh);
      ctx.restore();
      ctx.fillStyle = '#3c4149';
      ctx.font = '700 34px Arial, sans-serif'; ctx.textBaseline = 'middle';
      ctx.textAlign = 'left';
      ctx.fillText(st.place.toUpperCase().slice(0, 22), pad, H * 0.84 + 62);
      ctx.textAlign = 'right';
      ctx.fillText(fmtDate(st.date), W - pad, H * 0.84 + 62);
      resolve(c);
    };
    img.onerror = reject; img.src = st.photo;
  });
}
$('#downloadBtn').onclick = async () => {
  if (!current) return;
  const c = await renderStampCanvas(current);
  const a = document.createElement('a');
  a.download = 'stamply-' + current.place.toLowerCase().replace(/[^a-z0-9]+/g, '-') + '.png';
  a.href = c.toDataURL('image/png'); a.click();
  toast('Stamp downloaded');
};
$('#shareBtn').onclick = async () => {
  if (!current) return;
  const c = await renderStampCanvas(current);
  c.toBlob(async blob => {
    const file = new File([blob], 'stamply-stamp.png', { type: 'image/png' });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      try { await navigator.share({ files: [file], title: 'My stamp — ' + current.place }); }
      catch (_) {}
    } else {
      const a = document.createElement('a');
      a.download = 'stamply-stamp.png'; a.href = URL.createObjectURL(blob); a.click();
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
