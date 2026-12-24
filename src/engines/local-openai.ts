import { heuristicDetectLanguage, normalizeLangCode } from '../shared/languages.js';
import { buildOpenAiMessages, cleanHyMtOutput } from '../shared/prompts.js';
import type {
  GlossaryEntry,
  LocalOpenAiConfig,
  TranslationStyle,
} from '../shared/types.js';

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);

/**
 * Strictly validates that an OpenAI-compatible endpoint points to a local
 * loopback address so InkTrans never violates its zero-cloud-upload guarantee.
 */
export function validateLoopbackBaseUrl(raw: string): {
  baseUrl: string;
  originPattern: string;
} {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error('请先填写本机模型服务地址（如 http://127.0.0.1:11434/v1）');
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('本机模型服务地址格式无效');
  }

  if (parsed.protocol !== 'http:') {
    throw new Error('仅支持本机 http:// 回环地址（localhost / 127.0.0.1 / [::1]）');
  }

  const hostLower = parsed.hostname.toLowerCase();
  if (!LOOPBACK_HOSTS.has(hostLower)) {
    throw new Error('为保证零云端上传，仅允许连接本机回环地址（127.0.0.1 / localhost / [::1]）');
  }

  const cleanPath = parsed.pathname.replace(/\/+$/, '');
  const baseUrl = `${parsed.origin}${cleanPath}`;
  const originPattern = `http://${hostLower === '::1' ? '[::1]' : hostLower}/*`;
  return { baseUrl, originPattern };
}

function buildHeaders(apiKey?: string): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  const key = apiKey?.trim();
  if (key) {
    headers.Authorization = `Bearer ${key}`;
  }
  return headers;
}

export async function listLocalOpenAiModels(
  config: Pick<LocalOpenAiConfig, 'baseUrl' | 'apiKey'>,
): Promise<string[]> {
  const { baseUrl } = validateLoopbackBaseUrl(config.baseUrl);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const resp = await fetch(`${baseUrl}/models`, {
      method: 'GET',
      headers: buildHeaders(config.apiKey),
      signal: controller.signal,
    });
    if (!resp.ok) {
      throw new Error(`本机服务返回 HTTP ${resp.status}`);
    }
    const json = (await resp.json()) as {
      data?: Array<{ id?: string }>;
      models?: Array<{ name?: string; id?: string }>;
    };
    const ids = new Set<string>();
    if (Array.isArray(json.data)) {
      for (const item of json.data) {
        if (typeof item?.id === 'string' && item.id.trim()) ids.add(item.id.trim());
      }
    }
    if (Array.isArray(json.models)) {
      for (const item of json.models) {
        const id = item?.id || item?.name;
        if (typeof id === 'string' && id.trim()) ids.add(id.trim());
      }
    }
    return Array.from(ids);
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new Error('连接本机模型服务超时（8 秒），请确认 Ollama / LM Studio / oMLX 已启动');
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

export async function translateWithLocalOpenAi(params: {
  config: LocalOpenAiConfig;
  text: string;
  sourceLang: string;
  targetLang: string;
  glossary?: readonly GlossaryEntry[];
  style?: TranslationStyle;
  contextHint?: string;
  stream?: boolean;
  signal?: AbortSignal;
  onChunk?: (chunk: string, accumulated: string) => void;
}): Promise<{
  translatedText: string;
  detectedSourceLang: string;
  durationMs: number;
  tokensGenerated?: number;
  tokensPerSec?: number;
  aborted?: boolean;
}> {
  const { config, text, sourceLang, targetLang, glossary = [], style, contextHint, stream, signal, onChunk } =
    params;
  if (!config.model.trim()) {
    throw new Error('请先在设置中心配置本机模型名称（例如 qwen3:8b）');
  }
  const { baseUrl } = validateLoopbackBaseUrl(config.baseUrl);
  const detectedSourceLang =
    sourceLang === 'auto' ? heuristicDetectLanguage(text) : normalizeLangCode(sourceLang);
  const messages = buildOpenAiMessages({
    text,
    sourceLang: detectedSourceLang,
    targetLang,
    glossary,
    style,
    contextHint,
  });

  const started = performance.now();
  const useStream = Boolean(stream && onChunk);

  const resp = await fetch(`${baseUrl}/chat/completions`, {
    method: 'POST',
    headers: buildHeaders(config.apiKey),
    signal,
    body: JSON.stringify({
      model: config.model.trim(),
      messages,
      temperature: 0.1,
      stream: useStream,
    }),
  });

  if (!resp.ok) {
    const errBody = await resp.text().catch(() => '');
    throw new Error(`本机模型服务错误 (HTTP ${resp.status})${errBody ? `: ${errBody.slice(0, 160)}` : ''}`);
  }

  if (!useStream || !resp.body) {
    const json = (await resp.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
      usage?: { completion_tokens?: number };
    };
    const raw = json.choices?.[0]?.message?.content ?? '';
    const translatedText = cleanHyMtOutput(raw, text);
    const durationMs = Math.max(1, Math.round(performance.now() - started));
    const tokensGenerated = json.usage?.completion_tokens;
    const tokensPerSec =
      tokensGenerated && durationMs > 0
        ? Number((tokensGenerated / (durationMs / 1000)).toFixed(1))
        : undefined;
    return {
      translatedText,
      detectedSourceLang,
      durationMs,
      tokensGenerated,
      tokensPerSec,
    };
  }

  const reader = resp.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let accumulated = '';
  let chunkCount = 0;
  let firstChunkAt = 0;
  let aborted = false;

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';

      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line.startsWith('data:')) continue;
        const data = line.slice(5).trim();
        if (!data || data === '[DONE]') continue;
        try {
          const parsed = JSON.parse(data) as {
            choices?: Array<{ delta?: { content?: string } }>;
          };
          const piece = parsed.choices?.[0]?.delta?.content ?? '';
          if (piece) {
            if (firstChunkAt === 0) firstChunkAt = performance.now();
            chunkCount += 1;
            accumulated += piece;
            const cleaned = accumulated.replace(/<think>[\s\S]*?(?:<\/think>|$)/gi, '').trimStart();
            onChunk?.(piece, cleaned);
          }
        } catch {
          // ignore partial or keep-alive JSON lines
        }
      }
    }
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      aborted = true;
    } else {
      throw err;
    }
  }

  const durationMs = Math.max(1, Math.round(performance.now() - started));
  const genSec =
    firstChunkAt > 0 ? Math.max(0.05, (performance.now() - firstChunkAt) / 1000) : durationMs / 1000;
  return {
    translatedText: cleanHyMtOutput(accumulated, text),
    detectedSourceLang,
    durationMs,
    tokensGenerated: chunkCount || undefined,
    tokensPerSec: chunkCount > 0 ? Number((chunkCount / genSec).toFixed(1)) : undefined,
    ...(aborted ? { aborted: true } : {}),
  };
}
