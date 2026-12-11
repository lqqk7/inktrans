import type { EngineId, LocalTranslationModelId } from './types.js';

export interface LocalModelSpec {
  id: LocalTranslationModelId;
  repoId: string;
  labelZh: string;
  shortLabel: string;
  tierTag: string;
  descriptionZh: string;
  sizeQ4f16Label: string;
  sizeQ4Label: string;
  vramRequirement: string;
  deviceAdvice: string;
  speedProfile: string;
  bestScenes: readonly string[];
  languagesNote: string;
  cacheMarkerQ4f16: string;
  cacheMarkerQ4: string;
  supportsGlossary: boolean;
}

export const CHROME_BUILTIN_SPEC = {
  id: 'chrome' as const,
  labelZh: 'Chrome 原生端侧翻译',
  shortLabel: 'Chrome 原生',
  tierTag: '零下载 · 极速',
  sizeLabel: '0 MB（由浏览器按语言对按需管理几十 MB）',
  vramRequirement: '极低（CPU 即可运行）',
  deviceAdvice: '任意桌面电脑（Chrome ≥ 138），8GB 核显轻薄本零压力',
  speedProfile: '极速（~8–20 ms/句）',
  bestScenes: ['整页极速双语浏览', '快语速实时字幕', '低配本主力'],
  descriptionZh: '谷歌浏览器内置端侧神经机翻，装上即用零等待；缺点是对网络俚语、技术缩写和长难句偏直白。',
};

export const LOCAL_TRANSLATION_MODELS: readonly LocalModelSpec[] = [
  {
    id: 'qwen3-0.6b',
    repoId: 'onnx-community/Qwen3-0.6B-ONNX',
    labelZh: 'Qwen3 0.6B',
    shortLabel: 'Qwen3 0.6B',
    tierTag: '轻量 · 低配友好',
    descriptionZh: '超轻量通用多语小模型（自动关闭思考输出），在老电脑和轻薄本上也能流畅跑本地大模型。',
    sizeQ4f16Label: '543 MB (q4f16)',
    sizeQ4Label: '877 MB (q4)',
    vramRequirement: '约 1.0–1.5 GB 显存/统一内存',
    deviceAdvice: '8GB–16GB 内存笔记本、核显或入门 Apple Silicon（M1 起）',
    speedProfile: '极快（~120+ tok/s）',
    bestScenes: ['低配电脑整页离线翻译', '快速划词', '轻量输入框翻译'],
    languagesNote: '中/英/日/韩及常见多语',
    cacheMarkerQ4f16: 'model_q4f16.onnx',
    cacheMarkerQ4: 'model_q4.onnx',
    supportsGlossary: true,
  },
  {
    id: 'hy-mt-1.8b',
    repoId: 'onnx-community/HY-MT1.5-1.8B-ONNX',
    labelZh: '腾讯混元 HY-MT1.5 1.8B',
    shortLabel: '混元 1.8B',
    tierTag: '均衡主力 · 推荐',
    descriptionZh: '专职翻译微调模型，懂中文语感、X/Reddit 梗与技术缩写，原生支持术语表精准干预。',
    sizeQ4f16Label: '1.14 GB (q4f16)',
    sizeQ4Label: '1.31 GB (q4)',
    vramRequirement: '约 2.2–3.0 GB 显存/统一内存',
    deviceAdvice: '16GB+ Apple Silicon（M1/M2/M3/M4/M5）或 4GB+ 独立显卡',
    speedProfile: '快（M5 Pro 实测 63–98 tok/s，~300ms/句）',
    bestScenes: ['中英划词与悬停精翻', '输入框发帖回复', '视频预翻字幕', '专业术语文档'],
    languagesNote: '33 种主流语言 + 5 种方言',
    cacheMarkerQ4f16: 'model_q4f16.onnx_data',
    cacheMarkerQ4: 'model_q4.onnx_data',
    supportsGlossary: true,
  },
  {
    id: 'translategemma-4b',
    repoId: 'onnx-community/translategemma-text-4b-it-ONNX',
    labelZh: 'Google TranslateGemma 4B',
    shortLabel: 'TranslateGemma 4B',
    tierTag: '旗舰 · 质量天花板',
    descriptionZh: 'Google 专职翻译大模型，覆盖 100+ 语种，复杂长难句与欧洲/小语种准确度拉满。',
    sizeQ4f16Label: '2.53 GB (q4f16)',
    sizeQ4Label: '2.88 GB (q4)',
    vramRequirement: '约 4.5–5.5 GB 显存/统一内存',
    deviceAdvice: '24GB+ Apple Silicon（Pro/Max）或 8GB+ 独立显卡（RTX 3060/4060+）',
    speedProfile: '中快（约 25–45 tok/s，适合精读不适合整页猛刷）',
    bestScenes: ['学术论文 / 技术长文精读', '浮窗长文对照', '小语种与欧洲语种精翻'],
    languagesNote: '100+ 全球语言（含欧洲与冷门语种）',
    cacheMarkerQ4f16: 'model_q4f16.onnx_data_1',
    cacheMarkerQ4: 'model_q4.onnx_data_1',
    supportsGlossary: false,
  },
] as const;

