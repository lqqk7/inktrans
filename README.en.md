<div align="center">

<img src="public/assets/icon.svg" width="128" alt="InkTrans">

<h1>InkTrans (墨译)</h1>

<p>
  <a href="https://chromewebstore.google.com/detail/nfliboaeadadophfcmldafkhhefpninb"><img src="https://img.shields.io/badge/Chrome_Web_Store-4285F4?logo=googlechrome&logoColor=white" alt="Install from the Chrome Web Store"></a>
  <img src="https://img.shields.io/github/manifest-json/v/lqqk7/inktrans?filename=public/manifest.json&label=version&color=059669" alt="version">
  <a href="https://github.com/lqqk7/inktrans/releases"><img src="https://img.shields.io/github/downloads/lqqk7/inktrans/total?color=10B981" alt="downloads"></a>
  <img src="https://img.shields.io/badge/Chrome-138%2B-059669?logo=googlechrome&logoColor=white" alt="Chrome 138+">
  <img src="https://img.shields.io/badge/Manifest-V3-646A73" alt="Manifest V3">
  <img src="https://img.shields.io/badge/WebGPU-Local%20LLM-065F46" alt="WebGPU Local LLM">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-6B35B0" alt="MIT license"></a>
</p>

<p><a href="README.md">简体中文</a> · <strong>English</strong></p>

<p><strong>Zero cloud uploads. Translate right inside your browser.</strong><br>Free, open-source, 100% local Chrome translator: Chrome Built-in Translator API + multi-model WebGPU LLMs + Kokoro-82M local neural TTS.<br>No ads, no sign-up, no external Ollama daemon needed. Your text never leaves your machine.</p>

<p><a href="#install">Install</a> · <a href="#features">Features</a> · <a href="#local-model-guide">Models</a> · <a href="PRIVACY.md#english-version">Privacy</a> · <a href="https://github.com/lqqk7/inktrans/issues">Feedback</a></p>

</div>

![Bilingual webpage translation and floating workbench](store/1-floating.png)

## Install

