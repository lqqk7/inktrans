import type {
  AllModelsStatus,
  ChromeEngineStatus,
  EngineId,
  GlossaryEntry,
  HistoryItem,
  InkTransSettings,
  KokoroStatus,
  LocalOpenAiConfig,
  LocalTranslationModelId,
  ModelMirrorId,
  ModelStatus,
  TranslateRequest,
  TranslateResult,
  VocabItem,
} from './types.js';

export type PageModelProgress = {
  type: 'PAGE_MODEL_PROGRESS';
  requestId: string;
  stage: 'loading' | 'downloading' | 'retrying' | 'translating';
};

export type TranslationFailure = {
  ok: false;
  error: string;
  modelFailure?: 'load' | 'inference' | 'worker';
  retried?: boolean;
};

// Error 的自定义字段无法可靠地跨 Worker 和扩展消息传递。只对明确的模型故障重试。
export class ModelExecutionError extends Error {
  constructor(
    message: string,
    readonly modelFailure: NonNullable<TranslationFailure['modelFailure']>,
    readonly retried = false,
  ) {
    super(message);
  }
}

export function translationFailure(err: unknown): TranslationFailure {
  const error = err instanceof Error ? err.message : String(err);
  if (err instanceof ModelExecutionError) {
    return { ok: false, error, modelFailure: err.modelFailure, retried: err.retried };
  }
  return { ok: false, error };
}

export function responseError(resp: TranslationFailure): Error {
  const message = resp.error || 'Unknown error';
  return resp.modelFailure
    ? new ModelExecutionError(message, resp.modelFailure, resp.retried)
    : new Error(message);
}

