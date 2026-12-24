import { isLocalModelId, normalizeEngineId } from './models.js';
import type {
  GlossaryEntry,
  HistoryItem,
  InkTransSettings,
  LocalOpenAiConfig,
  LocalTranslationModelId,
  ModelMirrorId,
  SceneEngineOption,
  TranslateScene,
  TranslationStyle,
  VocabItem,
} from './types.js';

export const HY_MT_MODEL_ID = 'onnx-community/HY-MT1.5-1.8B-ONNX';

export const MODEL_MIRRORS: Record<ModelMirrorId, { label: string; host: string }> = {
  huggingface: {
    label: 'Hugging Face (Official)',
    host: 'https://huggingface.co/',
  },
  'hf-mirror': {
    label: 'HF Mirror (中国大陆加速)',
    host: 'https://hf-mirror.com/',
  },
};

/**
 * transformers.js 浏览器缓存键为镜像完整 URL：`{remoteHost}/{repoId}/resolve/main/{file}`。
 * 判断“已缓存”必须按当前镜像前缀匹配，否则切换镜像后会误判已下载。
 */
export function buildModelCachePrefix(mirror: ModelMirrorId, repoId: string): string {
  const host = MODEL_MIRRORS[mirror]?.host ?? MODEL_MIRRORS.huggingface.host;
  return `${host.replace(/\/+$/, '')}/${repoId}/resolve/main/`;
}

export const STORAGE_KEYS = {
  SETTINGS: 'inktrans_settings',
  GLOSSARY: 'inktrans_glossary',
  HISTORY: 'inktrans_history',
  VOCAB: 'inktrans_vocab',
} as const;

export const DEFAULT_LOCAL_OPENAI: LocalOpenAiConfig = {
  enabled: false,
  baseUrl: 'http://127.0.0.1:11434/v1',
  model: '',
  apiKey: '',
};

export const DEFAULT_SETTINGS: InkTransSettings = {
  engine: 'chrome',
  sceneEngines: {
    page: 'chrome',
    selection: 'inherit',
    input: 'inherit',
    subtitle: 'inherit',
    panel: 'inherit',
  },
  // 默认不启用任何本地模型，避免回退或对比时静默触发 GB 级下载
  enabledLocalModels: [],
  maxResidentModels: 2,
  sourceLang: 'auto',
  targetLang: 'zh',
  inputTargetLang: 'en',
  inputAutoPageLang: true,
  bilingualStyle: 'subtle',
  bilingualPosition: 'after',
  bilingualBlurMode: false,
  translationStyle: 'general',
  usePageContext: true,
  localOpenAi: { ...DEFAULT_LOCAL_OPENAI },
  translatePageTitle: true,
  siteAutoContinueEnabled: true,
  hoverTranslateEnabled: true,
  hoverTriggerKey: 'Alt',
  floatingDockEnabled: true,
  selectionPopupEnabled: true,
  inputTranslateEnabled: true,
  inputTriggerTripleSpace: true,
  subtitleEnabled: true,
  subtitleDisplayMode: 'bilingual',
  subtitleFontSize: 'md',
  modelMirror: 'huggingface',
  localModelId: 'hy-mt-1.8b',
  modelDtype: 'auto',
  autoUnloadMinutes: 0,
  autoRestoreOnStartup: true,
  ttsEngine: 'kokoro',
  kokoroVoice: 'af_heart',
  ttsSpeed: 1.0,
  uiLocale: 'auto',
  alwaysTranslateDomains: [],
  neverTranslateDomains: [],
  selectionDisabledDomains: [],
  disabledDomains: [],
};

export const MAX_HISTORY_ITEMS = 200;
export const MAX_VOCAB_ITEMS = 2000;

const VALID_STYLES = new Set<TranslationStyle>(['general', 'tech', 'academic', 'social']);

function normalizeSceneOption(
  raw: string | undefined,
  fallbackLocal: LocalTranslationModelId,
): SceneEngineOption {
  if (!raw || raw === 'inherit') return 'inherit';
  return normalizeEngineId(raw, fallbackLocal);
}

