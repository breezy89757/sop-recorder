// 介面邏輯
import { dbGet, dbSet, dbDel } from './db.js';
import { startRecorder, resizeBlob, applyMarks, drawMarks } from './capture.js';
import { generate } from './sop.js';
import { toHtml, saveToFolder, safeName } from './export.js';
import { checkBase, redact } from './llm.js';

const $ = (id) => document.getElementById(id);
const CFG_KEY = 'sop-recorder-cfg';
const MAX_STEPS = 60;

const emptyDoc = () => ({ title: '', summary: '', steps: [] });
let doc = emptyDoc();
let recorder = null;
let starting = false;
let aiController = null;
let exporting = false;
let pipWindow = null;
const urls = new Map(); // blob → object URL

function el(tag, props = {}, ...children) {
  const e = Object.assign(document.createElement(tag), props); // 內容一律走屬性或文字節點,不解析 HTML
  e.append(...children);
  return e;
}
function say(text, isError = false) {
  const box = $('message');
  box.textContent = redact(text, $('cfgKey').value.trim());
  box.classList.toggle('error', isError);
  box.hidden = !text;
}

/* ---------- 儲存 ---------- */
let saveTimer = null;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(flush, 300);
}
async function flush() {
  clearTimeout(saveTimer);
  saveTimer = null;
  try { await dbSet('current', doc); }
  catch (e) { say('無法儲存到瀏覽器(重新整理會遺失):' + e.message, true); }
}
addEventListener('pagehide', () => { if (saveTimer) flush(); });

/* ---------- 畫面 ---------- */
function updateButtons() {
  const has = doc.steps.length > 0, busy = !!aiController || exporting;
  $('btnStart').disabled = starting || !!recorder || !navigator.mediaDevices?.getDisplayMedia;
  for (const id of ['btnStop', 'btnShot']) $(id).disabled = !recorder;
  $('btnPip').disabled = !recorder || !!pipWindow || !('documentPictureInPicture' in window);
  for (const id of ['cfgAuto', 'cfgSense']) $(id).disabled = starting || !!recorder;
  $('btnAI').disabled = !has || busy || !!recorder;
  $('btnCancel').hidden = !aiController;
  $('btnFolder').disabled = !has || busy || !('showDirectoryPicker' in window);
  $('btnHtml').disabled = !has || busy;
  $('btnClear').disabled = !has || busy || !!recorder;
  // AI 撰寫期間鎖住步驟清單與標題:送出的是啟動時的快照,中途改圖(遮蔽)不會反映到後面的批次,
  // 回填文字時也會覆蓋正在輸入的內容
  const aiBusy = !!aiController;
  $('steps').inert = aiBusy;
  for (const id of ['docTitle', 'docSummary']) $(id).disabled = aiBusy;
  $('count').textContent = has ? `${doc.steps.length} 個步驟` : '';
  $('intro').hidden = has;
  $('doc').hidden = !has;
  $('recStatus').textContent = recorder ? `● 錄製中,共 ${doc.steps.length} 步` : '';
  if (pipWindow) pipWindow.document.getElementById('pipCount').textContent = `● 錄製中,共 ${doc.steps.length} 步`;
}

