import { getLanguageDef, isChineseCode, normalizeLangCode } from './languages.js';
import type { GlossaryEntry, LocalTranslationModelId } from './types.js';

export type ChatMessage =
  | { role: 'system' | 'user' | 'assistant'; content: string }
  | {
      role: 'user';
      content: Array<{
        type: 'text';
        source_lang_code: string;
        target_lang_code: string;
        text: string;
      }>;
    };

/**
 * Finds glossary entries that actually appear in the source text so we never
 * bloat small model prompts with irrelevant terms.
 */
export function matchGlossaryEntries(
  text: string,
  glossary: readonly GlossaryEntry[],
): GlossaryEntry[] {
  if (!glossary.length || !text.trim()) return [];
  const lowerText = text.toLowerCase();
  const matched: GlossaryEntry[] = [];
  for (const entry of glossary) {
    const src = entry.source.trim();
    const tgt = entry.target.trim();
    if (!src || !tgt) continue;
    const hit = entry.caseSensitive
      ? text.includes(src)
      : lowerText.includes(src.toLowerCase());
    if (hit) {
      matched.push({ ...entry, source: src, target: tgt });
    }
  }
  return matched.slice(0, 12);
}

/**
 * Maps internal short language codes to TranslateGemma's chat_template language keys.
 */
export function toTranslateGemmaLangCode(code: string): string {
  const norm = normalizeLangCode(code);
  if (norm === 'zh') return 'zh-Hans';
  if (norm === 'zh-Hant') return 'zh-Hant';
  if (norm === 'auto') return 'en';
  return norm;
}

/**
 * Builds official Tencent HY-MT1.5 prompt messages:
 * - ZH <=> XX uses the official Chinese template
 * - XX <=> XX (neither is Chinese) uses the official English template
 * - Matched glossary entries use the official terminology intervention format
 */
export function buildHyMtMessages(params: {
  text: string;
  sourceLang: string;
  targetLang: string;
  glossary?: readonly GlossaryEntry[];
}): ChatMessage[] {
  const { text, sourceLang, targetLang, glossary = [] } = params;
  const targetDef = getLanguageDef(targetLang);
  const useZhTemplate = isChineseCode(sourceLang) || isChineseCode(targetLang);
  const matchedTerms = matchGlossaryEntries(text, glossary);

  let content: string;
  if (useZhTemplate) {
    const basePrompt = `将以下文本翻译为${targetDef.nameZh}，注意只需要输出翻译后的结果，不要额外解释：\n\n${text}`;
    if (matchedTerms.length > 0) {
      const refs = matchedTerms
        .map((t) => `${t.source} 翻译成 ${t.target}`)
        .join('\n');
      content = `参考下面的翻译：\n${refs}\n\n${basePrompt}`;
    } else {
      content = basePrompt;
    }
  } else {
    const basePrompt = `Translate the following segment into ${targetDef.nameEn}, without additional explanation.\n\n${text}`;
    if (matchedTerms.length > 0) {
      const refs = matchedTerms
        .map((t) => `${t.source} -> ${t.target}`)
        .join('\n');
      content = `Refer to the following terminology:\n${refs}\n\n${basePrompt}`;
    } else {
      content = basePrompt;
    }
  }

  return [{ role: 'user', content }];
}

/**
 * Builds concise translation prompt for Qwen3-0.6B with `/no_think` to suppress
 * chain-of-thought tokens and keep browser latency minimal.
 */
export function buildQwen3Messages(params: {
  text: string;
  sourceLang: string;
  targetLang: string;
  glossary?: readonly GlossaryEntry[];
}): ChatMessage[] {
  const { text, targetLang, glossary = [] } = params;
  const targetDef = getLanguageDef(targetLang);
  const matchedTerms = matchGlossaryEntries(text, glossary);

  const glossaryHint =
    matchedTerms.length > 0
      ? `\nTerminology:\n${matchedTerms.map((t) => `- ${t.source} => ${t.target}`).join('\n')}`
      : '';

  return [
    {
      role: 'system',
      content: `You are a precise translator. Translate the user text into ${targetDef.nameEn} (${targetDef.nameZh}). Output ONLY the translation without explanation.${glossaryHint}`,
    },
    {
      role: 'user',
      content: `${text}\n/no_think`,
    },
  ];
}

/**
 * Builds structured messages required by Google TranslateGemma 4B chat_template.jinja.
 */
export function buildTranslateGemmaMessages(params: {
  text: string;
  sourceLang: string;
  targetLang: string;
}): ChatMessage[] {
  return [
    {
      role: 'user',
      content: [
        {
          type: 'text',
          source_lang_code: toTranslateGemmaLangCode(params.sourceLang),
          target_lang_code: toTranslateGemmaLangCode(params.targetLang),
          text: params.text,
        },
      ],
    },
  ];
}

/**
 * Unified prompt dispatcher for all three supported local ONNX models.
 */
export function buildLocalModelMessages(params: {
  modelId: LocalTranslationModelId;
  text: string;
  sourceLang: string;
  targetLang: string;
  glossary?: readonly GlossaryEntry[];
}): ChatMessage[] {
  switch (params.modelId) {
    case 'qwen3-0.6b':
      return buildQwen3Messages(params);
    case 'translategemma-4b':
      return buildTranslateGemmaMessages(params);
    case 'hy-mt-1.8b':
    default:
      return buildHyMtMessages(params);
  }
}

/**
 * Cleans stray `<think>...</think>` blocks (Qwen3) and accidental wrapper quotes.
 */
export function cleanHyMtOutput(raw: string, sourceText: string): string {
  let out = raw.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  const srcTrimmed = sourceText.trim();
  if (
    out.length >= 2 &&
    ((out.startsWith('"') && out.endsWith('"') && !(srcTrimmed.startsWith('"') && srcTrimmed.endsWith('"'))) ||
      (out.startsWith('“') && out.endsWith('”') && !(srcTrimmed.startsWith('“') && srcTrimmed.endsWith('”'))))
  ) {
    out = out.slice(1, -1).trim();
  }
  return out;
}
