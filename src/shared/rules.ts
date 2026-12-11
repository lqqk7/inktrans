import { heuristicDetectLanguage, normalizeLangCode } from './languages.js';
import { normalizeEngineId } from './models.js';
import type {
  EngineId,
  InkTransSettings,
  LocalTranslationModelId,
  TranslateScene,
} from './types.js';

export interface SiteRule {
  id: string;
  name: string;
  hosts: string[];
  selectors: string[];
  excludeSelectors?: string[];
}

/**
 * Curated high-traffic site rules for cleaner bilingual layout without bloating
 * the extension with hundreds of fragile scrapers.
 */
export const CURATED_SITE_RULES: readonly SiteRule[] = [
  {
    id: 'x',
    name: 'X / Twitter',
    hosts: ['x.com', 'twitter.com'],
    selectors: [
      '[data-testid="tweetText"]',
      '[data-testid="UserDescription"]',
      '[data-testid="card.layoutSmall.detail"] span',
    ],
    excludeSelectors: [
      '[data-testid="User-Name"]',
      '[role="navigation"]',
      '[data-testid="app-text-transition-container"]',
    ],
  },
  {
    id: 'github',
    name: 'GitHub',
    hosts: ['github.com'],
    selectors: [
      '.markdown-body p',
      '.markdown-body li',
      '.markdown-body h1',
      '.markdown-body h2',
      '.markdown-body h3',
      '.markdown-body h4',
      '.markdown-body blockquote',
      '.markdown-body td',
      '.comment-body p',
      '.comment-body li',
      'p.f4.my-3',
    ],
    excludeSelectors: [
      '.blob-code',
      '.highlight',
      '.react-code-lines',
      '.file-header',
      '.Box-header',
      'nav',
    ],
  },
  {
    id: 'reddit',
    name: 'Reddit',
    hosts: ['reddit.com'],
    selectors: [
      'shreddit-post [slot="title"]',
      'shreddit-post [slot="text-body"] p',
      'shreddit-comment p',
      '[data-testid="post-content"] h1',
      '[data-testid="post-content"] p',
    ],
    excludeSelectors: ['faceplate-tracker', 'shreddit-comment-action-row'],
  },
  {
    id: 'hackernews',
    name: 'Hacker News',
    hosts: ['news.ycombinator.com'],
    selectors: ['.titleline > a', '.commtext', '.toptext'],
    excludeSelectors: ['.sitebit', '.subtext', '.age'],
  },
  {
    id: 'medium',
    name: 'Medium & Substack',
    hosts: ['medium.com', 'substack.com'],
    selectors: ['article p', 'article h1', 'article h2', 'article h3', 'article li', 'article blockquote'],
  },
  {
    id: 'arxiv',
    name: 'arXiv',
    hosts: ['arxiv.org'],
    selectors: ['h1.title', 'blockquote.abstract', '.ltx_p', '.ltx_title'],
    excludeSelectors: ['.ltx_Math', 'math', '.MathJax'],
  },
];

export function normalizeDomain(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/\/.*$/, '')
    .replace(/^www\./, '');
}

export function domainMatchesPattern(hostname: string, pattern: string): boolean {
  const host = normalizeDomain(hostname);
  const pat = normalizeDomain(pattern);
  if (!host || !pat) return false;
  return host === pat || host.endsWith(`.${pat}`);
}

export function matchCuratedSiteRule(hostname: string): SiteRule | null {
  for (const rule of CURATED_SITE_RULES) {
    if (rule.hosts.some((h) => domainMatchesPattern(hostname, h))) {
      return rule;
    }
  }
  return null;
}

export type DomainTranslatePolicy = 'never' | 'always' | 'default';

/**
 * Resolves per-domain automatic translation policy.
 * Priority: neverTranslateDomains > alwaysTranslateDomains > default.
 */
export function resolveDomainPolicy(
  hostname: string,
  settings: Pick<InkTransSettings, 'alwaysTranslateDomains' | 'neverTranslateDomains' | 'disabledDomains'>,
): DomainTranslatePolicy {
  const neverList = [
    ...(settings.neverTranslateDomains ?? []),
    ...(settings.disabledDomains ?? []),
  ];
  if (neverList.some((p) => domainMatchesPattern(hostname, p))) {
    return 'never';
  }
  if ((settings.alwaysTranslateDomains ?? []).some((p) => domainMatchesPattern(hostname, p))) {
    return 'always';
  }
  return 'default';
}

