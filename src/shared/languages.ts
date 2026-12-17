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

// 仅接受 BCP-47 形式的语言标签，其余一律视为未知
const BCP47_RE = /^[a-z]{2,3}(-[a-z0-9]{2,8})*$/i;

export function normalizeLangCode(raw: string | undefined | null): string {
  if (!raw || raw === 'auto') return 'auto';
  const lower = raw.trim().toLowerCase().replaceAll('_', '-');
  if (!BCP47_RE.test(lower)) return 'auto';
  const subtags = lower.split('-');
  const base = subtags[0];
  if (base === 'zh') {
    // 繁体：显式 Hant 脚本，或台港澳地区且未显式标注 Hans
    if (subtags.includes('hant')) return 'zh-Hant';
    if (subtags.includes('hans')) return 'zh';
    if (subtags.some((t) => t === 'tw' || t === 'hk' || t === 'mo')) return 'zh-Hant';
    return 'zh';
  }
  return base;
}

export function getLanguageDef(code: string): LanguageDef {
  // 未知代码已被规范为 BCP-47 字符集或 'auto'，直接作展示名是安全的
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

/** 按界面语言取语言显示名。 */
export function languageDisplayName(code: string, locale: 'zh' | 'en'): string {
  const def = getLanguageDef(code);
  return locale === 'en' ? def.nameEn : def.nameZh;
}
