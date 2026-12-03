// Paper menu upload (admin site only): a PDF and/or photos of the printed menu become one JPEG per
// page, uploaded to /api/admin/paper-menu and shown to customers at /menu/ (worker/routes/paperMenu.js).
// PDF pages are drawn in this browser with pdf.js (/staff-app/vendor/pdfjs, Apache-2.0).
'use strict';

const PM_WIDTH = 2000; // page image width in pixels: sharp when customers zoom in, still small to load
const PM_QUALITY = 0.85;

async function loadPaperMenu() {
  if (ROLE !== 'admin') return;
  try { S.pm = await fetch('/api/paper-menu', { cache: 'no-cache' }).then((r) => r.json()); } catch { S.pm = null; }
}

function paperMenuCard() {
  if (ROLE !== 'admin') return '';
  const pm = S.pm, busy = U.pmBusy;
  const when = pm?.updated_at ? new Date(pm.updated_at).toLocaleString('en-CA', { dateStyle: 'medium', timeStyle: 'short' }) : '';
  const thumbs = pm?.count ? `<div class="pm-thumbs">${pm.pages.map((p, i) => `<a href="/menu/#page-${i + 1}" target="_blank" rel="noopener"><img src="/api/paper-menu/${esc(pm.set)}/${i}.jpg" alt="Page ${i + 1}" loading="lazy"><span>${i + 1}</span></a>`).join('')}</div>` : '';
  return `<div class="sechead"><div><h2>Paper menu</h2><div class="muted">${busy ? esc(busy)
      : pm?.count ? `${pm.count} page${pm.count > 1 ? 's' : ''} on the website at <a href="/menu/" target="_blank" rel="noopener">/menu/</a>. Updated ${esc(when)}.`
      : 'Upload the printed menu (PDF or photos). Customers can flip through it and zoom in at /menu/.'}</div></div>
      <div class="row">${pm?.count && !busy ? '<button class="btn danger sm" data-act="pmRemove">Remove</button>' : ''}
      <label class="btn sm primary ${busy ? 'disabled' : ''}">${pm?.count ? 'Upload new menu' : 'Upload menu'}<input id="pmFile" type="file" accept="application/pdf,image/jpeg,image/png,image/webp" multiple hidden ${busy ? 'disabled' : ''}></label></div></div>
    ${thumbs}`;
}

function pmStatus(text) { U.pmBusy = text; render(); }

// Draws a source (image or pdf.js page) onto a canvas PM_WIDTH wide and returns {blob, w, h}.
function canvasJpeg(canvas) {
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve({ blob: b, w: canvas.width, h: canvas.height }) : reject(new Error('Could not make the page image'))), 'image/jpeg', PM_QUALITY));
}

async function pdfPages(file) {
  const pdfjs = await import('/staff-app/vendor/pdfjs/pdf.min.mjs');
  pdfjs.GlobalWorkerOptions.workerSrc = '/staff-app/vendor/pdfjs/pdf.worker.min.mjs';
  const doc = await pdfjs.getDocument({ data: await file.arrayBuffer() }).promise;
  const out = [];
  for (let n = 1; n <= doc.numPages; n++) {
    pmStatus(`Reading ${file.name}: page ${n} of ${doc.numPages}…`);
    const page = await doc.getPage(n);
    const base = page.getViewport({ scale: 1 });
    const viewport = page.getViewport({ scale: PM_WIDTH / base.width });
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(viewport.width);
    canvas.height = Math.round(viewport.height);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: ctx, viewport }).promise;
    out.push(await canvasJpeg(canvas));
  }
  return out;
}

async function imagePage(file) {
  const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
  const scale = Math.min(1, PM_WIDTH / bmp.width);
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bmp.width * scale);
  canvas.height = Math.round(bmp.height * scale);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
  return canvasJpeg(canvas);
}

async function uploadPaperMenu(fileList) {
  // Photos go in file-name order (page1.jpg, page2.jpg…); a PDF keeps its own page order.
  const files = [...fileList].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  if (!files.length) return;
  try {
    const pages = [];
    for (const f of files) {
      if (f.type === 'application/pdf' || /\.pdf$/i.test(f.name)) pages.push(...(await pdfPages(f)));
      else if (/^image\//.test(f.type)) { pmStatus(`Reading ${f.name}…`); pages.push(await imagePage(f)); }
      else throw new Error(`${f.name} is not a PDF or a photo`);
    }
    if (pages.length > 40) throw new Error('The menu can have at most 40 pages');
    const set = Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
    for (let i = 0; i < pages.length; i++) {
      pmStatus(`Uploading page ${i + 1} of ${pages.length}…`);
      const res = await fetch(`/api/admin/paper-menu/${set}/${i}`, { method: 'PUT', headers: { 'Content-Type': 'image/jpeg' }, body: pages[i].blob, credentials: 'same-origin' });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || `Upload failed (${res.status})`);
    }
    pmStatus('Publishing…');
    S.pm = await api('POST', '/api/admin/paper-menu/publish', { set, pages: pages.map((p) => ({ w: p.w, h: p.h })) });
    toast(`Paper menu updated (${pages.length} page${pages.length > 1 ? 's' : ''})`);
  } catch (e) {
    toast(e.message);
  }
  U.pmBusy = '';
  render();
}

async function removePaperMenu() {
  if (!confirm('Take the paper menu off the website?')) return;
  try { S.pm = await api('DELETE', '/api/admin/paper-menu'); toast('Paper menu removed'); } catch (e) { toast(e.message); }
  render();
}

document.addEventListener('change', (e) => {
  if (e.target.id === 'pmFile' && e.target.files?.length) uploadPaperMenu(e.target.files);
});
