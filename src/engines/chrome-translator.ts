import {
  getLanguageDef,
  heuristicDetectLanguage,
  normalizeLangCode,
  shouldSkipTranslation,
} from '../shared/languages.js';
import type { ChromeApiAvailability, ChromeEngineStatus } from '../shared/types.js';

interface ChromeTranslatorDownloadProgressEvent extends Event {
  loaded: number;
  total: number;
}

interface ChromeTranslatorMonitor {
  addEventListener(
    type: 'downloadprogress',
    listener: (e: ChromeTranslatorDownloadProgressEvent) => void,
  ): void;
}

interface ChromeTranslatorInstance {
  translate(input: string): Promise<string>;
  translateStreaming?(input: string): ReadableStream<string>;
  destroy?(): void;
}

interface ChromeTranslatorStatic {
  availability(options: {
    sourceLanguage: string;
    targetLanguage: string;
  }): Promise<ChromeApiAvailability>;
  create(options: {
    sourceLanguage: string;
    targetLanguage: string;
    monitor?: (monitor: ChromeTranslatorMonitor) => void;
    signal?: AbortSignal;
  }): Promise<ChromeTranslatorInstance>;
}

interface ChromeLanguageDetectorInstance {
  detect(input: string): Promise<Array<{ detectedLanguage: string; confidence: number }>>;
  destroy?(): void;
}

interface ChromeLanguageDetectorStatic {
  availability(): Promise<ChromeApiAvailability>;
  create(options?: {
    monitor?: (monitor: ChromeTranslatorMonitor) => void;
  }): Promise<ChromeLanguageDetectorInstance>;
}

declare global {
  interface Window {
    Translator?: ChromeTranslatorStatic;
    LanguageDetector?: ChromeLanguageDetectorStatic;
  }
  // eslint-disable-next-line no-var
  var Translator: ChromeTranslatorStatic | undefined;
  // eslint-disable-next-line no-var
  var LanguageDetector: ChromeLanguageDetectorStatic | undefined;
}

const translatorCache = new Map<string, Promise<ChromeTranslatorInstance>>();
let detectorPromise: Promise<ChromeLanguageDetectorInstance | null> | null = null;

function getTranslatorApi(): ChromeTranslatorStatic | undefined {
  return (globalThis as unknown as { Translator?: ChromeTranslatorStatic }).Translator;
}

function getDetectorApi(): ChromeLanguageDetectorStatic | undefined {
  return (globalThis as unknown as { LanguageDetector?: ChromeLanguageDetectorStatic }).LanguageDetector;
}

export async function getChromeEngineStatus(
  sampleSource = 'en',
  sampleTarget = 'zh',
): Promise<ChromeEngineStatus> {
  const translatorApi = getTranslatorApi();
  const detectorApi = getDetectorApi();
  const translatorSupported = Boolean(translatorApi);
  const detectorSupported = Boolean(detectorApi);

  if (!translatorApi) {
    return {
      translatorSupported: false,
      detectorSupported,
      samplePairAvailability: 'unsupported',
    };
  }

  const src = getLanguageDef(sampleSource === 'auto' ? 'en' : sampleSource).chromeCode;
  const tgt = getLanguageDef(sampleTarget).chromeCode;
  const pairSrc = src === tgt ? (tgt === 'zh' ? 'en' : 'zh') : src;

  try {
    const availability = await translatorApi.availability({
      sourceLanguage: pairSrc,
      targetLanguage: tgt,
    });
    return {
      translatorSupported,
      detectorSupported,
      samplePairAvailability: availability,
    };
  } catch {
    return {
      translatorSupported,
      detectorSupported,
      samplePairAvailability: 'unavailable',
    };
  }
}

export async function detectLanguageLocal(text: string): Promise<string> {
  const sample = text.trim();
  if (!sample) return 'en';

  const detectorApi = getDetectorApi();
  if (detectorApi && sample.length >= 6) {
    try {
      if (!detectorPromise) {
        detectorPromise = (async () => {
          const avail = await detectorApi.availability();
          if (avail === 'unavailable') return null;
          return await detectorApi.create();
        })();
      }
      const detector = await detectorPromise;
      if (detector) {
        const results = await detector.detect(sample.slice(0, 600));
        const top = results?.[0];
        if (top && top.detectedLanguage && top.detectedLanguage !== 'und' && top.confidence >= 0.45) {
          return normalizeLangCode(top.detectedLanguage);
        }
      }
    } catch {
      detectorPromise = null;
    }
  }

  return heuristicDetectLanguage(sample);
}

async function getOrCreateTranslator(
  sourceLanguage: string,
  targetLanguage: string,
): Promise<ChromeTranslatorInstance> {
  const api = getTranslatorApi();
  if (!api) {
    throw new Error('当前浏览器不支持 Chrome 内置 Translator API（需要桌面版 Chrome 138+）');
  }

  const key = `${sourceLanguage}->${targetLanguage}`;
  const existing = translatorCache.get(key);
  if (existing) return existing;

  const task = (async () => {
    const availability = await api.availability({ sourceLanguage, targetLanguage });
    if (availability === 'unavailable') {
      throw new Error(`Chrome 内置翻译暂不支持 ${sourceLanguage} → ${targetLanguage} 语言对`);
    }
    try {
      return await api.create({ sourceLanguage, targetLanguage });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/user activation|gesture|NotAllowedError/i.test(msg)) {
        throw new Error(
          `首次使用 ${sourceLanguage} → ${targetLanguage} 需下载 Chrome 端侧语言包，请打开墨译浮窗「本地模型」页点击「预热当前语言对语言包」`,
        );
      }
      throw err;
    }
  })();

  translatorCache.set(key, task);
  try {
    return await task;
  } catch (err) {
    translatorCache.delete(key);
    throw err;
  }
}

export async function translateWithChromeApi(params: {
  text: string;
  sourceLang: string;
  targetLang: string;
  onChunk?: (chunk: string, accumulated: string) => void;
}): Promise<{ translatedText: string; detectedSourceLang: string; durationMs: number }> {
  const started = performance.now();
  const { text, targetLang, onChunk } = params;

  if (shouldSkipTranslation(text)) {
    const detected = params.sourceLang === 'auto' ? heuristicDetectLanguage(text) : normalizeLangCode(params.sourceLang);
    return {
      translatedText: text,
      detectedSourceLang: detected,
      durationMs: Math.round(performance.now() - started),
    };
  }

  const detectedSourceLang =
    params.sourceLang === 'auto'
      ? await detectLanguageLocal(text)
      : normalizeLangCode(params.sourceLang);

  const normalizedTarget = normalizeLangCode(targetLang);
  if (detectedSourceLang === normalizedTarget) {
    return {
      translatedText: text,
      detectedSourceLang,
      durationMs: Math.round(performance.now() - started),
    };
  }

  const srcCode = getLanguageDef(detectedSourceLang).chromeCode;
  const tgtCode = getLanguageDef(normalizedTarget).chromeCode;

  const translator = await getOrCreateTranslator(srcCode, tgtCode);

  if (onChunk && typeof translator.translateStreaming === 'function') {
    const stream = translator.translateStreaming(text);
    const reader = stream.getReader();
    let accumulated = '';
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value) {
        accumulated += value;
        onChunk(value, accumulated);
      }
    }
    return {
      translatedText: accumulated,
      detectedSourceLang,
      durationMs: Math.round(performance.now() - started),
    };
  }

  const translatedText = await translator.translate(text);
  if (onChunk) {
    onChunk(translatedText, translatedText);
  }
  return {
    translatedText,
    detectedSourceLang,
    durationMs: Math.round(performance.now() - started),
  };
}
