export interface LanguageDef {
  code: string;
  chromeCode: string; // BCP-47 for Chrome Translator API
  nameZh: string;
  nameEn: string;
  nativeName: string;
}

export const LANGUAGES: readonly LanguageDef[] = [
  { code: 'zh', chromeCode: 'zh', nameZh: '中文', nameEn: 'Chinese', nativeName: '简体中文' },
  { code: 'zh-Hant', chromeCode: 'zh-Hant', nameZh: '繁体中文', nameEn: 'Traditional Chinese', nativeName: '繁體中文' },
  { code: 'en', chromeCode: 'en', nameZh: '英语', nameEn: 'English', nativeName: 'English' },
  { code: 'ja', chromeCode: 'ja', nameZh: '日语', nameEn: 'Japanese', nativeName: '日本語' },
  { code: 'ko', chromeCode: 'ko', nameZh: '韩语', nameEn: 'Korean', nativeName: '한국어' },
  { code: 'fr', chromeCode: 'fr', nameZh: '法语', nameEn: 'French', nativeName: 'Français' },
  { code: 'de', chromeCode: 'de', nameZh: '德语', nameEn: 'German', nativeName: 'Deutsch' },
  { code: 'es', chromeCode: 'es', nameZh: '西班牙语', nameEn: 'Spanish', nativeName: 'Español' },
  { code: 'pt', chromeCode: 'pt', nameZh: '葡萄牙语', nameEn: 'Portuguese', nativeName: 'Português' },
  { code: 'ru', chromeCode: 'ru', nameZh: '俄语', nameEn: 'Russian', nativeName: 'Русский' },
  { code: 'it', chromeCode: 'it', nameZh: '意大利语', nameEn: 'Italian', nativeName: 'Italiano' },
  { code: 'ar', chromeCode: 'ar', nameZh: '阿拉伯语', nameEn: 'Arabic', nativeName: 'العربية' },
  { code: 'th', chromeCode: 'th', nameZh: '泰语', nameEn: 'Thai', nativeName: 'ไทย' },
  { code: 'vi', chromeCode: 'vi', nameZh: '越南语', nameEn: 'Vietnamese', nativeName: 'Tiếng Việt' },
  { code: 'id', chromeCode: 'id', nameZh: '印度尼西亚语', nameEn: 'Indonesian', nativeName: 'Bahasa Indonesia' },
  { code: 'nl', chromeCode: 'nl', nameZh: '荷兰语', nameEn: 'Dutch', nativeName: 'Nederlands' },
  { code: 'pl', chromeCode: 'pl', nameZh: '波兰语', nameEn: 'Polish', nativeName: 'Polski' },
  { code: 'tr', chromeCode: 'tr', nameZh: '土耳其语', nameEn: 'Turkish', nativeName: 'Türkçe' },
  { code: 'uk', chromeCode: 'uk', nameZh: '乌克兰语', nameEn: 'Ukrainian', nativeName: 'Українська' },
  { code: 'hi', chromeCode: 'hi', nameZh: '印地语', nameEn: 'Hindi', nativeName: 'हिन्दी' },
] as const;

export const LANGUAGE_MAP = new Map<string, LanguageDef>(
  LANGUAGES.map((lang) => [lang.code, lang]),
);

export function normalizeLangCode(raw: string | undefined | null): string {
  if (!raw || raw === 'auto') return 'auto';
  const lower = raw.trim().toLowerCase();
  if (lower === 'zh-tw' || lower === 'zh-hk' || lower === 'zh-hant') return 'zh-Hant';
  if (lower.startsWith('zh')) return 'zh';
  const base = lower.split('-')[0];
  return LANGUAGE_MAP.has(base) ? base : base;
}

export function getLanguageDef(code: string): LanguageDef {
  const normalized = normalizeLangCode(code);
  return (
    LANGUAGE_MAP.get(normalized) ?? {
      code: normalized,
      chromeCode: normalized,
      nameZh: normalized,
      nameEn: normalized,
      nativeName: normalized,
    }
  );
}

export function isChineseCode(code: string): boolean {
  const normalized = normalizeLangCode(code);
  return normalized === 'zh' || normalized === 'zh-Hant';
}

/**
 * Lightweight heuristic language detector used as a fast fallback when
 * Chrome LanguageDetector API is unavailable or text is very short.
 */
export function heuristicDetectLanguage(text: string): string {
  const sample = text.trim();
  if (!sample) return 'en';

  let cjk = 0;
  let kana = 0;
  let hangul = 0;
  let cyrillic = 0;
  let arabic = 0;
  let latin = 0;

  for (const ch of sample) {
    const code = ch.codePointAt(0) ?? 0;
    if ((code >= 0x3040 && code <= 0x30ff) || (code >= 0x31f0 && code <= 0x31ff)) {
      kana++;
    } else if ((code >= 0xac00 && code <= 0xd7af) || (code >= 0x1100 && code <= 0x11ff)) {
      hangul++;
    } else if (code >= 0x4e00 && code <= 0x9fff) {
      cjk++;
    } else if (code >= 0x0400 && code <= 0x04ff) {
      cyrillic++;
    } else if (code >= 0x0600 && code <= 0x06ff) {
      arabic++;
    } else if ((code >= 0x0041 && code <= 0x007a) || (code >= 0x00c0 && code <= 0x024f)) {
      latin++;
    }
  }

  if (kana >= 2 || (kana > 0 && kana + cjk > latin)) return 'ja';
  if (hangul >= 2 || (hangul > 0 && hangul > latin)) return 'ko';
  if (cjk >= 2 || (cjk > 0 && cjk >= latin * 0.4)) return 'zh';
  if (cyrillic >= 3 && cyrillic > latin) return 'ru';
  if (arabic >= 3 && arabic > latin) return 'ar';
  return 'en';
}

/**
 * Determines whether a text snippet is likely non-translatable noise
 * (pure numbers, URLs, emails, handles, punctuation).
 */
export function shouldSkipTranslation(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return true;
  if (/^[\d\s.,:%$€£¥+\-*/=()[\]{}!?@#&~`^|\\:;"'<>/_—–·•]+$/.test(trimmed)) {
    return true;
  }
  if (/^(https?:\/\/|www\.|mailto:|@[\w.-]+$|#[\w-]+$)/i.test(trimmed) && !/\s/.test(trimmed)) {
    return true;
  }
  return false;
}