function urlOf(blob) {
  if (!urls.has(blob)) urls.set(blob, URL.createObjectURL(blob));
  return urls.get(blob);
}
function render() {
  $('docTitle').value = doc.title;
  $('docSummary').value = doc.summary;
  $('steps').replaceChildren(...doc.steps.map(stepNode));
  const live = new Set(doc.steps.map((s) => s.blob));
  for (const [blob, url] of urls) if (!live.has(blob)) { URL.revokeObjectURL(url); urls.delete(blob); }
  updateMoveButtons();
  updateButtons();
}
function updateMoveButtons() {
  const items = [...$('steps').children];
  items.forEach((li, i) => {
    li.querySelector('[data-move="-1"]').disabled = i === 0;
    li.querySelector('[data-move="1"]').disabled = i === items.length - 1;
  });
}
function stepNode(step) {
  const field = (tag, key, label) => {
    const input = el(tag, { value: step[key], placeholder: label, ariaLabel: label });
    if (tag === 'input') input.type = 'text';
    input.oninput = () => { step[key] = input.value; save(); };
    return input;
  };
  const button = (text, onclick, props = {}) => el('button', { textContent: text, onclick, ...props });
  const moveButton = (text, delta) => {
    const b = button(text, () => move(step, delta));
    b.dataset.move = delta;
    return b;
  };
  const img = el('img', { src: urlOf(step.blob), alt: '步驟截圖', title: '點一下標註或遮蔽', onclick: () => openEditor(step) });
  const fields = el('div', { className: 'fields' },
    el('div', { className: 'num' }),
    field('input', 'title', '標題'),
    field('textarea', 'description', '說明'),
    field('input', 'note', '備註(給 AI 參考,不會匯出)'),
    el('div', { className: 'row' },
      button('標註 / 遮蔽', () => openEditor(step)),
      moveButton('上移', -1),
      moveButton('下移', 1),
      button('刪除', () => remove(step), { className: 'danger' })));
  return el('li', { className: 'step' }, img, fields);
}
function move(step, delta) {
  const i = doc.steps.indexOf(step);
  doc.steps.splice(i, 1);
  doc.steps.splice(i + delta, 0, step);
  render(); save();
}
function remove(step) {
  if ((step.title || step.description) && !confirm('這個步驟已有文字,確定刪除?')) return;
  doc.steps.splice(doc.steps.indexOf(step), 1);
  render(); save();
}
$('docTitle').oninput = (e) => { doc.title = e.target.value; save(); };
$('docSummary').oninput = (e) => { doc.summary = e.target.value; save(); };

// 只附加新節點,不重繪整份清單:錄製中使用者可能正在打字
function addStep(blob, note = '') {
  if (doc.steps.length >= MAX_STEPS) { recorder?.stop(); say(`最多 ${MAX_STEPS} 步,請先匯出或刪除部分步驟`, true); return false; }
  const step = { id: crypto.randomUUID(), blob, title: '', description: '', note };
  doc.steps.push(step);
  $('steps').append(stepNode(step));
  updateMoveButtons(); updateButtons(); save();
  return true;
}

/* ---------- 錄製 ---------- */
$('btnStart').onclick = async () => {
  starting = true; updateButtons(); say('');
  let stream;
  try {
    stream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: 10 }, audio: false });
    recorder = await startRecorder(stream, {
      auto: $('cfgAuto').checked,
      threshold: Number($('cfgSense').value),
      onFrame: ({ blob, note }) => { addStep(blob, note); },
      onError: (e) => say('擷取失敗:' + e.message, true),
      onEnd: () => {
        recorder = null; pipWindow?.close();
        updateButtons();
        say(`錄製結束,共 ${doc.steps.length} 步。請檢查截圖,把敏感資訊遮掉。`);
      },
    });
  } catch (e) {
    stream?.getTracks().forEach((t) => t.stop());
    say(e.name === 'NotAllowedError' ? '沒有取得螢幕分享權限(已取消,或被瀏覽器設定擋下)' : '無法開始錄製:' + e.message, true);
  } finally { starting = false; updateButtons(); }
};
$('btnStop').onclick = () => recorder?.stop();
$('btnShot').onclick = () => recorder?.capture();

// 浮動控制窗:操作別的程式時,控制鈕仍在最上層
$('btnPip').onclick = async () => {
  try {
    const win = await documentPictureInPicture.requestWindow({ width: 320, height: 180 });
    if (!recorder) { win.close(); return; }
    pipWindow = win;
    const d = win.document;
    d.head.append(el('link', { rel: 'stylesheet', href: new URL('style.css', location.href).href }));
    d.body.style.cssText = 'display:block;height:auto;padding:10px;overflow:auto';
    const note = el('input', { type: 'text', placeholder: '這一步的備註(可留空)' });
    const shot = () => { recorder?.capture(note.value.trim()); note.value = ''; };
    note.onkeydown = (e) => { if (e.key === 'Enter' && !e.isComposing) shot(); };
    d.body.append(
      el('div', { id: 'pipCount' }),
      note,
      el('div', { className: 'row mt' },
        el('button', { className: 'pri', textContent: '擷取這一步', onclick: shot }),
        el('button', { className: 'danger', textContent: '停止', onclick: () => recorder?.stop() })));
    win.addEventListener('pagehide', () => { pipWindow = null; updateButtons(); });
    updateButtons();
  } catch (e) { say('無法開啟浮動控制窗:' + e.message, true); }
};