**[Install from the Chrome Web Store](https://chromewebstore.google.com/detail/nfliboaeadadophfcmldafkhhefpninb)**

### Manual install

Requires desktop Chrome 138 or later (hardware acceleration enabled for optional WebGPU local models):

1. Open the [latest release](https://github.com/lqqk7/inktrans/releases/latest) and download `inktrans-<version>.zip` under Assets.
2. Unzip it into a permanent folder. Do not move or delete the folder after installing, or the extension will stop working.
3. Open `chrome://extensions` and turn on Developer mode in the top right.
4. Click “Load unpacked” and select the unzipped folder containing `manifest.json`.
5. Click the InkTrans icon in the Chrome toolbar to open the Settings & Model Center, then refresh any open tabs to use the floating dock, selection pill, input translator, and bilingual video subtitles.

**Updating**: manual installs do not update automatically. Download the new package, replace the contents of the original folder with its files, click reload on `chrome://extensions`, and refresh open tabs. Do not remove the extension first or change folders, or your settings, glossary, and cached local model weights will be lost.

## Features

| Module | What it does |
| --- | --- |
| Bilingual Webpages | Viewport-first lazy translation with dynamic scroll tracking (`MutationObserver`); curated layout rules for X, GitHub, Reddit, Hacker News, Medium/Substack, and arXiv; hover + `Option / Alt` single-paragraph toggle, translation above or below original, **Blur Translation Mask** (hover or click to reveal for language learning), `<title>` translation, per-domain always/never policies, in-site auto-continue, and lossless DOM restore |
| Local Bilingual PDF Reader | Bundled offline PDF.js renderer: drop any local PDF for side-by-side reading (crisp original canvas on the left, reconstructed paragraphs & local translation on the right), bilingual / target-only / blur views, click-to-locate markers, save to vocabulary, and bilingual Markdown export |
| Selection Pill & Vocabulary Notebook | Shadow DOM isolated horizontal pill bar on text selection: instant translate, local LLM refine, Kokoro-82M offline read-aloud, one-click copy, and per-site hide; **Save to Vocabulary** with captured context sentence & source link, searchable in Settings with **Anki `.tsv` export** |
| In-Place Input Translator | Works across `<input>`, `<textarea>`, and `contenteditable` editors (X, GitHub, etc.) via `Alt+E` or triple-space, automatically matching the host page's language |
| Bilingual Video Subtitles & Export | Passively hooks YouTube `timedtext` tracks, merges fragmented ASR cues into full sentences, prefetches translations ahead of playback (with an inline player toggle and DOM fallback), translates standard HTML5 `<video>` `<track>` subtitles including fullscreen, and exports bilingual **`.srt` & Markdown notes** |
| Local Models & Loopback Server | In addition to 3 in-browser WebGPU models with 3-state lifecycle controls, connect a **local OpenAI-compatible loopback server (Ollama / LM Studio / oMLX)** via on-demand optional loopback permissions (`127.0.0.1` / `localhost` / `[::1]` only); supports **4 translation styles** (General / Tech / Academic / Social) and page title context hints |
| Glossary, Backup & Settings Center | Lightweight right-edge dock & draggable floating panel on webpages; dedicated Settings tab with **batch glossary import** (`=` / `->` / CSV / TSV), CSV export, and **single-file JSON backup & restore** (merge or replace) |

| Local Bilingual PDF Reader (100% Offline) | Local Models & Loopback Server (Ollama / oMLX) |
| --- | --- |
| ![Local Bilingual PDF Reader](store/6-pdf.png) | ![Model & Loopback Library](store/2-models.png) |

| Glossary, Vocabulary (Anki) & Backup | Selection Multi-Action Pill |
| --- | --- |
| ![Data & Vocabulary](store/7-data.png) | ![Selection Multi-Action Pill](store/4-selection.png) |

## Local Model Guide

Model weights are **not bundled in the extension zip**. Static ONNX weights are downloaded on demand from Hugging Face (or HF Mirror) and cached in browser `CacheStorage` for offline use. Translation models are never downloaded in the background, only when you download or enable them in Settings or explicitly pick a local model to translate with; the Kokoro voice model (~88 MB) can be downloaded in Settings and is also downloaded automatically the first time you use Kokoro read-aloud.

| Engine / Model | Download Size | Recommended Hardware | Speed | Best For |
| --- | --- | --- | --- | --- |
| **Chrome Built-in Translator** (Default) | 0 MB extension overhead | Any desktop (Chrome 138+, CPU) | ~8–20 ms / sentence | Full-page browsing, fast subtitles, lightweight laptops |
| **Qwen3 0.6B** (Light) | 543 MB (`q4f16`) | ~1.0–1.5 GB RAM/VRAM, 8–16 GB laptops / M1+ | ~120+ tok/s | Offline full-page on low-spec devices, quick selections |
| **Tencent Hunyuan HY-MT1.5 1.8B** (Balanced) | 1.14 GB (`q4f16`) | ~2.2–3.0 GB VRAM, 16 GB+ Apple Silicon or 4 GB+ GPU | 63–98 tok/s (M5 Pro) | Natural phrasing, slang/tech terms, input boxes, subtitles, glossaries |
| **Google TranslateGemma 4B** (Flagship) | 2.53 GB (`q4f16`) | ~4.5–5.5 GB VRAM, 24 GB+ M Pro/Max or 8 GB+ GPU | ~25–45 tok/s | Academic papers, long-form reading, 100+ global languages |
| **Kokoro-82M Neural TTS** (Read-Aloud) | ~88 MB (`q8`) + 0.5 MB/voice | Any modern desktop browser (WASM Worker) | Real-time 24 kHz | 10 natural US/UK English voices; non-English auto-falls back to on-device OS voices only |

## Shortcuts

| Shortcut | Action |
| --- | --- |
| `Alt + Shift + T` | Toggle bilingual page translation / restore original |
| `Alt + Shift + I` | Toggle draggable floating translation workbench |
| Hover paragraph + tap `Option / Alt` | Translate or restore just the hovered paragraph |
| `Alt + E` or triple-space | Translate active input box in-place |
| `⌘ / Ctrl + Enter` | Translate immediately inside workbench |

## Privacy

All translated text, settings, custom glossaries, and translation history stay inside your local browser and are never uploaded to cloud translation APIs or developer servers. See the [privacy policy](PRIVACY.md#english-version).

## Feedback

[Open an issue](https://github.com/lqqk7/inktrans/issues) or email [mail@liqq.me](mailto:mail@liqq.me) for bugs or suggestions.

## Tips

InkTrans is free forever; tips are entirely optional. This is a WeChat tip code:

<img src="public/assets/reward.png" alt="WeChat tip code" width="240">

## Development

Development requires Node.js 20+ and pnpm (version 12 recommended). End-to-end tests also require desktop Chrome 138+.

Use pnpm to install dependencies. The configuration in `pnpm-workspace.yaml` skips the native `onnxruntime-node` binaries that Transformers.js ships for multiple platforms. The extension still bundles `onnxruntime-web` and its WebAssembly files.

```bash
pnpm install        # install dependencies
pnpm typecheck      # TypeScript check
pnpm test           # unit tests
pnpm build          # build extension into dist/
pnpm zip            # create release/inktrans-<version>.zip + SHA-256
pnpm test:e2e       # real Chrome end-to-end suite (17)
```

## License

Code is released under the [MIT License](LICENSE). The tip code image (`public/assets/reward.png`) is excluded from the license; remove it when distributing a modified version and the tips card in Settings will automatically hide. Local translation and TTS model weights remain subject to their respective upstream licenses.
