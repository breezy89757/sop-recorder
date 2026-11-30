import { diffRatio, createDetector, signature, scaledJpeg, applyMarks, startRecorder } from '../capture.js';
import { chat, redact, checkBase } from '../llm.js';
import { generate, parseDraft, BATCH } from '../sop.js';
import { toMarkdown, toHtml, safeName, saveToFolder, escapeMd } from '../export.js';
import { dbGet, dbSet, dbDel } from '../db.js';

const BASE = 'http://localhost:4000/v1';
const KEY = 'sk-test-0123456789abcdef';
const results = [];
const out = document.getElementById('out');

function assert(cond, msg) { if (!cond) throw new Error(msg || '斷言失敗'); }
async function rejects(promise, pattern) {
  try { await promise; } catch (e) { assert(pattern.test(e.message), `錯誤訊息不符:${e.message}`); return e; }
  throw new Error('應該失敗');
}
async function test(name, fn) {
  const line = document.createElement('div');
  try { await fn(); results.push({ name, ok: true }); line.className = 'ok'; line.textContent = '✓ ' + name; }
  catch (e) { results.push({ name, ok: false, error: e.message }); line.className = 'ng'; line.textContent = `✗ ${name}:${e.message}`; }
  out.append(line);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(cond, ms = 4000) {
  const end = Date.now() + ms;
  while (!cond()) { assert(Date.now() < end, '等待逾時'); await sleep(30); }
}
function screen(color, w = 640, h = 360) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d');
  ctx.fillStyle = color; ctx.fillRect(0, 0, w, h);
  return c;
}
const jpeg = (color) => { const c = screen(color); return scaledJpeg(c, c.width, c.height); };
async function pixel(blob, x, y) {
  const img = await createImageBitmap(blob);
  const c = screen('#000', img.width, img.height);
  const ctx = c.getContext('2d');
  ctx.drawImage(img, 0, 0);
  return [...ctx.getImageData(x, y, 1, 1).data];
}

await test('diffRatio 與 signature', () => {
  const a = signature(screen('#fff')), b = signature(screen('#000'));
  assert(diffRatio(a, a) === 0 && diffRatio(a, b) === 1);
});
await test('偵測器:靜止後才擷取,小變化忽略', () => {
  const d = createDetector(0.04);
  const base = new Uint8Array(1000), small = base.slice(), big = base.slice();
  small.fill(255, 0, 10); big.fill(255, 0, 500);
  const got = [base, base, base, small, small, big, big, big].map((s) => d.push(s));
  assert(got.join() === [false, true, false, false, false, false, true, false].join(), got.join());
});
await test('偵測器:手動擷取後不重複抓同一畫面', () => {
  const d = createDetector(0.04), s = new Uint8Array(100);
  d.push(s); d.mark(s);
  assert(!d.push(s));
});
await test('scaledJpeg 縮到最大寬度', async () => {
  const c = screen('#08f', 3200, 1800);
  const img = await createImageBitmap(await scaledJpeg(c, c.width, c.height));
  assert(img.width === 1600 && img.height === 900);
});
await test('遮蔽範圍完全塗黑,外部不變', async () => {
  const done = await applyMarks(await jpeg('#fff'), [{ type: 'hide', x: 100.6, y: 100.4, w: 80.2, h: 40.7 }]);
  const inside = await pixel(done, 140, 120), outside = await pixel(done, 400, 300);
  assert(inside[0] < 8 && inside[1] < 8 && inside[2] < 8, inside.join());
  assert(outside[0] > 245, outside.join());
});
await test('紅框標示', async () => {
  const done = await applyMarks(await jpeg('#fff'), [{ type: 'box', x: 100, y: 100, w: 200, h: 100 }]);
  const edge = await pixel(done, 200, 100), center = await pixel(done, 200, 150);
  assert(edge[0] > 180 && edge[1] < 90, edge.join());
  assert(center[1] > 245, center.join());
});

await test('錄製:自動擷取、手動擷取附備註、停止後結束串流', async () => {
  const c = screen('#fff');
  const ctx = c.getContext('2d');
  let color = '#fff';
  const painter = setInterval(() => { ctx.fillStyle = color; ctx.fillRect(0, 0, c.width, c.height); }, 40);
  const stream = c.captureStream(25);
  const frames = [];
  let ended = 0;
  const rec = await startRecorder(stream, { intervalMs: 120, onFrame: (f) => frames.push(f), onEnd: () => ended++ });
  try {
    await until(() => frames.length === 1);
    await sleep(500);
    assert(frames.length === 1, `靜止畫面重複擷取:${frames.length}`);
    color = '#000';
    await until(() => frames.length === 2);
    await rec.capture('按下送出');
    assert(frames.length === 3 && frames[2].note === '按下送出');
    rec.stop(); rec.stop();
    await rec.capture();
    assert(ended === 1 && frames.length === 3);
    assert(stream.getTracks().every((t) => t.readyState === 'ended'));
  } finally { clearInterval(painter); rec.stop(); }
});

await test('parseDraft 解析與錯誤', () => {
  const d = parseDraft('好的\n```json\n{"title":"T","steps":[{"n":2,"title":"b"},{"n":"x"}]}\n```');
  assert(d.title === 'T' && d.steps.size === 1 && d.steps.get(2).description === '');
  for (const bad of ['沒有 JSON', '{"title":1}', null]) {
    let threw = false;
    try { parseDraft(bad); } catch (e) { threw = true; }
    assert(threw, String(bad));
  }
});