/**
 * Resolves the effective translation engine/model for a given scene.
 */
export function resolveEngineForScene(
  settings: Pick<InkTransSettings, 'engine' | 'sceneEngines' | 'localModelId'>,
  scene: TranslateScene,
  explicitEngine?: EngineId | string,
): EngineId {
  const fallbackLocal = settings.localModelId ?? 'hy-mt-1.8b';
  if (explicitEngine) return normalizeEngineId(explicitEngine, fallbackLocal);
  const override = settings.sceneEngines?.[scene];
  if (override && override !== 'inherit') {
    return normalizeEngineId(override, fallbackLocal);
  }
  return normalizeEngineId(settings.engine, fallbackLocal);
}

/**
 * Chooses the target language for in-place input box translation.
 * When `inputAutoPageLang` is enabled and the host page language differs from
 * the user's typed text language, targets the page language automatically;
 * otherwise falls back to `settings.inputTargetLang`.
 */
export function resolveInputTargetLanguage(params: {
  inputText: string;
  pageLangAttr?: string | null;
  pageSampleText?: string;
  settings: Pick<InkTransSettings, 'inputTargetLang' | 'inputAutoPageLang'>;
}): { targetLang: string; matchedPageLang: boolean } {
  const { inputText, pageLangAttr, pageSampleText = '', settings } = params;
  const fallback = normalizeLangCode(settings.inputTargetLang || 'en');

  if (!settings.inputAutoPageLang) {
    return { targetLang: fallback, matchedPageLang: false };
  }

  const inputLang = heuristicDetectLanguage(inputText);
  let pageLang: string | null = null;

  if (pageLangAttr && pageLangAttr.trim()) {
    const normalized = normalizeLangCode(pageLangAttr);
    if (normalized && normalized !== 'auto') {
      pageLang = normalized;
    }
  }
  if (!pageLang && pageSampleText.trim().length >= 16) {
    pageLang = heuristicDetectLanguage(pageSampleText);
  }

  if (pageLang && pageLang !== inputLang) {
    return { targetLang: pageLang, matchedPageLang: true };
  }

  return { targetLang: fallback, matchedPageLang: false };
}

/**
 * Produces a settings patch that enables a local model for resident use,
 * expanding `maxResidentModels` if needed so existing enabled models are not evicted.
 */
export function enableLocalModelInSettings(
  settings: Pick<InkTransSettings, 'enabledLocalModels' | 'maxResidentModels' | 'localModelId'>,
  modelId: LocalTranslationModelId,
): Partial<InkTransSettings> {
  const nextSet = new Set<LocalTranslationModelId>(settings.enabledLocalModels);
  nextSet.add(modelId);
  const nextEnabled = Array.from(nextSet);
  const nextMaxResident = Math.min(3, Math.max(settings.maxResidentModels || 1, nextEnabled.length));
  return {
    enabledLocalModels: nextEnabled,
    maxResidentModels: nextMaxResident,
    localModelId: settings.enabledLocalModels.length === 0 ? modelId : settings.localModelId,
  };
}

/**
 * Produces a settings patch that unloads/disables or deletes a local model:
 * removes it from `enabledLocalModels` and gracefully falls back any global or
 * per-scene routing that pointed to it so it won't be silently re-loaded into VRAM.
 */
export function disableLocalModelInSettings(
  settings: Pick<
    InkTransSettings,
    'enabledLocalModels' | 'engine' | 'sceneEngines' | 'localModelId'
  >,
  modelId: LocalTranslationModelId,
): Partial<InkTransSettings> {
  const remaining = settings.enabledLocalModels.filter((m) => m !== modelId);
  const fallbackEngine: EngineId = remaining[0] ?? 'chrome';
  const nextGlobal: EngineId = settings.engine === modelId ? fallbackEngine : settings.engine;

  const nextScenes = { ...settings.sceneEngines };
  for (const scene of Object.keys(nextScenes) as TranslateScene[]) {
    if (nextScenes[scene] === modelId) {
      nextScenes[scene] = 'inherit';
    }
  }

  return {
    enabledLocalModels: remaining,
    engine: nextGlobal,
    sceneEngines: nextScenes,
    localModelId: remaining[0] ?? 'hy-mt-1.8b',
  };
}
