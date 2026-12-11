import { isLocalModelId, normalizeEngineId } from './models.js';
import type {
  GlossaryEntry,
  HistoryItem,
  InkTransSettings,
  LocalTranslationModelId,
  ModelMirrorId,
  SceneEngineOption,
  TranslateScene,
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

export const STORAGE_KEYS = {
  SETTINGS: 'inktrans_settings',
  GLOSSARY: 'inktrans_glossary',
  HISTORY: 'inktrans_history',
} as const;

export const DEFAULT_SETTINGS: InkTransSettings = {
  engine: 'chrome',
  sceneEngines: {
    page: 'chrome',
    selection: 'inherit',
    input: 'inherit',
    subtitle: 'inherit',
    panel: 'inherit',
  },
  enabledLocalModels: ['hy-mt-1.8b'],
  maxResidentModels: 2,
  sourceLang: 'auto',
  targetLang: 'zh',
  inputTargetLang: 'en',
  inputAutoPageLang: true,
  bilingualStyle: 'subtle',
  bilingualPosition: 'after',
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

  return {
    ...DEFAULT_SETTINGS,
    ...partial,
    engine: mergedEngine,
    localModelId: fallbackLocal,
    enabledLocalModels: Array.from(enabledSet),
    maxResidentModels: Math.min(3, Math.max(1, Number(partial?.maxResidentModels ?? DEFAULT_SETTINGS.maxResidentModels))),
    sceneEngines: normalizedScenes,
  };
}

export async function getSettings(): Promise<InkTransSettings> {
  const data = await chrome.storage.local.get(STORAGE_KEYS.SETTINGS);
  return mergeSettings(data[STORAGE_KEYS.SETTINGS] as Partial<InkTransSettings> | undefined);
}

export async function saveSettings(
  patch: Partial<InkTransSettings>,
): Promise<InkTransSettings> {
  const current = await getSettings();
  const next = mergeSettings({
    ...current,
    ...patch,
    sceneEngines: {
      ...current.sceneEngines,
      ...(patch.sceneEngines ?? {}),
    },
  });
  await chrome.storage.local.set({ [STORAGE_KEYS.SETTINGS]: next });
  return next;
}

export async function getGlossary(): Promise<GlossaryEntry[]> {
  const data = await chrome.storage.local.get(STORAGE_KEYS.GLOSSARY);
  const raw = data[STORAGE_KEYS.GLOSSARY];
  return Array.isArray(raw) ? (raw as GlossaryEntry[]) : [];
}

export async function saveGlossary(entries: GlossaryEntry[]): Promise<GlossaryEntry[]> {
  await chrome.storage.local.set({ [STORAGE_KEYS.GLOSSARY]: entries });
  return entries;
}

export async function getHistory(): Promise<HistoryItem[]> {
  const data = await chrome.storage.local.get(STORAGE_KEYS.HISTORY);
  const raw = data[STORAGE_KEYS.HISTORY];
  return Array.isArray(raw) ? (raw as HistoryItem[]) : [];
}

export async function appendHistory(item: HistoryItem): Promise<HistoryItem[]> {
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
}

export async function clearHistory(): Promise<void> {
  await chrome.storage.local.set({ [STORAGE_KEYS.HISTORY]: [] });
}