const cfg = (model, extra = {}) => ({ base: BASE, model, key: KEY, timeoutMs: 8000, ...extra });
const items = async (n) => { const blob = await jpeg('#888'); return Array.from({ length: n }, (_, i) => ({ id: `s${i + 1}`, blob, note: i === 0 ? '第一步備註' : '' })); };
async function collect(model, n, extra) {
  const batches = [];
  await generate(cfg(model, extra), await items(n), { onBatch: (b) => batches.push(b) });
  return batches;
}
for (const api of ['chat', 'responses']) {
  await test(`AI(${api}):分批送圖,步驟對得上`, async () => {
    const batches = await collect('mock', BATCH + 3, { api });
    const steps = batches.flatMap((b) => b.steps);
    assert(batches.length === 2 && steps.length === BATCH + 3);
    assert(batches[0].title && !batches[1].title);
    assert(steps[0].description === '第一步備註' && steps.at(-1).id === `s${BATCH + 3}` && steps.at(-1).title === `步驟標題 ${BATCH + 3}`);
  });
}
await test('AI:接受 code fence', async () => assert((await collect('mock-fenced', 2))[0].steps.length === 2));
await test('AI:少回步驟要報錯', () => rejects(collect('mock-partial', 3), /只回傳了/));
await test('AI:非 JSON 要報錯', () => rejects(collect('mock-bad', 1), /JSON/));
const hi = [{ role: 'user', content: 'hi' }];
await test('redact 遮蔽 API key', () => assert(!redact('err sk-abcdefgh12345', '').includes('abcdefgh')));
await test('LLM 401:訊息明確且不含 key', async () => {
  const e = await rejects(chat(cfg('mock-401'), hi), /401/);
  assert(!e.message.includes(KEY));
});
await test('LLM 逾時', () => rejects(chat(cfg('mock-slow', { timeoutMs: 800 }), hi), /逾時/));
await test('LLM 取消', async () => {
  const c = new AbortController(); setTimeout(() => c.abort(new DOMException('stop', 'AbortError')), 200);
  await rejects(chat(cfg('mock-slow'), hi, c.signal), /stop/);
});
await test('LLM CORS 被擋', () => rejects(chat(cfg('mock-nocors'), hi), /無法連線/));
await test('LLM 非 JSON 回應', () => rejects(chat(cfg('mock-html'), hi), /不是 JSON/));
await test('LLM 缺設定與錯誤網址', async () => {
  await rejects(chat(cfg(''), hi), /請先填/);
  await rejects(chat(cfg('mock', { base: `${BASE}?key=1` }), hi), /不可包含/);
});

await test('Base URL:非本機的 http 要拒絕,本機與 https 放行', () => {
  for (const ok of ['http://localhost:4000/v1', 'http://127.0.0.1:4000/v1', 'http://[::1]:4000/v1', 'https://api.example.com/v1/'])
    assert(checkBase(ok) === ok.replace(/\/+$/, ''), ok);
  for (const bad of ['http://api.example.com/v1', 'http://192.168.1.10/v1', 'http://localhost.evil.com/v1', 'ftp://x/v1']) {
    let threw = false;
    try { checkBase(bad); } catch (e) { threw = true; }
    assert(threw, bad);
  }
});

const evil = '<img src=x onerror=alert(1)> ![t](https://example.com/p.png) www.example.com';
const sample = async () => ({ title: '請假 / 流程', summary: evil, steps: [{ id: '1', blob: await jpeg('#fff'), title: evil, description: evil, note: '不匯出的備註' }] });
await test('匯出 Markdown:跳脫且不含備註', async () => {
  const md = toMarkdown(await sample());
  assert(!md.includes('<img') || md.includes('\\<img'));
  assert(!/(^|[^\\])!\[t\]/.test(md) && !md.includes('https://example.com') && !md.includes('www.example'));
  assert(md.includes('](images/step-01.jpg)') && !md.includes('不匯出的備註'));
  assert(escapeMd('- a') === '\\- a');
});
await test('匯出 HTML:跳脫、單檔含圖', async () => {
  const html = await toHtml(await sample());
  const dom = new DOMParser().parseFromString(html, 'text/html');
  assert(dom.images.length === 1 && dom.images[0].src.startsWith('data:image/jpeg'));
  assert(!dom.querySelector('[onerror]') && !html.includes('不匯出的備註'));
});
await test('safeName 處理不合法檔名', () => {
  assert(safeName('請假 / 流程?') === '請假 流程' || safeName('請假 / 流程?') === '請假  流程');
  for (const bad of ['', '..', 'CON', '///']) assert(safeName(bad) === 'SOP', bad);
});
await test('存到資料夾:不覆蓋既有資料夾', async () => {
  const opfs = await navigator.storage.getDirectory();
  await opfs.removeEntry('sop-test', { recursive: true }).catch(() => {});
  const root = await opfs.getDirectoryHandle('sop-test', { create: true });
  const doc = await sample();
  const first = await saveToFolder(root, doc), second = await saveToFolder(root, doc);
  assert(first !== second && second === `${first}-2`, `${first} ${second}`);
  const dir = await root.getDirectoryHandle(first);
  for (const name of ['sop.md', 'sop.html']) assert((await (await dir.getFileHandle(name)).getFile()).size > 0);
  await (await dir.getDirectoryHandle('images')).getFileHandle('step-01.jpg');
  await opfs.removeEntry('sop-test', { recursive: true });
});
await test('IndexedDB 保存含圖片的內容', async () => {
  await dbSet('test', await sample());
  const back = await dbGet('test');
  assert(back.steps[0].blob instanceof Blob && back.steps[0].blob.size > 0);
  await dbDel('test');
  assert(await dbGet('test') === undefined);
});

const failed = results.filter((r) => !r.ok).length;
document.getElementById('summary').textContent = `完成:${results.length - failed} 通過,${failed} 失敗`;
window.testResults = results;
// 給自動化(headless 瀏覽器)讀取結果用
document.title = `RESULT ${results.length - failed} 通過 ${failed} 失敗`;
