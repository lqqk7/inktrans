# 墨译 InkTrans 隐私政策 / Privacy Policy

生效日期 / Effective Date: 2026-12-25

## 中文说明

墨译（InkTrans）是一款开源的纯本地浏览器翻译扩展。我们遵循严格的数据最小化原则：

1. **零云端文本上传**：用户翻译的任何网页正文、划词文本、输入框内容、视频字幕、本地 PDF 文档及浮窗工作台文本均仅在用户本机浏览器或用户主动连接的本机回环模型服务中处理（通过 Chrome 内置端侧 Translator API、浏览器内 WebGPU 开源模型，或仅限 `127.0.0.1` / `localhost` / `[::1]` 的本机 OpenAI 兼容服务），绝不发送至任何开发者服务器或第三方云端翻译接口。
2. **本地数据存储**：偏好设置、域名规则、自定义术语表、本地生词本和翻译历史仅保存在本地 `chrome.storage.local`；已下载的本地翻译模型（Qwen3 0.6B / 混元 HY-MT1.5 1.8B / TranslateGemma 4B）与 Kokoro-82M 本地神经语音模型的静态权重仅缓存在本地浏览器 `CacheStorage` 中，用户可随时在设置中心「模型与语音库」一键卸载内存或彻底删除缓存，也可通过「备份与恢复」导出或导入本地 JSON 文件。
3. **网络请求说明**：
   - 仅使用 Chrome 原生端侧翻译或本地双语 PDF 阅读器时，墨译本身不发起任何外部网络请求。
   - **可选本机回环权限（`optional_host_permissions`）**：仅在用户主动配置并启用本机 OpenAI 兼容服务（如 Ollama / LM Studio / oMLX）时，扩展才会按需申请对应本机回环地址（`http://127.0.0.1/*`、`http://localhost/*`、`http://[::1]/*`）的访问权限，并在代码中严格拦截任何非本机回环地址。
   - 下载开源模型权重或语音音色文件时，扩展会向用户在设置中选择的模型源（Hugging Face 官方源 `huggingface.co`、`*.hf.co`，或中国大陆镜像 `hf-mirror.com`、`*.hf-mirror.com`）下载静态模型文件；请求中不包含任何用户个人数据或待翻译文本。翻译模型不会在后台自动下载，仅在用户主动下载、启用或选择使用某个本地模型翻译时才会下载。
   - Kokoro 本地神经语音：除可在设置中主动下载外，用户首次使用 Kokoro 朗读时，扩展会自动从上述模型源下载约 88 MB 的语音模型及所选音色文件，之后从本地缓存加载。朗读文本只在本机合成语音，不随下载请求发送。
   - 系统朗读（选用系统语音、朗读非英文文本或 Kokoro 不可用时使用）仅调用浏览器 `speechSynthesis` 中标记为本机本地（`localService`）的音色，不使用会把文本发送到云端合成的在线音色；本机没有可用本地音色时不朗读。
   - 全部 ONNX Runtime WASM 运行时与本地 PDF.js 渲染引擎均随扩展本地打包，不加载或执行任何远程代码。
4. **零遥测与追踪**：不包含任何第三方分析脚本、广告 SDK、错误上报或用户行为追踪，无需注册账号。
5. **赞赏码说明**：设置页「关于与赞赏」中的赞赏码是一张本地静态图片。扫码后的付款由微信处理，扩展不会获得任何付款信息；是否赞赏不影响任何功能。

<a id="english-version"></a>

## English Version

InkTrans is an open-source, 100% local browser translation extension built on strict data minimization:

1. **No Text Uploads**: All translated text (webpages, selections, input fields, video subtitles, local PDF documents, and floating workbench text) is processed strictly on-device via Chrome's built-in Translator API, optional in-browser WebGPU ONNX models, or a user-configured local loopback OpenAI-compatible server (`127.0.0.1` / `localhost` / `[::1]` only). No user text is ever sent to cloud translation services or developer servers.
2. **Local-Only Storage**: Preferences, domain rules, custom glossaries, local vocabulary notebook, and translation history are stored exclusively in local `chrome.storage.local`. Optional local translation weights (Qwen3 0.6B, Hunyuan HY-MT1.5 1.8B, TranslateGemma 4B) and Kokoro-82M neural TTS weights are cached in local browser `CacheStorage` and can be unloaded from memory or deleted completely at any time in Settings. Users can also export or restore local data as a single JSON file.
3. **Network Requests**:
   - When using Chrome's built-in Translator API or the local bilingual PDF reader alone, InkTrans makes zero outbound network requests.
   - **Optional Loopback Host Permissions (`optional_host_permissions`)**: Only if you explicitly enable and connect a local OpenAI-compatible server (e.g., Ollama, LM Studio, or oMLX) does InkTrans request on-demand permission for that loopback origin (`http://127.0.0.1/*`, `http://localhost/*`, `http://[::1]/*`). Non-loopback URLs are strictly blocked in code.
   - Outbound requests occur only to download open-source static model weight or voice files from the host selected in Settings (Hugging Face official `huggingface.co`, `*.hf.co`, or the mainland China mirror `hf-mirror.com`, `*.hf-mirror.com`). No personal data or text to be translated is included. Translation models are never downloaded in the background; they are downloaded only when the user downloads or enables them, or chooses a specific local model to translate with.
   - Kokoro neural TTS: besides an explicit download in Settings, the first time the user uses Kokoro read-aloud the extension automatically downloads the ~88 MB voice model and the selected voice file from the host above, then loads them from the local cache. The text being read is synthesized on-device and is never included in download requests.
   - System read-aloud (used when the system voice engine is selected, for non-English text, or when Kokoro is unavailable) only uses `speechSynthesis` voices marked as on-device (`localService`); online voices that send text to cloud synthesis are never used. If no on-device voice is available, nothing is spoken.
   - All ONNX Runtime WASM runtimes and the PDF.js rendering engine are bundled locally inside the extension package; no remote code is fetched or executed.
4. **No Tracking or Accounts**: Zero analytics, zero advertising SDKs, zero telemetry, and no user accounts.
5. **Optional Tip QR Code**: The "About & Tips" section in Settings displays a local static WeChat tip image. Any voluntary payment is handled externally by WeChat; the extension receives no payment information and remains 100% free regardless.
