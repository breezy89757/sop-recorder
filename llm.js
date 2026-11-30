// 呼叫 OpenAI 相容的 /chat/completions 或 /responses(含圖片),並把各種失敗轉成看得懂的訊息。
export class LLMError extends Error {}

export function redact(text, key) {
  let s = String(text);
  if (key && key.length >= 4) {
    s = s.replaceAll(key, '[已隱藏的 API Key]');
    const escaped = JSON.stringify(key).slice(1, -1);
    if (escaped !== key) s = s.replaceAll(escaped, '[已隱藏的 API Key]');
  }
  return s.replace(/\bsk-[A-Za-z0-9_*.-]{6,}/g, 'sk-[已隱藏]');
}

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

export function checkBase(base) {
  let u;
  try { u = new URL(base); } catch (e) { throw new LLMError('Base URL 格式不正確,例如 https://你的端點/v1'); }
  if (!/^https?:$/.test(u.protocol)) throw new LLMError('Base URL 必須是 http 或 https');
  // http 會以明文送出 API Key 和截圖,只允許本機
  if (u.protocol === 'http:' && !LOOPBACK.has(u.hostname)) throw new LLMError('非本機的端點必須使用 https:// (http 會以明文傳送 API Key 與截圖)');
  if (u.username || u.password || u.search || u.hash) throw new LLMError('Base URL 不可包含帳號密碼、查詢字串或 #');
  return base.replace(/\/+$/, '');
}

const HINTS = {
  400: '請求被拒(常見原因:模型不支援圖片輸入,或內容超過上限)',
  401: 'API Key 無效或過期',
  403: '沒有權限使用這個模型或端點',
  404: '找不到端點或模型,請確認 Base URL(通常以 /v1 結尾)與 Model',
  413: '請求太大,端點或反向代理拒收',
  429: '超過速率或額度限制,請稍後再試',
};

// messages 一律用 chat 格式,Responses API 在這裡轉換
const toResponsesInput = (messages) => messages.map((m) => ({
  role: m.role,
  content: typeof m.content === 'string' ? m.content : m.content.map((p) => (p.type === 'image_url'
    ? { type: 'input_image', image_url: p.image_url.url }
    : { type: 'input_text', text: p.text })),
}));

// 回傳模型的文字
export async function chat(cfg, messages, signal) {
  const responses = cfg.api === 'responses';
  const { data, text } = await request(cfg, responses ? 'responses' : 'chat/completions',
    responses ? { input: toResponsesInput(messages), store: false } : { messages }, signal);
  let content, truncated;
  if (responses) {
    if (data?.status === 'failed') throw new LLMError(redact('模型回應失敗:' + (data.error?.message || '未提供原因'), cfg.key));
    if (!Array.isArray(data?.output)) throw new LLMError(redact('回應缺少 output:' + text.slice(0, 200), cfg.key));
    content = data.output.filter((i) => i.type === 'message').flatMap((i) => i.content || []).map((p) => p.text || p.refusal || '').join('');
    truncated = data.status === 'incomplete';
  } else {
    const choice = data?.choices?.[0];
    if (!choice?.message) throw new LLMError(redact('回應缺少 choices[0].message:' + text.slice(0, 200), cfg.key));
    content = choice.message.content || '';
    truncated = choice.finish_reason === 'length';
  }
  if (truncated) throw new LLMError('模型輸出達長度上限,內容不完整');
  return content;
}

async function request({ base, model, key, timeoutMs = 120000 }, path, body, signal) {
  if (!base || !model || !key) throw new LLMError('請先填 Base URL / Model / API Key');
  const url = `${checkBase(base)}/${path}`;
  const timeout = AbortSignal.timeout(timeoutMs);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const transportError = (e) => {
    if (signal?.aborted) return signal.reason;
    if (timeout.aborted) return new LLMError(`連線逾時(超過 ${Math.round(timeoutMs / 1000)} 秒沒有完成回應)`);
    return new LLMError(`無法連線到 LLM 端點:可能是 CORS 未放行、網址錯誤、網路或憑證問題(請看 F12 Console)。原始訊息:${e.message}`);
  };

  let res, text;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + key },
      body: JSON.stringify({ model, ...body }),
      signal: combined,
      cache: 'no-store',
    });
    text = await res.text();
  } catch (e) { throw transportError(e); }

  if (!res.ok) {
    const hint = HINTS[res.status] || (res.status >= 500 ? 'LLM 伺服器端錯誤' : '請求失敗');
    // 先遮蔽再截斷,避免 key 被切一半而漏掉
    throw new LLMError(`HTTP ${res.status}:${hint}。回應:${redact(text, key).slice(0, 300)}`);
  }
  let data;
  try { data = JSON.parse(text); }
  catch (e) { throw new LLMError('回應不是 JSON(Base URL 可能指錯)。開頭內容:' + redact(text, key).slice(0, 200)); }
  return { data, text };
}
