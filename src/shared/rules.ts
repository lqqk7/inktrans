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

/**
 * 规范化域名规则或主机名：借助 URL 解析去协议/端口/路径/查询串，IDN 转 punycode，
 * 去末尾点并小写。支持 `*.example.com` 通配（保留前缀）。无法解析时返回空串。
 */
export function normalizeDomain(raw: string): string {
  let input = raw.trim().toLowerCase();
  let wildcard = false;
  if (input.startsWith('*.')) {
    wildcard = true;
    input = input.slice(2);
  }
  if (!input) return '';
  let host: string;
  try {
    const withScheme = /^[a-z][a-z0-9+.-]*:\/\//.test(input) ? input : `http://${input}`;
    host = new URL(withScheme).hostname.replace(/\.+$/, '');
  } catch {
    return '';
  }
  // 只接受常规主机名或 IPv6 字面量，空标签视为非法
  const valid = /^[a-z0-9_-]+(\.[a-z0-9_-]+)*$/.test(host) || /^\[[0-9a-f:.]+\]$/.test(host);
  if (!valid) return '';
  return wildcard ? `*.${host}` : host;
}

/**
 * 规则匹配：`example.com` 匹配自身及全部子域；`*.example.com` 仅匹配子域；
 * 兼容旧版：`www.example.com` 额外匹配裸域 `example.com`，但不会误伤兄弟子域。
 */
export function domainMatchesPattern(hostname: string, pattern: string): boolean {
  const host = normalizeDomain(hostname);
  const pat = normalizeDomain(pattern);
  if (!host || !pat || host.startsWith('*.')) return false;
  if (pat.startsWith('*.')) return host.endsWith(pat.slice(1));
  if (host === pat || host.endsWith(`.${pat}`)) return true;
  return pat.startsWith('www.') && host === pat.slice(4);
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
  cachedModelIds?: Iterable<LocalTranslationModelId>,
): Partial<InkTransSettings> {
  const remaining = settings.enabledLocalModels.filter((m) => m !== modelId);
  // 回退只选仍启用且已缓存的模型，避免触发未下载模型的下载；拿不到缓存信息时回退 Chrome
  const cached = new Set(cachedModelIds ?? []);
  const cachedFallback = remaining.find((m) => cached.has(m));
  const patch: Partial<InkTransSettings> = { enabledLocalModels: remaining };

  if (settings.engine === modelId) {
    patch.engine = cachedFallback ?? 'chrome';
  }

  // 只有指向被禁用模型的场景才改回跟随全局
  if (Object.values(settings.sceneEngines).includes(modelId)) {
    const nextScenes = { ...settings.sceneEngines };
    for (const scene of Object.keys(nextScenes) as TranslateScene[]) {
      if (nextScenes[scene] === modelId) {
        nextScenes[scene] = 'inherit';
      }
    }
    patch.sceneEngines = nextScenes;
  }

  // 无已缓存替代时保留原值，不改指向未下载的模型
  if (settings.localModelId === modelId && cachedFallback) {
    patch.localModelId = cachedFallback;
  }

  return patch;
}
