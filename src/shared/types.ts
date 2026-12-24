export type LocalTranslationModelId = 'qwen3-0.6b' | 'hy-mt-1.8b' | 'translategemma-4b';

export type EngineId = 'chrome' | LocalTranslationModelId | 'local-openai';

export type SceneEngineOption = 'inherit' | EngineId;

export type TranslationStyle = 'general' | 'tech' | 'academic' | 'social';

export interface LocalOpenAiConfig {
  enabled: boolean;
  baseUrl: string; // Strictly loopback only: http://127.0.0.1, http://localhost, http://[::1]
  model: string;
  apiKey?: string;
}

export interface VocabItem {
  id: string;
  word: string;
  translation: string;
  context: string;
  sourceLang: string;
  targetLang: string;
  pageTitle: string;
  pageUrl: string;
  createdAt: number;
}

export type TtsEngineId = 'kokoro' | 'system';

export type ModelMirrorId = 'huggingface' | 'hf-mirror';

export type ModelDtype = 'auto' | 'q4f16' | 'q4';

export type BilingualStyle = 'subtle' | 'underline' | 'card' | 'replace';

export type BilingualPosition = 'after' | 'before';

export type HoverTriggerKey = 'Alt' | 'Control' | 'Shift' | 'Meta';

export type SubtitleDisplayMode = 'bilingual' | 'target-only';

export type SubtitleFontSize = 'sm' | 'md' | 'lg';

export type UILocale = 'auto' | 'zh' | 'en';

export interface GlossaryEntry {
  id: string;
  source: string;
  target: string;
  caseSensitive?: boolean;
}

export interface HistoryItem {
  id: string;
  sourceText: string;
  translatedText: string;
  sourceLang: string;
  targetLang: string;
  engine: EngineId;
  scene: TranslateScene;
  durationMs: number;
  createdAt: number;
}

export type TranslateScene = 'page' | 'selection' | 'input' | 'panel' | 'subtitle';

export interface InkTransSettings {
  engine: EngineId;
  sceneEngines: Record<TranslateScene, SceneEngineOption>;
  enabledLocalModels: LocalTranslationModelId[];
  maxResidentModels: number; // 1, 2, or 3 simultaneous GPU-resident local models
  sourceLang: string;
  targetLang: string;
  inputTargetLang: string;
  inputAutoPageLang: boolean;
  bilingualStyle: BilingualStyle;
  bilingualPosition: BilingualPosition;
  bilingualBlurMode: boolean;
  translationStyle: TranslationStyle;
  usePageContext: boolean;
  localOpenAi: LocalOpenAiConfig;
  translatePageTitle: boolean;
  siteAutoContinueEnabled: boolean;
  hoverTranslateEnabled: boolean;
  hoverTriggerKey: HoverTriggerKey;
  floatingDockEnabled: boolean;
  selectionPopupEnabled: boolean;
  inputTranslateEnabled: boolean;
  inputTriggerTripleSpace: boolean;
  subtitleEnabled: boolean;
  subtitleDisplayMode: SubtitleDisplayMode;
  subtitleFontSize: SubtitleFontSize;
  modelMirror: ModelMirrorId;
  localModelId: LocalTranslationModelId; // legacy compat mirror of primary local model
  modelDtype: ModelDtype;
  autoUnloadMinutes: number;
  autoRestoreOnStartup: boolean;
  ttsEngine: TtsEngineId;
  kokoroVoice: string;
  ttsSpeed: number;
  uiLocale: UILocale;
  alwaysTranslateDomains: string[];
  neverTranslateDomains: string[];
  selectionDisabledDomains: string[];
  disabledDomains: string[];
}

export interface TranslateRequest {
  requestId: string;
  text: string;
  sourceLang: string;
  targetLang: string;
  engine?: EngineId;
  scene: TranslateScene;
  stream?: boolean;
  saveHistory?: boolean;
  useGlossary?: boolean;
  contextHint?: string;
  style?: TranslationStyle;
}

export interface TranslateResult {
  requestId: string;
  translatedText: string;
  detectedSourceLang: string;
  targetLang: string;
  engine: EngineId;
  durationMs: number;
  tokensGenerated?: number;
  tokensPerSec?: number;
  cached?: boolean;
  // 推理被中断（用户取消或模型被卸载）时为 true，译文不完整，不得写入缓存或历史
  aborted?: boolean;
}

export type ModelLifecycleState =
  | 'idle'
  | 'checking'
  | 'downloading'
  | 'loading'
  | 'ready'
  | 'error';

export interface ModelStatus {
  state: ModelLifecycleState;
  localModelId: LocalTranslationModelId;
  modelId: string;
  mirror: ModelMirrorId;
  dtype: 'q4f16' | 'q4' | null;
  progress: number;
  loadedBytes: number;
  totalBytes: number;
  currentFile: string;
  cached: boolean;
  webgpuSupported: boolean;
  fp16Supported: boolean;
  gpuName: string;
  error?: string;
  lastUsedAt?: number;
  // 当前镜像下未缓存、但另一镜像下已有缓存（切换镜像后需重新下载）
  otherMirrorCached?: boolean;
}

export interface AllModelsStatus {
  webgpuSupported: boolean;
  fp16Supported: boolean;
  gpuName: string;
  loadedModelIds: LocalTranslationModelId[];
  models: Record<LocalTranslationModelId, ModelStatus>;
}

export interface KokoroStatus {
  state: ModelLifecycleState;
  modelId: string;
  mirror: ModelMirrorId;
  voice: string;
  progress: number;
  loadedBytes: number;
  totalBytes: number;
  currentFile: string;
  cached: boolean;
  speaking: boolean;
  error?: string;
  // 当前镜像下未缓存、但另一镜像下已有缓存（切换镜像后需重新下载）
  otherMirrorCached?: boolean;
}

export type ChromeApiAvailability =
  | 'available'
  | 'downloadable'
  | 'downloading'
  | 'unavailable'
  | 'unsupported';

export interface ChromeEngineStatus {
  translatorSupported: boolean;
  detectorSupported: boolean;
  samplePairAvailability: ChromeApiAvailability;
}
