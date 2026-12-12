// Embedded assets are available in both ts-node and Docker builds.
export const invoiceStatusHtml = String.raw`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Invoice status</title><style>:root{font-family:system-ui,sans-serif;color:#172c37;background:#f3f6f7;font-size:14px}*{box-sizing:border-box}body{margin:0}header{background:#173c42;color:white;padding:22px 30px}h1{margin:0 0 6px;font-size:25px}p{line-height:1.5}header p{margin:0;color:#cce0df}main{padding:24px;max-width:1700px;margin:auto}.toolbar{display:flex;gap:12px;align-items:end;margin-bottom:16px}label{display:block;font-weight:600;font-size:13px}select,button{font:inherit;border:1px solid #b4c4c9;border-radius:5px;padding:9px;background:white;color:inherit}select{width:100%;margin-top:5px}button{cursor:pointer;font-weight:600;white-space:nowrap}button:disabled{opacity:.5;cursor:default}.toolbar label{flex:1}.layout{display:grid;grid-template-columns:minmax(300px,1fr) minmax(420px,1fr);gap:20px}.panel{background:white;border:1px solid #d7e0e4;border-radius:10px;padding:20px;min-width:0}.source{position:sticky;top:16px;align-self:start}.source img{width:100%;margin-top:12px}h2{font-size:18px;margin:0 0 14px}h3{font-size:15px;margin:22px 0 10px}.muted{color:#526772;font-size:13px}.status{background:#e7f1ef;padding:12px;border-radius:5px;margin-bottom:16px}.issue{padding:12px;background:#fff2e7;border-left:3px solid #c17b26;margin:8px 0;overflow-wrap:anywhere}.issue p{margin:5px 0}table{border-collapse:collapse;width:100%;font-size:12px}th,td{text-align:left;padding:5px;border-bottom:1px solid #e1e7ea}.scroll{overflow:auto}dt{font-weight:600}dd{margin:4px 0 12px;overflow-wrap:anywhere}#message{padding:12px 0;white-space:pre-wrap}#message.error{color:#a72f22}a{color:#176c61}.empty{padding:40px;text-align:center}[hidden]{display:none!important}@media(max-width:900px){.layout{grid-template-columns:1fr}.source{position:static}main{padding:14px}}
</style><script src="/review/app.js" defer></script></head><body>
<header><h1>Invoice status</h1><p>Valid invoices register automatically. Check registration status and any problems here.</p></header>
<main><div class="toolbar"><label for="invoice">Invoice<select id="invoice"><option value="">Loading invoices…</option></select></label><button id="reload">Refresh status</button></div>
<div id="message" role="status" aria-live="polite"></div><div id="empty" class="panel empty" hidden>No invoices yet.</div>
<div id="workspace" class="layout" hidden>
<section class="panel source"><h2>Source document</h2><p id="filename"></p><a id="sourceLink" target="_blank" rel="noopener">Open original document</a><div id="preview"></div></section>
<section class="panel"><h2>Registration status</h2><div id="status" class="status" role="status"></div><p id="accounting"></p><div id="duplicate" class="issue" hidden></div><h3>Registration problems</h3><div id="issues"></div><h3>Invoice details</h3><dl id="fields"></dl><h3>Line items</h3><div class="scroll"><table><thead><tr><th>Description</th><th>Quantity</th><th>Unit</th><th>Unit price</th><th>Amount</th><th>Tax %</th></tr></thead><tbody id="lines"></tbody></table></div></section>
</div></main></body></html>`;
export const invoiceStatusScript = String.raw`'use strict';
const $ = id => document.getElementById(id);
const statusLabels = {RECEIVED:'Processing',FAILED:'Could not register invoice',NEEDS_REVIEW:'Not registered — problems found',READY_TO_REGISTER:'Preparing automatic registration',DUPLICATE:'Duplicate invoice',REGISTERING:'Registration in progress',REGISTERED:'Registered',RECONCILIATION_REQUIRED:'Registration outcome uncertain'};
function statusLabel(status) { return statusLabels[status] || 'Check invoice status'; }
let current = null, busy = false, selection = 0, previewVersion = 0;
let pdfPreviewTask = null;
async function renderSource(url, ticket) {
  if (pdfPreviewTask) { void pdfPreviewTask.destroy().catch(() => {}); pdfPreviewTask = null; }
  const response = await fetch(url);
  if (previewVersion !== ticket) { await response.body?.cancel(); return; }
  if (!response.ok) throw new Error('Source unavailable or changed.');
  const type = response.headers.get('content-type') || '';
  await response.body?.cancel();
  if (previewVersion !== ticket) return;
  if (type.startsWith('image/')) {
    const image = document.createElement('img'); image.src = url; image.alt = 'Original invoice';
    $('preview').replaceChildren(image); return;
  }
  if (!type.startsWith('application/pdf')) throw new Error('This source type cannot be previewed. Open the original document.');
  const pdfjs = await import('/review/pdf/pdf.mjs');
  if (previewVersion !== ticket) return;
  pdfjs.GlobalWorkerOptions.workerSrc = '/review/pdf/pdf.worker.mjs';
  const task = pdfjs.getDocument({ url, cMapUrl: '/review/pdf/cmaps/', cMapPacked: true,
    standardFontDataUrl: '/review/pdf/standard_fonts/', disableFontFace: true,
    useSystemFonts: false, isEvalSupported: false, useWasm: false });
  pdfPreviewTask = task;
  const pdf = await task.promise;
  if (previewVersion !== ticket) return;
  if (pdf.numPages > 40) throw new Error('This PDF exceeds the 40-page preview limit. Open the original document to inspect every page.');
  $('preview').replaceChildren();
  for (let number = 1; number <= pdf.numPages; number++) {
    if (previewVersion !== ticket) return;
    const page = await pdf.getPage(number);
    try {
      const base = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: Math.min(2, 1600 / base.width, 2200 / base.height) });
      const canvas = document.createElement('canvas');
      canvas.width = Math.ceil(viewport.width); canvas.height = Math.ceil(viewport.height);
      canvas.style.width = '100%'; canvas.style.height = 'auto';
      canvas.setAttribute('aria-label', 'Original invoice, page ' + number + ' of ' + pdf.numPages);
      const label = document.createElement('p'); label.className = 'muted';
      label.textContent = 'Page ' + number + ' of ' + pdf.numPages;
      await page.render({ canvas, viewport }).promise;
      if (previewVersion !== ticket) return;
      $('preview').append(label, canvas);
    } finally { page.cleanup(); }
  }
}
function message(text, error = false) { $('message').textContent = text; $('message').className = error ? 'error' : ''; }
async function api(path) {
  const response = await fetch('/review/api/invoices' + path, {});
  if (!response.ok) throw new Error('Unable to load invoice status. Refresh and try again.');
  return response.json();
}
function controls() { $('invoice').disabled = busy; $('reload').disabled = busy; }
async function renderDuplicate(row) {
  const box = $('duplicate');
  box.replaceChildren(); box.hidden = row.status !== 'DUPLICATE';
  if (box.hidden) return;
  if (!row.duplicateOf) {
    const number = row.registration?.payload?.invoice_number || row.draft?.invoiceNumber;
    const supplier = row.draft?.supplierName;
    box.textContent = 'An invoice' + (number ? ' numbered ' + number : '') + (supplier ? ' from ' + supplier : '') + ' already exists in accounting. No linked invoice is available in this status list.';
    return;
  }
  box.textContent = 'Finding the matching invoice…';
  try {
    const original = await api('/' + encodeURIComponent(row.duplicateOf));
    if (current !== row) return;
    const description = document.createElement('p');
    description.textContent = 'Duplicate of ' + original.originalFilename + (original.draft?.invoiceNumber ? ' — invoice ' + original.draft.invoiceNumber : '') + (original.draft?.supplierName ? ' from ' + original.draft.supplierName : '') + '.';
    const open = document.createElement('button'); open.type = 'button'; open.textContent = 'View matching invoice';
    open.addEventListener('click', () => {
      if (busy) return;
      if (![...$('invoice').options].some(option => option.value === original.id)) {
        const option = document.createElement('option'); option.value = original.id;
        option.textContent = original.originalFilename + ' · ' + statusLabel(original.status); $('invoice').append(option);
      }
      $('invoice').value = original.id; void load(original.id);
    });
    box.replaceChildren(description, open);
  } catch {
    if (current === row) box.textContent = 'This invoice matches an earlier invoice, but its details could not be loaded. Refresh and try again.';
  }
}
function render(row) {
  current = row;
  $('workspace').hidden = false; $('empty').hidden = true;
  $('filename').textContent = row.originalFilename;
  $('status').textContent = statusLabel(row.status);
  $('accounting').textContent = row.registration?.confirmed?.accounting_id ? 'Accounting ID: ' + row.registration.confirmed.accounting_id : '';
  void renderDuplicate(row);
  const url = '/review/api/invoices/' + encodeURIComponent(row.id) + '/document';
  $('sourceLink').href = url;
  const ticket = ++previewVersion;
  $('preview').textContent = 'Loading source document…';
  void renderSource(url, ticket).catch(error => { if (previewVersion === ticket) $('preview').textContent = error.message; });
  $('issues').replaceChildren();
  const issues = (row.validationIssues || []).filter(issue => issue.blocksRegistration);
  for (const issue of issues) {
    const box = document.createElement('div'); box.className = 'issue';
    const title = document.createElement('strong'); title.textContent = issue.code;
    const detail = document.createElement('p'); detail.textContent = issue.message;
    box.append(title, detail); $('issues').append(box);
  }
  if (row.failureCode && !issues.some(issue => issue.code === row.failureCode)) {
    const detail = document.createElement('p'); detail.textContent = row.failureCode; $('issues').append(detail);
  }
  if (row.registration?.reconciliation) {
    const detail = document.createElement('p'); detail.textContent = 'Registration check: ' + row.registration.reconciliation.reason; $('issues').append(detail);
  }
  if (!issues.length && !row.failureCode && !row.registration?.reconciliation) $('issues').textContent = 'No registration problems reported.';
  const draft = row.draft || {};
  $('fields').replaceChildren();
  for (const [key, label] of [['supplierName','Supplier'],['invoiceNumber','Invoice number'],['issueDate','Issue date'],['dueDate','Due date'],['currency','Source currency'],['printedSubtotal','Subtotal'],['printedTaxAmount','Tax'],['printedTotalAmount','Total']]) {
    const term = document.createElement('dt'), value = document.createElement('dd');
    term.textContent = label; value.textContent = draft[key] ?? 'Not available'; $('fields').append(term, value);
  }
  $('lines').replaceChildren();
  for (const line of draft.lines || []) {
    const tr = document.createElement('tr');
    for (const key of ['description','quantity','unit','unitPrice','amount','taxRate']) {
      const td = document.createElement('td'); td.textContent = line[key] ?? 'Not available'; tr.append(td);
    }
    $('lines').append(tr);
  }
}
async function load(id) {
  const ticket = ++selection; busy = true; controls(); message('Loading invoice…');
  try { const row = await api('/' + encodeURIComponent(id)); if (ticket === selection) { render(row); message(''); } }
  catch (error) { message(error.message, true); }
  finally { if (ticket === selection) { busy = false; controls(); } }
}
async function list(preferred) {
  busy = true; controls();
  try {
    const rows = await api(''); $('invoice').replaceChildren();
    for (const row of rows) {
      const option = document.createElement('option'); option.value = row.id;
      option.textContent = row.originalFilename + ' · ' + statusLabel(row.status); $('invoice').append(option);
    }
    if (!rows.length) { current = null; $('workspace').hidden = true; $('empty').hidden = false; message(''); return; }
    $('invoice').value = rows.some(row => row.id === preferred) ? preferred : rows[0].id;
    await load($('invoice').value);
  } catch (error) { message(error.message, true); }
  finally { busy = false; controls(); }
}
$('reload').addEventListener('click', () => void list(current?.id));
$('invoice').addEventListener('change', () => void load($('invoice').value));
void list();
`;