/* ---------- 拖放 / 貼上現成截圖 ---------- */
async function importImages(files) {
  const images = [...files].filter((f) => f.type.startsWith('image/')).sort((a, b) => a.name.localeCompare(b.name, 'zh-Hant', { numeric: true }));
  for (const f of images) {
    try { if (!addStep(await resizeBlob(f))) break; }
    catch (e) { say(`無法讀取圖片 ${f.name}:${e.message}`, true); }
  }
}
addEventListener('dragover', (e) => { if (e.dataTransfer.types.includes('Files')) e.preventDefault(); });
addEventListener('drop', (e) => {
  if (!e.dataTransfer.files.length) return;
  e.preventDefault();
  if (!$('editor').open) importImages(e.dataTransfer.files);
});
addEventListener('paste', (e) => {
  if (!e.clipboardData.files.length || $('editor').open) return;
  e.preventDefault();
  importImages(e.clipboardData.files);
});

/* ---------- 標註 / 遮蔽 ---------- */
let editing = null; // { step, image, marks, drag }
const canvas = $('editorCanvas');
function paint() {
  if (!editing) return;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(editing.image, 0, 0);
  drawMarks(ctx, editing.drag ? [...editing.marks, editing.drag.mark] : editing.marks);
}
async function openEditor(step) {
  if ($('editor').open || aiController) return;
  try {
    const image = await createImageBitmap(step.blob);
    canvas.width = image.width; canvas.height = image.height;
    editing = { step, image, marks: [], drag: null };
    paint();
    $('editor').showModal();
  } catch (e) { say('無法開啟圖片:' + e.message, true); }
}
function point(e) {
  const r = canvas.getBoundingClientRect();
  const clamp = (v, max) => Math.min(max, Math.max(0, v));
  return { x: clamp((e.clientX - r.left) * canvas.width / r.width, canvas.width), y: clamp((e.clientY - r.top) * canvas.height / r.height, canvas.height) };
}
canvas.onpointerdown = (e) => {
  if (!editing || e.button !== 0) return;
  canvas.setPointerCapture(e.pointerId);
  const from = point(e);
  const type = document.querySelector('input[name=tool]:checked').value;
  editing.drag = { from, mark: { type, x: from.x, y: from.y, w: 0, h: 0 } };
};
canvas.onpointermove = (e) => {
  if (!editing?.drag) return;
  const { from, mark } = editing.drag, to = point(e);
  Object.assign(mark, { x: Math.min(from.x, to.x), y: Math.min(from.y, to.y), w: Math.abs(to.x - from.x), h: Math.abs(to.y - from.y) });
  paint();
};
canvas.onpointerup = () => {
  if (!editing?.drag) return;
  const { mark } = editing.drag;
  editing.drag = null;
  if (mark.w > 3 && mark.h > 3) editing.marks.push(mark);
  paint();
};
canvas.onpointercancel = () => { if (editing) { editing.drag = null; paint(); } };
$('btnUndo').onclick = () => { editing?.marks.pop(); paint(); };
$('btnCloseEditor').onclick = () => $('editor').close();
$('editor').addEventListener('close', () => { editing?.image.close(); editing = null; });
$('btnApply').onclick = async () => {
  if (!editing) return;
  const { step, marks } = editing;
  try {
    if (marks.length) { step.blob = await applyMarks(step.blob, marks); render(); await flush(); }
  } catch (e) { say('套用失敗,圖片沒有變更:' + e.message, true); }
  $('editor').close();
};

/* ---------- AI 撰寫 ---------- */
const CFG_FIELDS = { base: 'cfgBase', model: 'cfgModel', key: 'cfgKey', timeout: 'cfgTimeout', api: 'cfgApi', sense: 'cfgSense' };
function loadCfg() {
  try {
    const c = JSON.parse(localStorage.getItem(CFG_KEY) || '{}');
    for (const [k, id] of Object.entries(CFG_FIELDS)) if (c[k]) $(id).value = c[k];
    if (c.auto === false) $('cfgAuto').checked = false;
  } catch (e) { /* localStorage 不可用 */ }
}
function saveCfg() {
  try {
    const c = Object.fromEntries(Object.entries(CFG_FIELDS).map(([k, id]) => [k, $(id).value.trim()]));
    c.auto = $('cfgAuto').checked;
    localStorage.setItem(CFG_KEY, JSON.stringify(c));
  } catch (e) { /* 忽略 */ }
}
[...Object.values(CFG_FIELDS), 'cfgAuto'].forEach((id) => $(id).addEventListener('change', saveCfg));