export const LOCAL_MODEL_MAP = new Map<LocalTranslationModelId, LocalModelSpec>(
  LOCAL_TRANSLATION_MODELS.map((m) => [m.id, m]),
);

export function isLocalModelId(id: string | undefined | null): id is LocalTranslationModelId {
  return id === 'qwen3-0.6b' || id === 'hy-mt-1.8b' || id === 'translategemma-4b';
}

/**
 * Normalizes legacy engine IDs (v0.1–v0.3 stored `'hy-mt'`) into concrete EngineId.
 */
export function normalizeEngineId(
  raw: string | undefined | null,
  fallbackLocal: LocalTranslationModelId = 'hy-mt-1.8b',
): EngineId {
  if (raw === 'chrome') return 'chrome';
  if (raw === 'hy-mt') return fallbackLocal;
  if (isLocalModelId(raw)) return raw;
  return 'chrome';
}

export function getLocalModelSpec(id: LocalTranslationModelId | undefined): LocalModelSpec {
  return LOCAL_MODEL_MAP.get(id ?? 'hy-mt-1.8b') ?? LOCAL_TRANSLATION_MODELS[1];
}

export function getEngineDisplayName(engine: EngineId): string {
  if (engine === 'chrome') return CHROME_BUILTIN_SPEC.shortLabel;
  return getLocalModelSpec(engine).shortLabel;
}

export const KOKORO_MODEL_ID = 'onnx-community/Kokoro-82M-v1.0-ONNX';

export interface KokoroVoiceOption {
  id: string;
  label: string;
  accent: 'us' | 'gb';
  gender: 'female' | 'male';
  grade: string;
}

export const KOKORO_VOICES: readonly KokoroVoiceOption[] = [
  { id: 'af_heart', label: 'Heart（美音女声 · A 级推荐）', accent: 'us', gender: 'female', grade: 'A' },
  { id: 'af_bella', label: 'Bella（美音女声 · A- 自然温暖）', accent: 'us', gender: 'female', grade: 'A-' },
  { id: 'af_nicole', label: 'Nicole（美音女声 · 播客质感）', accent: 'us', gender: 'female', grade: 'B-' },
  { id: 'af_sarah', label: 'Sarah（美音女声 · 清晰干练）', accent: 'us', gender: 'female', grade: 'C+' },
  { id: 'am_michael', label: 'Michael（美音男声 · 沉稳）', accent: 'us', gender: 'male', grade: 'C+' },
  { id: 'am_fenrir', label: 'Fenrir（美音男声 · 磁性）', accent: 'us', gender: 'male', grade: 'C+' },
  { id: 'am_puck', label: 'Puck（美音男声 · 轻快）', accent: 'us', gender: 'male', grade: 'C+' },
  { id: 'bf_emma', label: 'Emma（英音女声 · B- 优雅）', accent: 'gb', gender: 'female', grade: 'B-' },
  { id: 'bm_george', label: 'George（英音男声 · 播音）', accent: 'gb', gender: 'male', grade: 'C' },
  { id: 'bm_fable', label: 'Fable（英音男声 · 叙事）', accent: 'gb', gender: 'male', grade: 'C' },
] as const;