export type RuntimeMessage =
  | PageModelProgress
  | { type: 'PAGE_TRANSLATE_ABORT'; requestId: string }
  | { type: 'GET_STATE' }
  | { type: 'UPDATE_SETTINGS'; patch: Partial<InkTransSettings> }
  // 内容脚本可用的窄接口：在后台对单个域名做读改写，content 只能改当前页面所在域名
  | {
      type: 'SET_DOMAIN_POLICY';
      domain: string;
      translate?: 'always' | 'never' | 'default';
      selectionDisabled?: boolean;
    }
  | { type: 'TRANSLATE'; payload: TranslateRequest }
  | { type: 'DETECT_LANGUAGE'; text: string }
  | { type: 'MODEL_GET_STATUS'; localModelId?: LocalTranslationModelId }
  | { type: 'MODEL_GET_ALL_STATUS' }
  | {
      type: 'MODEL_PREPARE';
      localModelId?: LocalTranslationModelId;
      mirror?: ModelMirrorId;
      dtype?: InkTransSettings['modelDtype'];
    }
  | { type: 'MODEL_UNLOAD'; localModelId?: LocalTranslationModelId }
  | { type: 'MODEL_CLEAR_CACHE'; localModelId?: LocalTranslationModelId }
  | { type: 'KOKORO_GET_STATUS' }
  | { type: 'KOKORO_PREPARE'; mirror?: ModelMirrorId; voice?: string }
  | { type: 'KOKORO_SPEAK'; text: string; voice?: string; speed?: number }
  | { type: 'KOKORO_STOP' }
  | { type: 'KOKORO_UNLOAD' }
  | { type: 'KOKORO_CLEAR_CACHE' }
  | { type: 'GET_GLOSSARY' }
  // 整表替换，仅用于导入等场景；日常增删改用下面的单条消息，避免覆盖其他页面的改动
  | { type: 'SAVE_GLOSSARY'; entries: GlossaryEntry[] }
  | { type: 'GLOSSARY_UPSERT'; entry: GlossaryEntry }
  | { type: 'GLOSSARY_DELETE'; id: string }
  | { type: 'GET_HISTORY' }
  | { type: 'CLEAR_HISTORY' }
  | { type: 'GET_VOCAB' }
  | { type: 'VOCAB_ADD'; item: Omit<VocabItem, 'id' | 'createdAt'> & { id?: string; createdAt?: number } }
  | { type: 'VOCAB_DELETE'; id: string }
  | { type: 'SAVE_VOCAB'; items: VocabItem[] }
  | { type: 'CLEAR_VOCAB' }
  | { type: 'LOCAL_OPENAI_LIST_MODELS'; config?: Pick<LocalOpenAiConfig, 'baseUrl' | 'apiKey'> }
  | {
      type: 'IMPORT_BACKUP';
      rawJson: string;
      mode: 'replace' | 'merge';
    }
  | { type: 'OPEN_OPTIONS_PAGE'; section?: string }
  | { type: 'OPEN_PDF_READER' }
  | { type: 'TOGGLE_FLOATING_PANEL'; tabId?: number }
  | { type: 'TOGGLE_PAGE_TRANSLATE'; tabId?: number }
  | { type: 'GET_PAGE_TRANSLATE_STATE'; tabId?: number }
  | { type: 'EXPORT_PAGE_SUBTITLES'; format: 'srt' | 'md'; tabId?: number }
  | { type: 'BROADCAST_SETTINGS'; settings: InkTransSettings }
  | { type: 'MODEL_STATUS_EVENT'; status: ModelStatus; allModels?: AllModelsStatus }
  | { type: 'KOKORO_STATUS_EVENT'; status: KokoroStatus }
  // Internal SW <-> Offscreen messages
  | {
      type: 'OFFSCREEN_TRANSLATE';
      target: 'offscreen';
      payload: TranslateRequest & {
        engine: EngineId;
        glossary: GlossaryEntry[];
        mirror: ModelMirrorId;
        modelDtype: InkTransSettings['modelDtype'];
        maxResidentModels: number;
        autoUnloadMinutes: number;
      };
    }
  | { type: 'OFFSCREEN_DETECT_LANGUAGE'; target: 'offscreen'; text: string }
  | { type: 'OFFSCREEN_CHROME_STATUS'; target: 'offscreen'; sourceLang: string; targetLang: string }
  | {
      type: 'OFFSCREEN_MODEL_GET_ALL_STATUS';
      target: 'offscreen';
      mirror: ModelMirrorId;
      modelDtype: InkTransSettings['modelDtype'];
    }
  | {
      type: 'OFFSCREEN_MODEL_PREPARE';
      target: 'offscreen';
      localModelId: LocalTranslationModelId;
      mirror: ModelMirrorId;
      modelDtype: InkTransSettings['modelDtype'];
      maxResidentModels: number;
      autoUnloadMinutes: number;
      // 仅在当前镜像下已缓存时加载，绝不触发下载（启动恢复用）
      onlyIfCached?: boolean;
    }
  | {
      type: 'OFFSCREEN_MODEL_UNLOAD';
      target: 'offscreen';
      localModelId?: LocalTranslationModelId;
    }
  | {
      type: 'OFFSCREEN_MODEL_CLEAR_CACHE';
      target: 'offscreen';
      localModelId: LocalTranslationModelId;
      mirror: ModelMirrorId;
      modelDtype: InkTransSettings['modelDtype'];
    }
  | {
      type: 'OFFSCREEN_KOKORO_STATUS';
      target: 'offscreen';
      mirror: ModelMirrorId;
      voice: string;
    }
  | {
      type: 'OFFSCREEN_KOKORO_PREPARE';
      target: 'offscreen';
      mirror: ModelMirrorId;
      voice: string;
      onlyIfCached?: boolean;
    }
  | {
      type: 'OFFSCREEN_KOKORO_SPEAK';
      target: 'offscreen';
      text: string;
      mirror: ModelMirrorId;
      voice: string;
      speed: number;
    }
  | { type: 'OFFSCREEN_KOKORO_STOP'; target: 'offscreen' }
  | { type: 'OFFSCREEN_KOKORO_UNLOAD'; target: 'offscreen' }
  | {
      type: 'OFFSCREEN_KOKORO_CLEAR_CACHE';
      target: 'offscreen';
      mirror: ModelMirrorId;
      voice: string;
    }
  | { type: 'OFFSCREEN_STREAM_CHUNK'; requestId: string; chunk: string; accumulated: string }
  | { type: 'OFFSCREEN_STREAM_DONE'; requestId: string; result: TranslateResult }
  | { type: 'OFFSCREEN_STREAM_ERROR'; requestId: string; error: string }
  | { type: 'OFFSCREEN_ABORT'; target: 'offscreen'; requestId: string };

export interface AppStateResponse {
  settings: InkTransSettings;
  chromeStatus: ChromeEngineStatus;
  modelStatus: ModelStatus;
  allModelsStatus: AllModelsStatus;
  kokoroStatus: KokoroStatus;
  glossary: GlossaryEntry[];
  history: HistoryItem[];
  vocab: VocabItem[];
}

export type StreamPortClientMessage =
  | { type: 'STREAM_TRANSLATE'; payload: TranslateRequest }
  | { type: 'STREAM_ABORT'; requestId: string };

export type StreamPortServerMessage =
  | { type: 'STREAM_CHUNK'; requestId: string; chunk: string; accumulated: string }
  | { type: 'STREAM_DONE'; requestId: string; result: TranslateResult }
  | { type: 'STREAM_ERROR'; requestId: string; error: string }
  | { type: 'MODEL_STATUS_EVENT'; status: ModelStatus; allModels?: AllModelsStatus }
  | { type: 'KOKORO_STATUS_EVENT'; status: KokoroStatus };
