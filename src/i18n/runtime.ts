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
  'inktrans-open-options': {
    zh: '墨译：打开设置与模型管理中心',
    en: 'InkTrans: Open settings and model manager',
  },
} as const;
