import type { ResolvedLocale } from '../shared/i18n';

/**
 * 后台 / offscreen / worker 产生的错误与进度文案以中文为源文本，
 * 由界面在显示时按当前语言转换，生产端无需感知界面语言（offscreen 与 worker 拿不到设置）。
 * 新增此类中文文案时须在此登记，tests/i18n-runtime.test.ts 会扫描源码校验。
 */
const RUNTIME_PATTERNS: Array<[RegExp, string]> = [
  [/Offscreen 推理引擎无响应/g, 'Offscreen inference engine is not responding'],
  [/执行失败/g, 'Operation failed'],
  [/无效词条/g, 'Invalid glossary entry'],
  [/无效生词/g, 'Invalid vocabulary entry'],
  [/备份文件不是有效的 JSON 格式/g, 'Backup file is not valid JSON'],
  [/备份文件内容格式无效/g, 'Invalid backup file format'],
  [/不是墨译 \(InkTrans\) 导出的备份文件/g, 'Not an InkTrans backup file'],
  [/不支持的备份版本: (\S+)/g, 'Unsupported backup schema version: $1'],
  [/请先填写本机模型服务地址（如 http:\/\/127\.0\.0\.1:11434\/v1）/g, 'Please enter a local server URL (e.g. http://127.0.0.1:11434/v1)'],
  [/本机模型服务地址格式无效/g, 'Invalid local server URL'],
  [/仅支持本机 http:\/\/ 回环地址（localhost \/ 127\.0\.0\.1 \/ \[::1\]）/g, 'Only local http:// loopback addresses (localhost / 127.0.0.1 / [::1]) are allowed'],
  [/为保证零云端上传，仅允许连接本机回环地址（127\.0\.0\.1 \/ localhost \/ \[::1\]）/g, 'To guarantee zero cloud uploads, only loopback addresses (127.0.0.1 / localhost / [::1]) are permitted'],
  [/请先在设置中心配置本机模型名称（例如 qwen3:8b）/g, 'Please configure a local model name in Settings (e.g. qwen3:8b)'],
  [/本机服务返回 HTTP (\S+)/g, 'Local server returned HTTP $1'],
  [/连接本机模型服务超时（8 秒），请确认 Ollama \/ LM Studio \/ oMLX 已启动/g, 'Timed out connecting to local server (8s). Make sure Ollama / LM Studio / oMLX is running'],
  [/本机模型服务错误 \(HTTP (\S+)\)/g, 'Local model server error (HTTP $1)'],
  [/无效域名/g, 'Invalid domain'],
  [/无权修改其他网站的设置/g, 'Not allowed to change settings for other sites'],
  [/无权执行该操作/g, 'Not allowed to perform this action'],
  [/翻译已中断/g, 'Translation was interrupted'],
  [/未找到当前活动标签页/g, 'No active tab found'],
  [/翻译请求已取消/g, 'Translation request was cancelled'],
  [/Kokoro 加载已取消/g, 'Kokoro loading was cancelled'],
  [/模型加载已取消/g, 'Model loading was cancelled'],
  [/当前镜像下未找到 Kokoro 本地缓存，已跳过加载/g, 'No local Kokoro cache for the current mirror; loading skipped'],
  [/当前镜像下未找到本地缓存，已跳过加载/g, 'No local cache for the current mirror; loading skipped'],
  [
    /当前设备或浏览器不支持 WebGPU，无法运行本地模型（请检查 Chrome 硬件加速，或继续使用 Chrome 原生翻译）/g,
    'This device or browser does not support WebGPU, so local models cannot run (check Chrome hardware acceleration, or keep using Chrome built-in translation)',
  ],
  [/正在从本地缓存加载 (.+?)\.\.\./g, 'Loading $1 from local cache...'],
  [/准备下载 (.+?)\.\.\./g, 'Preparing to download $1...'],
  [/从本地缓存读取 (\S+)/g, 'Reading $1 from local cache'],
  [/正在下载 (\S+)/g, 'Downloading $1'],
  [/编译 WebGPU Shader\.\.\./g, 'Compiling WebGPU shaders...'],
  [/下载音色 (\S+) 失败 \(HTTP (\S+)\)/g, 'Failed to download voice $1 (HTTP $2)'],
  [/Kokoro 语音模型未就绪/g, 'Kokoro voice model is not ready'],
  [/朗读已取消：语音模型已卸载/g, 'Speech cancelled: the voice model was unloaded'],
  [
    /当前浏览器不支持 Chrome 内置 Translator API（需要桌面版 Chrome 138\+）/g,
    'This browser does not support the Chrome built-in Translator API (desktop Chrome 138+ required)',
  ],
  [/Chrome 内置翻译暂不支持 (\S+) → (\S+) 语言对/g, 'Chrome built-in translation does not support $1 → $2 yet'],
  [
    /首次使用 (\S+) → (\S+) 需下载 Chrome 端侧语言包，请打开墨译浮窗「本地模型」页点击「预热当前语言对语言包」/g,
    'Using $1 → $2 for the first time requires a Chrome on-device language pack. Open the InkTrans panel, go to Local models, and click “Warm up language pack”',
  ],
];

/** 把后台产生的中文错误/进度文案转换为当前界面语言；未登记的文本原样返回。 */
export function localizeRuntimeText(text: string | undefined | null, locale: ResolvedLocale): string {
  if (!text) return '';
  if (locale === 'zh') return text;
  let out = text;
  for (const [re, en] of RUNTIME_PATTERNS) out = out.replace(re, en);
  return out;
}

/** 右键菜单标题（后台按设置语言创建）。 */
export const CONTEXT_MENU_TITLES = {
  'inktrans-toggle-page': {
    zh: '墨译：开启 / 还原当前网页双语对照',
    en: 'InkTrans: Toggle bilingual view of this page',
  },
  'inktrans-translate-selection': {
    zh: '墨译：翻译选中文本',
    en: 'InkTrans: Translate selected text',
  },
  'inktrans-toggle-float': {
    zh: '墨译：打开 / 收起网页翻译浮窗',
    en: 'InkTrans: Open / close the translation panel',
  },
  'inktrans-open-pdf': {
    zh: '墨译：打开本地 PDF 双语阅读器',
    en: 'InkTrans: Open local bilingual PDF reader',
  },
  'inktrans-open-options': {
    zh: '墨译：打开设置与模型管理中心',
    en: 'InkTrans: Open settings and model manager',
  },
} as const;