$('btnAI').onclick = async () => {
  const seconds = Math.min(600, Math.max(5, Number($('cfgTimeout').value) || 180));
  const cfg = { base: $('cfgBase').value.trim(), model: $('cfgModel').value.trim(), key: $('cfgKey').value.trim(), api: $('cfgApi').value, timeoutMs: seconds * 1000 };
  let dest;
  try {
    if (!cfg.base || !cfg.model || !cfg.key) throw new Error('請先在左側填 Base URL / Model / API Key');
    dest = new URL(checkBase(cfg.base)).origin; // 含 https:// 或 http://,讓使用者看得到是否加密
  } catch (e) { $('cfgBox').open = true; say(e.message, true); return; }
  const hasText = doc.steps.some((s) => s.title || s.description);
  if (!confirm(`將把 ${doc.steps.length} 張截圖和備註送到 ${dest}。\n敏感資訊都遮好了嗎?${hasText ? '\n\n已填的步驟標題與說明會被覆蓋。' : ''}`)) return;
  saveCfg();
  aiController = new AbortController();
  const { signal } = aiController;
  const target = doc;
  updateButtons();
  try {
    await generate(cfg, doc.steps.map(({ id, blob, note }) => ({ id, blob, note })), {
      signal,
      onProgress: (done, total) => say(`AI 撰寫中…(${done}/${total})`),
      onBatch: (result) => {
        target.title ||= result.title;
        target.summary ||= result.summary;
        for (const r of result.steps) {
          const step = target.steps.find((s) => s.id === r.id);
          if (step) Object.assign(step, { title: r.title, description: r.description });
        }
        render(); save();
      },
    });
    say('初稿完成。模型可能看錯畫面,請逐步核對。');
  } catch (e) {
    say(signal.aborted ? '已取消' : 'AI 撰寫失敗:' + e.message, !signal.aborted);
  } finally { aiController = null; updateButtons(); }
};
$('btnCancel').onclick = () => aiController?.abort(new DOMException('使用者取消', 'AbortError'));

/* ---------- 匯出 ---------- */
async function exportWith(action) {
  exporting = true; updateButtons();
  try { say(await action({ ...doc, steps: doc.steps.map((s) => ({ ...s })) })); }
  catch (e) { say(e.name === 'AbortError' ? '' : '匯出失敗:' + e.message, true); }
  finally { exporting = false; updateButtons(); }
}
$('btnFolder').onclick = () => exportWith(async (snapshot) => {
  const parent = await showDirectoryPicker({ mode: 'readwrite' });
  const name = await saveToFolder(parent, snapshot);
  return `已存到 ${parent.name}/${name}/(sop.md、sop.html、images/)`;
});
$('btnHtml').onclick = () => exportWith(async (snapshot) => {
  const a = el('a', { download: `${safeName(snapshot.title)}.html` });
  a.href = URL.createObjectURL(new Blob([await toHtml(snapshot)], { type: 'text/html' }));
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  return '已下載 ' + a.download;
});
$('btnClear').onclick = async () => {
  if (!confirm('清空目前這份 SOP(含所有截圖)?這個動作無法復原。')) return;
  clearTimeout(saveTimer); saveTimer = null;
  doc = emptyDoc();
  render(); say('');
  try { await dbDel('current'); } catch (e) { say('清除失敗:' + e.message, true); }
};

/* ---------- 啟動 ---------- */
(async function init() {
  loadCfg();
  try {
    const saved = await dbGet('current');
    if (saved?.steps) doc = saved;
  } catch (e) { say('無法讀取上次的內容:' + e.message, true); }
  render();
  if (!navigator.mediaDevices?.getDisplayMedia) say('此瀏覽器不支援螢幕擷取,仍可拖放或貼上截圖。', true);
  navigator.serviceWorker?.register('sw.js').catch((e) => say('Service Worker 註冊失敗:' + e.message, true));
})();