export function mergeSettings(
  partial: Partial<InkTransSettings> | undefined,
): InkTransSettings {
  const fallbackLocal: LocalTranslationModelId = isLocalModelId(partial?.localModelId)
    ? partial.localModelId
    : DEFAULT_SETTINGS.localModelId;

  const rawScene: Partial<Record<TranslateScene, string>> = partial?.sceneEngines ?? {};
  const scenes: TranslateScene[] = ['page', 'selection', 'input', 'subtitle', 'panel'];
  const normalizedScenes = { ...DEFAULT_SETTINGS.sceneEngines };
  for (const s of scenes) {
    if (rawScene[s] !== undefined) {
      normalizedScenes[s] = normalizeSceneOption(rawScene[s], fallbackLocal);
    }
  }

  const rawEnabled = Array.isArray(partial?.enabledLocalModels)
    ? partial.enabledLocalModels.filter((m): m is LocalTranslationModelId => isLocalModelId(m))
    : DEFAULT_SETTINGS.enabledLocalModels;

  const mergedEngine =
    partial?.engine !== undefined
      ? normalizeEngineId(partial.engine, fallbackLocal)
      : DEFAULT_SETTINGS.engine;

  // Ensure any enabled local model used as global/scene default stays enabled
  const enabledSet = new Set<LocalTranslationModelId>(rawEnabled);
  if (isLocalModelId(mergedEngine)) enabledSet.add(mergedEngine);
  for (const s of scenes) {
    const val = normalizedScenes[s];
    if (val !== 'inherit' && isLocalModelId(val)) enabledSet.add(val);
  }

  const mergedLocalOpenAi: LocalOpenAiConfig = {
    enabled: Boolean(partial?.localOpenAi?.enabled),
    baseUrl:
      typeof partial?.localOpenAi?.baseUrl === 'string' && partial.localOpenAi.baseUrl.trim()
        ? partial.localOpenAi.baseUrl.trim()
        : DEFAULT_LOCAL_OPENAI.baseUrl,
    model:
      typeof partial?.localOpenAi?.model === 'string'
        ? partial.localOpenAi.model.trim()
        : DEFAULT_LOCAL_OPENAI.model,
    apiKey:
      typeof partial?.localOpenAi?.apiKey === 'string'
        ? partial.localOpenAi.apiKey.trim()
        : '',
  };

  const mergedStyle: TranslationStyle = VALID_STYLES.has(
    partial?.translationStyle as TranslationStyle,
  )
    ? (partial!.translationStyle as TranslationStyle)
    : DEFAULT_SETTINGS.translationStyle;

  return {
    ...DEFAULT_SETTINGS,
    ...partial,
    engine: mergedEngine,
    localModelId: fallbackLocal,
    enabledLocalModels: Array.from(enabledSet),
    maxResidentModels: Math.min(3, Math.max(1, Number(partial?.maxResidentModels ?? DEFAULT_SETTINGS.maxResidentModels))),
    sceneEngines: normalizedScenes,
    bilingualBlurMode: Boolean(partial?.bilingualBlurMode ?? DEFAULT_SETTINGS.bilingualBlurMode),
    translationStyle: mergedStyle,
    usePageContext: partial?.usePageContext !== false,
    localOpenAi: mergedLocalOpenAi,
  };
}

export async function getSettings(): Promise<InkTransSettings> {
  const data = await chrome.storage.local.get(STORAGE_KEYS.SETTINGS);
  return mergeSettings(data[STORAGE_KEYS.SETTINGS] as Partial<InkTransSettings> | undefined);
}

// 设置与历史均为读改写，模块内串行化，避免并发写入互相覆盖
let writeChain: Promise<unknown> = Promise.resolve();

function serializeWrite<T>(fn: () => Promise<T>): Promise<T> {
  const next = writeChain.catch(() => {}).then(fn);
  writeChain = next.catch(() => {});
  return next;
}

/** 在写锁内基于最新设置计算补丁并保存。 */
export function updateSettings(
  mutate: (current: InkTransSettings) => Partial<InkTransSettings>,
): Promise<InkTransSettings> {
  return serializeWrite(async () => {
    const current = await getSettings();
    const patch = mutate(current);
    const next = mergeSettings({
      ...current,
      ...patch,
      sceneEngines: {
        ...current.sceneEngines,
        ...(patch.sceneEngines ?? {}),
      },
      localOpenAi: {
        ...current.localOpenAi,
        ...(patch.localOpenAi ?? {}),
      },
    });
    await chrome.storage.local.set({ [STORAGE_KEYS.SETTINGS]: next });
    return next;
  });
}

