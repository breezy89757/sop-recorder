// 匯出成 Markdown(含圖片資料夾)或單一 HTML
import { toDataUrl } from './sop.js';

export const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
// 內容可能來自模型:跳脫後不會變成連結、遠端圖片或 HTML
export const escapeMd = (s) => String(s)
  .replace(/[\\`*_[\]<>#|~!&]/g, '\\$&')
  .replace(/^(\s*)([-+=])/gm, '$1\\$2')
  .replace(/:\/\//g, '\\://')
  .replace(/www\./gi, (m) => m.slice(0, 3) + '\\.');
const oneLine = (s) => String(s).replace(/\s+/g, ' ').trim();
const imageName = (i) => `step-${String(i + 1).padStart(2, '0')}.jpg`;

export function toMarkdown(doc) {
  const out = [`# ${escapeMd(oneLine(doc.title) || '未命名 SOP')}`, ''];
  if (doc.summary) out.push(escapeMd(doc.summary), '');
  doc.steps.forEach((s, i) => {
    out.push(`## ${i + 1}. ${escapeMd(oneLine(s.title) || '(未填標題)')}`, '');
    if (s.description) out.push(escapeMd(s.description), '');
    out.push(`![步驟 ${i + 1}](images/${imageName(i)})`, '');
  });
  return out.join('\n');
}

export async function toHtml(doc) {
  const title = escapeHtml(oneLine(doc.title) || '未命名 SOP');
  const steps = [];
  for (const [i, s] of doc.steps.entries()) {
    steps.push(`<section><h2>${i + 1}. ${escapeHtml(oneLine(s.title) || '(未填標題)')}</h2>
<p>${escapeHtml(s.description || '')}</p>
<img src="${await toDataUrl(s.blob)}" alt="步驟 ${i + 1}"></section>`);
  }
  return `<!DOCTYPE html>
<html lang="zh-Hant">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">
<title>${title}</title>
<style>body{font:15px/1.7 "Noto Sans TC","Microsoft JhengHei",system-ui,sans-serif;max-width:900px;margin:0 auto;padding:24px 16px}
p{white-space:pre-wrap}img{max-width:100%;border:1px solid #d9dde3;border-radius:6px}section{break-inside:avoid;margin-top:28px}</style>
</head>
<body>
<h1>${title}</h1>
<p>${escapeHtml(doc.summary || '')}</p>
${steps.join('\n')}
</body>
</html>
`;
}

export function safeName(title) {
  const name = oneLine(title).replace(/[<>:"/\\|?*\x00-\x1f]/g, '').replace(/^[. ]+/, '').slice(0, 60).replace(/[. ]+$/, '');
  return name && !/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(name) ? name : 'SOP';
}

async function newDir(parent, base) {
  const taken = new Set();
  for await (const key of parent.keys()) taken.add(key.toLowerCase());
  for (let n = 1; n < 1000; n++) {
    const name = n === 1 ? base : `${base}-${n}`;
    if (!taken.has(name.toLowerCase())) return parent.getDirectoryHandle(name, { create: true });
  }
  throw new Error('同名資料夾太多,請換一個名稱');
}
async function write(dir, name, data) {
  const w = await (await dir.getFileHandle(name, { create: true })).createWritable();
  await w.write(data); await w.close();
}
// 在使用者選的資料夾裡建立新的子資料夾,不覆蓋任何既有檔案
export async function saveToFolder(parent, doc) {
  const dir = await newDir(parent, safeName(doc.title));
  const images = await dir.getDirectoryHandle('images', { create: true });
  for (const [i, s] of doc.steps.entries()) await write(images, imageName(i), s.blob);
  await write(dir, 'sop.md', toMarkdown(doc));
  await write(dir, 'sop.html', await toHtml(doc));
  return dir.name;
}