export function saveSettings(patch: Partial<InkTransSettings>): Promise<InkTransSettings> {
  return updateSettings(() => patch);
}

export async function getGlossary(): Promise<GlossaryEntry[]> {
  const data = await chrome.storage.local.get(STORAGE_KEYS.GLOSSARY);
  const raw = data[STORAGE_KEYS.GLOSSARY];
  return Array.isArray(raw) ? (raw as GlossaryEntry[]) : [];
}

/** 整表替换（导入等场景）；与单条增删共用写锁，避免与并发的读改写交错。 */
export function saveGlossary(entries: GlossaryEntry[]): Promise<GlossaryEntry[]> {
  return serializeWrite(async () => {
    await chrome.storage.local.set({ [STORAGE_KEYS.GLOSSARY]: entries });
    return entries;
  });
}

/** 在写锁内基于最新术语表计算新列表并保存。 */
export function updateGlossary(
  mutate: (current: GlossaryEntry[]) => GlossaryEntry[],
): Promise<GlossaryEntry[]> {
  return serializeWrite(async () => {
    const next = mutate(await getGlossary());
    await chrome.storage.local.set({ [STORAGE_KEYS.GLOSSARY]: next });
    return next;
  });
}

/**
 * 插入或更新单条词条：同 id 原位替换；同原文（忽略大小写）的旧词条被新词条取代；
 * 新 id 的词条置顶。
 */
export function upsertGlossaryEntry(list: GlossaryEntry[], entry: GlossaryEntry): GlossaryEntry[] {
  const key = entry.source.toLowerCase();
  const exists = list.some((g) => g.id === entry.id);
  const next = list.flatMap((g) => {
    if (g.id === entry.id) return [entry];
    return g.source.toLowerCase() === key ? [] : [g];
  });
  return exists ? next : [entry, ...next];
}

export async function getHistory(): Promise<HistoryItem[]> {
  const data = await chrome.storage.local.get(STORAGE_KEYS.HISTORY);
  const raw = data[STORAGE_KEYS.HISTORY];
  return Array.isArray(raw) ? (raw as HistoryItem[]) : [];
}

export function appendHistory(item: HistoryItem): Promise<HistoryItem[]> {
  return serializeWrite(async () => {
    const current = await getHistory();
    const deduped = current.filter(
      (h) =>
        !(
          h.sourceText === item.sourceText &&
          h.targetLang === item.targetLang &&
          h.engine === item.engine
        ),
    );
    const next = [item, ...deduped].slice(0, MAX_HISTORY_ITEMS);
    await chrome.storage.local.set({ [STORAGE_KEYS.HISTORY]: next });
    return next;
  });
}

export function clearHistory(): Promise<void> {
  return serializeWrite(() => chrome.storage.local.set({ [STORAGE_KEYS.HISTORY]: [] }));
}

export async function getVocab(): Promise<VocabItem[]> {
  const data = await chrome.storage.local.get(STORAGE_KEYS.VOCAB);
  const raw = data[STORAGE_KEYS.VOCAB];
  return Array.isArray(raw) ? (raw as VocabItem[]) : [];
}

export function saveVocab(items: VocabItem[]): Promise<VocabItem[]> {
  return serializeWrite(async () => {
    const trimmed = items.slice(0, MAX_VOCAB_ITEMS);
    await chrome.storage.local.set({ [STORAGE_KEYS.VOCAB]: trimmed });
    return trimmed;
  });
}

export function upsertVocabEntry(list: VocabItem[], item: VocabItem): VocabItem[] {
  const key = item.word.trim().toLowerCase();
  const next = list.filter(
    (v) => v.id !== item.id && !(v.word.trim().toLowerCase() === key && v.targetLang === item.targetLang),
  );
  return [item, ...next].slice(0, MAX_VOCAB_ITEMS);
}

export function updateVocab(
  mutate: (current: VocabItem[]) => VocabItem[],
): Promise<VocabItem[]> {
  return serializeWrite(async () => {
    const next = mutate(await getVocab()).slice(0, MAX_VOCAB_ITEMS);
    await chrome.storage.local.set({ [STORAGE_KEYS.VOCAB]: next });
    return next;
  });
}

export function clearVocab(): Promise<void> {
  return serializeWrite(() => chrome.storage.local.set({ [STORAGE_KEYS.VOCAB]: [] }));
}
