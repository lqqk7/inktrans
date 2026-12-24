import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const DIST = path.join(ROOT, 'dist');
const CHROME_BIN = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PROFILE_DIR = '/tmp/inktrans-chrome-bench-profile';
const CDP_PORT = 9231;

class CDPClient {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.seq = 0;
    this.pending = new Map();
    this.events = [];
    this.ready = new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve);
      this.ws.addEventListener('error', reject);
    });
    this.ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(JSON.stringify(msg.error)));
        else resolve(msg.result);
      } else if (msg.method) {
        this.events.push(msg);
      }
    });
  }

  async send(method, params = {}, sessionId) {
    await this.ready;
    const id = ++this.seq;
    const payload = sessionId ? { id, method, params, sessionId } : { id, method, params };
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify(payload));
    });
  }

  close() {
    this.ws.close();
  }
}

async function waitForDevTools(port, timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/version`);
      if (res.ok) return await res.json();
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error('Timed out waiting for Chrome DevTools');
}

async function waitUntil(fn, timeoutMs = 15000, intervalMs = 150) {
  const start = Date.now();
  let lastErr;
  while (Date.now() - start < timeoutMs) {
    try {
      const val = await fn();
      if (val) return val;
    } catch (err) {
      lastErr = err;
    }
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw lastErr ?? new Error('waitUntil timed out');
}

const TEST_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Local Browser Translation Guide</title>
  <style>
    body { font-family: sans-serif; padding: 24px; max-width: 720px; }
    pre { background: #eee; padding: 8px; }
    #editor { border: 1px solid #999; padding: 10px; min-height: 44px; margin-top: 12px; }
  </style>
</head>
<body>
  <h1 id="title">Local Browser Translation Without Cloud APIs</h1>
  <p id="p1">WebGPU lets modern laptops run open-source translation models right inside Chrome.</p>
  <p id="p2" class="notranslate">Do not translate this protected paragraph.</p>
  <pre><code id="code-block">const keepCodeUntouched = "hello world";</code></pre>
  <div id="feed"></div>
  <hr />
  <p id="sel-target">This sentence is specifically prepared for selection popup testing.</p>
  <textarea id="ta" rows="3" cols="50"></textarea>
  <div id="editor" contenteditable="true"></div>
  <div style="margin-top:16px;">
    <video id="demo-video" width="560" height="240" style="background:#111;display:block;"></video>
  </div>
</body>
</html>`;

async function run() {
  fs.mkdirSync(PROFILE_DIR, { recursive: true });
  // Clear only Service Worker registration/bytecode caches while preserving CacheStorage weights
  for (const sub of ['Database', 'ScriptCache']) {
    fs.rmSync(path.join(PROFILE_DIR, 'Default', 'Service Worker', sub), {
      recursive: true,
      force: true,
    });
  }

  const server = http.createServer((_req, res) => {
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': "default-src 'self' 'unsafe-inline'; frame-src 'none'",
    });
    res.end(TEST_HTML);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port: httpPort } = server.address();
  const pageUrl = `http://127.0.0.1:${httpPort}/`;

  const chrome = spawn(
    CHROME_BIN,
    [
      `--user-data-dir=${PROFILE_DIR}`,
      `--remote-debugging-port=${CDP_PORT}`,
      '--enable-unsafe-extension-debugging',
      '--no-first-run',
      '--no-default-browser-check',
      '--window-size=1200,850',
      'about:blank',
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  );

  let client;
  let passed = 0;
  const check = (name, fn) => async () => {
    await fn();
    passed += 1;
    console.log(`  [PASS] ${name}`);
  };

  try {
    const version = await waitForDevTools(CDP_PORT);
    client = new CDPClient(version.webSocketDebuggerUrl);
    await client.ready;

    const { id: extId } = await client.send('Extensions.loadUnpacked', { path: DIST });
    console.log(`Running E2E against ${version.Browser} (extId=${extId})`);

    // 1. Open test webpage
    const { targetId: pageTargetId } = await client.send('Target.createTarget', { url: pageUrl });
    const { sessionId: pageSession } = await client.send('Target.attachToTarget', {
      targetId: pageTargetId,
      flatten: true,
    });
    await client.send('Runtime.enable', {}, pageSession);
    await client.send('Page.enable', {}, pageSession);

    // 2. Open workbench page to control extension APIs
    const { targetId: panelTargetId } = await client.send('Target.createTarget', {
      url: `chrome-extension://${extId}/workbench.html`,
    });
    const { sessionId: panelSession } = await client.send('Target.attachToTarget', {
      targetId: panelTargetId,
      flatten: true,
    });
    await client.send('Runtime.enable', {}, panelSession);

    const evalPage = async (expr, userGesture = false) => {
      const r = await client.send(
        'Runtime.evaluate',
        { expression: expr, awaitPromise: true, returnByValue: true, userGesture },
        pageSession,
      );
      if (r.exceptionDetails) {
        throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
      }
      return r.result?.value;
    };

    const evalPanel = async (expr, userGesture = false) => {
      const r = await client.send(
        'Runtime.evaluate',
        { expression: expr, awaitPromise: true, returnByValue: true, userGesture },
        panelSession,
      );
      if (r.exceptionDetails) {
        throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
      }
      return r.result?.value;
    };

    // Wait for content script injection on test page
    await new Promise((r) => setTimeout(r, 1200));

    // Activate test page tab so activeTab / active:true queries target it (no broad "tabs" permission needed)
    await client.send('Target.activateTarget', { targetId: pageTargetId });
    await new Promise((r) => setTimeout(r, 400));

    // Ensure Chrome Translator is selected & warmed up for fast deterministic page test
    await evalPanel(
      `
      (async () => {
        await chrome.runtime.sendMessage({
          type: 'UPDATE_SETTINGS',
          patch: {
            // 设置页断言按中文文案检查，固定界面语言
            uiLocale: 'zh',
            engine: 'chrome',
            localModelId: 'hy-mt-1.8b',
            enabledLocalModels: ['hy-mt-1.8b'],
            maxResidentModels: 2,
            sceneEngines: {
              page: 'chrome',
              selection: 'inherit',
              input: 'inherit',
              subtitle: 'inherit',
              panel: 'inherit',
            },
            sourceLang: 'auto',
            targetLang: 'zh',
            inputTargetLang: 'en',
            alwaysTranslateDomains: [],
            neverTranslateDomains: [],
          }
        });
        if ('Translator' in window) {
          const av = await Translator.availability({ sourceLanguage: 'en', targetLanguage: 'zh' });
          if (av !== 'unavailable') {
            const tr = await Translator.create({ sourceLanguage: 'en', targetLanguage: 'zh' });
            await tr.translate('Hello');
          }
        }
        const st = await chrome.runtime.sendMessage({ type: 'GET_PAGE_TRANSLATE_STATE' });
        if (st?.ok && st.data?.active) {
          await chrome.runtime.sendMessage({ type: 'TOGGLE_PAGE_TRANSLATE' });
        }
      })()
      `,
      true,
    );

    // Scenario 0: Floating Panel & Right-Edge Dock under strict CSP (frame-src 'none')
    await check('Scenario 0: Floating panel opens under strict CSP, drags smoothly, and renders embedded workbench', async () => {
      const stored = await evalPanel(`chrome.storage.local.get(null)`);
      const dockDiag = await evalPage(`(() => {
        const host = document.getElementById('inktrans-floating-host');
        const dock = host?.shadowRoot?.querySelector('.dock');
        return {
          url: location.href,
          readyState: document.readyState,
          hasHost: Boolean(host),
          hostDisplay: host ? getComputedStyle(host).display : null,
          hasShadow: Boolean(host?.shadowRoot),
          hasDock: Boolean(dock),
          inlineDisplay: dock?.style?.display ?? null,
          display: dock ? getComputedStyle(dock).display : null,
        };
      })()`);
      assert.equal(
        dockDiag.hasDock && dockDiag.display !== 'none',
        true,
        `Dock diag: ${JSON.stringify(dockDiag)} | stored: ${JSON.stringify(stored.inktrans_settings)}`,
      );

      const openRes = await evalPanel(`chrome.runtime.sendMessage({ type: 'TOGGLE_FLOATING_PANEL' })`);
      assert.equal(openRes.ok, true, `TOGGLE_FLOATING_PANEL resp: ${JSON.stringify(openRes)}`);
      assert.equal(openRes.data.mode, 'floating');
      assert.equal(openRes.data.open, true);

      const frameReady = await waitUntil(async () => {
        return evalPage(`(() => {
          const root = document.getElementById('inktrans-floating-host')?.shadowRoot;
          const win = root?.querySelector('.win');
          const iframe = root?.querySelector('.win-iframe');
          if (!win || getComputedStyle(win).display === 'none' || !iframe) return null;
          const r = win.getBoundingClientRect();
          return { width: Math.round(r.width), height: Math.round(r.height), left: Math.round(r.left), top: Math.round(r.top), src: iframe.src };
        })()`);
      }, 6000);
      assert.ok(frameReady.width >= 350 && frameReady.height >= 400);
      assert.match(frameReady.src, /workbench\.html\?embedded=1$/);

      // Drag floating window by title bar
      await evalPage(`(() => {
        const bar = document.getElementById('inktrans-floating-host').shadowRoot.querySelector('.win-bar');
        const r = bar.getBoundingClientRect();
        bar.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, clientX: r.left + 40, clientY: r.top + 15 }));
        window.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: r.left - 80, clientY: r.top + 55 }));
        window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
      })()`);

      const afterDrag = await evalPage(`(() => {
        const win = document.getElementById('inktrans-floating-host').shadowRoot.querySelector('.win');
        const r = win.getBoundingClientRect();
        return { left: Math.round(r.left), top: Math.round(r.top) };
      })()`);
      assert.ok(afterDrag.left < frameReady.left - 40, 'Floating panel should move left when dragged');
      assert.ok(afterDrag.top > frameReady.top + 20, 'Floating panel should move down when dragged');
    })();

    // Scenario 1: Bilingual Page Translation + Dynamic Mutation + Lossless Restore
    await check('Scenario 1a: Bilingual page translation translates content and preserves code/notranslate', async () => {
      const toggleRes = await evalPanel(`
        chrome.runtime.sendMessage({ type: 'TOGGLE_PAGE_TRANSLATE' })
      `);
      assert.equal(toggleRes.ok, true);
      assert.equal(toggleRes.data.active, true);

      const snapshot = await waitUntil(async () => {
        const snap = await evalPage(`(() => {
          const p1Wrap = document.querySelector('#p1 > inktrans-bilingual');
          const titleWrap = document.querySelector('#title > inktrans-bilingual');
          if (!p1Wrap || p1Wrap.getAttribute('data-status') !== 'done') return null;
          if (!titleWrap || titleWrap.getAttribute('data-status') !== 'done') return null;
          return {
            titleTrans: titleWrap.textContent,
            p1Trans: p1Wrap.textContent,
            p2HasWrap: Boolean(document.querySelector('#p2 inktrans-bilingual')),
            codeHasWrap: Boolean(document.querySelector('#code-block inktrans-bilingual')),
            codeText: document.querySelector('#code-block').textContent,
          };
        })()`);
        return snap;
      }, 10000);

      assert.match(snapshot.titleTrans, /[\u4e00-\u9fff]/);
      assert.match(snapshot.p1Trans, /[\u4e00-\u9fff]/);
      assert.equal(snapshot.p2HasWrap, false, 'notranslate must not be translated');
      assert.equal(snapshot.codeHasWrap, false, 'code block must not be translated');
      assert.equal(snapshot.codeText, 'const keepCodeUntouched = "hello world";');

      // Capture real screenshot of floating panel + bilingual page translation for visual review
      if (process.env.INKTRANS_SCREENSHOT_OUT) {
        await new Promise((r) => setTimeout(r, 500));
        const shot = await client.send('Page.captureScreenshot', { format: 'png' }, pageSession);
        fs.writeFileSync(process.env.INKTRANS_SCREENSHOT_OUT, Buffer.from(shot.data, 'base64'));
      }

      // Close floating window with Escape before selection/input checks
      await evalPage(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
      const closed = await evalPage(`(() => {
        const win = document.getElementById('inktrans-floating-host')?.shadowRoot?.querySelector('.win');
        return getComputedStyle(win).display === 'none';
      })()`);
      assert.equal(closed, true, 'Escape should close floating window');
    })();

    await check('Scenario 1b: Dynamically inserted posts are auto-translated by MutationObserver', async () => {
      await evalPage(`(() => {
        const p = document.createElement('p');
        p.id = 'dyn-post';
        p.textContent = 'Fresh dynamic post loaded on infinite scroll timeline.';
        document.getElementById('feed').appendChild(p);
      })()`);

      const dynTrans = await waitUntil(async () => {
        return evalPage(`(() => {
          const w = document.querySelector('#dyn-post > inktrans-bilingual');
          return w && w.getAttribute('data-status') === 'done' ? w.textContent : null;
        })()`);
      }, 8000);
      assert.match(dynTrans, /[\u4e00-\u9fff]/);
    })();

    await check('Scenario 1c: Toggling off restores original DOM with zero leftover tags', async () => {
      const toggleRes = await evalPanel(`
        chrome.runtime.sendMessage({ type: 'TOGGLE_PAGE_TRANSLATE' })
      `);
      assert.equal(toggleRes.data.active, false);

      const after = await evalPage(`({
        wraps: document.querySelectorAll('inktrans-bilingual').length,
        marked: document.querySelectorAll('[data-inktrans-marked]').length,
        p1Text: document.getElementById('p1').textContent.trim(),
      })`);
      assert.equal(after.wraps, 0);
      assert.equal(after.marked, 0);
      assert.equal(
        after.p1Text,
        'WebGPU lets modern laptops run open-source translation models right inside Chrome.',
      );
    })();

    // Scenario 2: Selection Popup (Shadow DOM + Streaming + Engine Switch)
    await check('Scenario 2: Selection popup translates inside Shadow DOM and switches to HY-MT 1.8B', async () => {
      // Ensure HY-MT 1.8B model is cached/ready before testing popup engine switch
      const prep = await evalPanel(`chrome.runtime.sendMessage({ type: 'MODEL_PREPARE', localModelId: 'hy-mt-1.8b' })`);
      assert.equal(prep.ok, true, `MODEL_PREPARE failed: ${JSON.stringify(prep)}`);

      await evalPage(`(() => {
        const el = document.getElementById('sel-target');
        const range = document.createRange();
        range.selectNodeContents(el);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
        document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
      })()`);

      await waitUntil(async () => {
        return evalPage(`(() => {
          const host = document.getElementById('inktrans-shadow-host');
          const bar = host?.shadowRoot?.querySelector('.bar');
          const btns = bar?.querySelectorAll('.bar-btn').length || 0;
          return Boolean(bar && getComputedStyle(bar).display !== 'none' && btns >= 6);
        })()`);
      }, 5000);

      // Capture real screenshot of the new sleek multi-action selection pill bar
      if (process.env.INKTRANS_SELECTION_SHOT) {
        await new Promise((r) => setTimeout(r, 200));
        const shot = await client.send('Page.captureScreenshot', { format: 'png' }, pageSession);
        fs.writeFileSync(process.env.INKTRANS_SELECTION_SHOT, Buffer.from(shot.data, 'base64'));
      }

      // Open overflow menu via ⋮ button and confirm menu items appear
      await evalPage(`(() => {
        const more = document.getElementById('inktrans-shadow-host').shadowRoot.querySelector('.btn-more');
        more.click();
      })()`);
      const menuOpen = await evalPage(`(() => {
        const menu = document.getElementById('inktrans-shadow-host').shadowRoot.querySelector('.more-menu');
        return Boolean(menu && getComputedStyle(menu).display !== 'none');
      })()`);
      assert.equal(menuOpen, true, 'Overflow dropdown menu should open');

      // Click main translate button in the pill bar
      await evalPage(`(() => {
        const btn = document.getElementById('inktrans-shadow-host').shadowRoot.querySelector('.btn-translate-main');
        btn.click();
      })()`);

      const chromeResult = await waitUntil(async () => {
        return evalPage(`(() => {
          const root = document.getElementById('inktrans-shadow-host')?.shadowRoot;
          const meta = root?.querySelector('.meta')?.textContent || '';
          const body = root?.querySelector('.result-body')?.textContent || '';
          if (meta.includes('ms') && /[\u4e00-\u9fff]/.test(body)) return { meta, body };
          return null;
        })()`);
      }, 8000);
      assert.match(chromeResult.body, /[\u4e00-\u9fff]/);

      // Switch popup engine to HY-MT 1.8B WebGPU (uses cached model)
      await evalPage(`(() => {
        const root = document.getElementById('inktrans-shadow-host').shadowRoot;
        const sel = root.querySelector('.sel-engine');
        sel.value = 'hy-mt-1.8b';
        sel.dispatchEvent(new Event('change', { bubbles: true }));
      })()`);

      const hymtResult = await waitUntil(async () => {
        return evalPage(`(() => {
          const root = document.getElementById('inktrans-shadow-host')?.shadowRoot;
          const meta = root?.querySelector('.meta')?.textContent || '';
          const body = root?.querySelector('.result-body')?.textContent || '';
          if (meta.includes('tok/s') && /[\u4e00-\u9fff]/.test(body)) return { meta, body };
          return null;
        })()`);
      }, 20000);
      assert.match(hymtResult.meta, /tok\/s/);
      assert.match(hymtResult.body, /[\u4e00-\u9fff]/);

      // Close popup with Escape
      await evalPage(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
    })();

    // Scenario 3: Input Box Translation (textarea Alt+E + contenteditable triple-space)
    await check('Scenario 3a: Textarea Alt+E translates Chinese to English in-place', async () => {
      await evalPanel(`
        chrome.runtime.sendMessage({
          type: 'UPDATE_SETTINGS',
          patch: { engine: 'hy-mt-1.8b', inputTargetLang: 'en' }
        })
      `);

      await evalPage(`(() => {
        const ta = document.getElementById('ta');
        window.__taInputFired = false;
        ta.addEventListener('input', () => { window.__taInputFired = true; });
        ta.focus();
        ta.value = '你好，这是一个完全在本地运行的开源翻译插件。';
        ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'e', code: 'KeyE', altKey: true, bubbles: true }));
      })()`);

      const taResult = await waitUntil(async () => {
        return evalPage(`(() => {
          const v = document.getElementById('ta').value;
          return /[a-zA-Z]{4,}/.test(v) ? { value: v, fired: window.__taInputFired } : null;
        })()`);
      }, 15000);
      assert.equal(taResult.fired, true);
      assert.match(taResult.value, /[a-zA-Z]/);
    })();

    await check('Scenario 3b: ContentEditable triple-space translates in-place', async () => {
      await evalPage(`(() => {
        const ed = document.getElementById('editor');
        ed.focus();
        ed.textContent = '今天天气真不错';
        const sel = window.getSelection();
        const range = document.createRange();
        range.selectNodeContents(ed);
        range.collapse(false);
        sel.removeAllRanges();
        sel.addRange(range);
        // 模拟真实输入：keydown 未被拦截时才插入空格
        for (let i = 0; i < 3; i++) {
          const ev = new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true, cancelable: true });
          if (ed.dispatchEvent(ev)) document.execCommand('insertText', false, ' ');
        }
      })()`);

      const edResult = await waitUntil(async () => {
        return evalPage(`(() => {
          const v = document.getElementById('editor').textContent.trim();
          return /[a-zA-Z]{4,}/.test(v) ? v : null;
        })()`);
      }, 15000);
      assert.match(edResult, /weather|nice|good|today/i);
    })();

    // Scenario 4: SidePanel Glossary Intervention + Local History Persistence
    await check('Scenario 4: Glossary intervention applies on HY-MT 1.8B and history persists locally', async () => {
      await evalPanel(`
        chrome.runtime.sendMessage({
          type: 'SAVE_GLOSSARY',
          entries: [{ id: 'g_e2e', source: 'InkTrans', target: '墨译', caseSensitive: false }]
        })
      `);

      const res = await evalPanel(`
        chrome.runtime.sendMessage({
          type: 'TRANSLATE',
          payload: {
            requestId: 'panel_e2e_gloss',
            text: 'InkTrans runs locally inside Chrome with zero cloud uploads.',
            sourceLang: 'en',
            targetLang: 'zh',
            engine: 'hy-mt-1.8b',
            scene: 'panel',
            stream: false,
            saveHistory: true,
            useGlossary: true,
          }
        })
      `);
      assert.equal(res.ok, true);
      assert.match(res.data.translatedText, /墨译/);

      const histRes = await evalPanel(`chrome.runtime.sendMessage({ type: 'GET_HISTORY' })`);
      assert.equal(histRes.ok, true);
      assert.ok(histRes.data.length >= 1, 'Expected persisted history');
      assert.equal(histRes.data[0].translatedText, res.data.translatedText);

      // Clean unload
      const unloadRes = await evalPanel(`chrome.runtime.sendMessage({ type: 'MODEL_UNLOAD' })`);
      assert.equal(unloadRes.data.state, 'idle');
    })();

    // Scenario 5: Video Bilingual Subtitles (HTML5 TextTrack + YouTube timedtext JSON3 merge/prefetch)
    await check('Scenario 5a: HTML5 <video> TextTrack renders bilingual Shadow DOM subtitles and hides native duplicate', async () => {
      await evalPanel(`
        chrome.runtime.sendMessage({
          type: 'UPDATE_SETTINGS',
          patch: { engine: 'chrome', targetLang: 'zh', subtitleEnabled: true, subtitleDisplayMode: 'bilingual' }
        })
      `);

      await evalPage(`(() => {
        const video = document.getElementById('demo-video');
        const track = video.addTextTrack('subtitles', 'English', 'en');
        track.mode = 'showing';
        track.addCue(new VTTCue(0, 5, 'Welcome to local browser translation for videos.'));
        track.addCue(new VTTCue(5.2, 10, 'Every subtitle is translated offline on your device.'));
        Object.defineProperty(video, 'currentTime', { value: 1.5, configurable: true });
        video.dispatchEvent(new Event('timeupdate'));
      })()`);

      const subSnap = await waitUntil(async () => {
        return evalPage(`(() => {
          const host = document.getElementById('inktrans-subtitle-host');
          const box = host?.shadowRoot?.querySelector('.sub-box');
          const trans = host?.shadowRoot?.querySelector('.sub-translated')?.textContent || '';
          const orig = host?.shadowRoot?.querySelector('.sub-original')?.textContent || '';
          const mode = document.getElementById('demo-video').textTracks[0]?.mode;
          if (!box || getComputedStyle(box).display === 'none') return null;
          if (!/[\u4e00-\u9fff]/.test(trans)) return null;
          return { trans, orig, mode };
        })()`);
      }, 10000);

      assert.match(subSnap.trans, /[\u4e00-\u9fff]/);
      assert.equal(subSnap.orig, 'Welcome to local browser translation for videos.');
      assert.equal(subSnap.mode, 'hidden', 'Native HTML5 track should switch to hidden to prevent double captions');
    })();

    await check('Scenario 5b: YouTube timedtext JSON3 fragments merge into full sentence and support target-only mode', async () => {
      const json3 = JSON.stringify({
        events: [
          { tStartMs: 0, dDurationMs: 1600, segs: [{ utf8: 'This YouTube caption ' }] },
          { tStartMs: 1700, dDurationMs: 2500, segs: [{ utf8: 'was split into fragments.' }] },
        ],
      });

      await evalPage(`(() => {
        window.postMessage({
          source: 'inktrans-yt-hook',
          type: 'TIMEDTEXT_CAPTURED',
          videoId: 'e2e_vid',
          lang: 'en',
          url: 'https://www.youtube.com/api/timedtext?v=e2e_vid&lang=en&fmt=json3',
          body: ${JSON.stringify(json3)},
        }, '*');
      })()`);

      const ytSnap = await waitUntil(async () => {
        return evalPage(`(() => {
          const root = document.getElementById('inktrans-subtitle-host')?.shadowRoot;
          const trans = root?.querySelector('.sub-translated')?.textContent || '';
          const orig = root?.querySelector('.sub-original')?.textContent || '';
          if (orig === 'This YouTube caption was split into fragments.' && /[\u4e00-\u9fff]/.test(trans)) {
            return { trans, orig };
          }
          return null;
        })()`);
      }, 10000);
      assert.match(ytSnap.trans, /[\u4e00-\u9fff]/);

      // Switch to target-only mode and verify original line hides
      await evalPanel(`
        chrome.runtime.sendMessage({
          type: 'UPDATE_SETTINGS',
          patch: { subtitleDisplayMode: 'target-only' }
        })
      `);
      const origHidden = await waitUntil(async () => {
        return evalPage(`(() => {
          const origEl = document.getElementById('inktrans-subtitle-host')?.shadowRoot?.querySelector('.sub-original');
          return origEl ? getComputedStyle(origEl).display === 'none' : false;
        })()`);
      }, 4000);
      assert.equal(origHidden, true);
    })();

    // Scenario 6: Hover single-paragraph translate + bilingualPosition 'before' + title translation/restore
    await check('Scenario 6: Hover + Alt translates single paragraph only, toggles off, and title translates/restores', async () => {
      await evalPanel(`
        chrome.runtime.sendMessage({
          type: 'UPDATE_SETTINGS',
          patch: {
            engine: 'chrome',
            sceneEngines: { page: 'chrome', selection: 'chrome', input: 'hy-mt-1.8b', subtitle: 'chrome', panel: 'inherit' },
            bilingualPosition: 'before',
            translatePageTitle: true,
            hoverTranslateEnabled: true,
            hoverTriggerKey: 'Alt',
            alwaysTranslateDomains: [],
            neverTranslateDomains: [],
          }
        })
      `);

      // Blur previous editable focus from Scenario 3b, then point over #p1 and tap Alt
      await evalPage(`(() => {
        if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
        const p1 = document.getElementById('p1');
        const r = p1.getBoundingClientRect();
        window.dispatchEvent(new MouseEvent('mousemove', { clientX: r.left + 20, clientY: r.top + 8 }));
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Alt', bubbles: true }));
        document.dispatchEvent(new KeyboardEvent('keyup', { key: 'Alt', bubbles: true }));
      })()`);

      const hoverSnap = await waitUntil(async () => {
        return evalPage(`(() => {
          const p1 = document.getElementById('p1');
          const first = p1.firstElementChild;
          if (!first || first.tagName !== 'INKTRANS-BILINGUAL' || first.getAttribute('data-status') !== 'done') return null;
          return {
            pos: first.getAttribute('data-pos'),
            text: first.textContent,
            titleTranslatedCount: document.querySelectorAll('#title > inktrans-bilingual').length,
          };
        })()`);
      }, 8000);
      assert.equal(hoverSnap.pos, 'before', 'Translation block should appear before original text');
      assert.match(hoverSnap.text, /[\u4e00-\u9fff]/);
      assert.equal(hoverSnap.titleTranslatedCount, 0, 'Hover mode must translate only hovered block');

      // Tap Alt again to restore just that hovered paragraph
      await evalPage(`(() => {
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Alt', bubbles: true }));
        document.dispatchEvent(new KeyboardEvent('keyup', { key: 'Alt', bubbles: true }));
      })()`);
      const afterUntoggle = await evalPage(`document.querySelectorAll('#p1 > inktrans-bilingual').length`);
      assert.equal(afterUntoggle, 0);

      // Toggle full page translation and verify document.title translates & restores cleanly
      const origTitle = await evalPage(`document.title`);
      await evalPanel(`chrome.runtime.sendMessage({ type: 'TOGGLE_PAGE_TRANSLATE' })`);
      const translatedTitle = await waitUntil(async () => {
        const t = await evalPage(`document.title`);
        return /[\u4e00-\u9fff]/.test(t) ? t : null;
      }, 8000);
      assert.notEqual(translatedTitle, origTitle);
      await evalPanel(`chrome.runtime.sendMessage({ type: 'TOGGLE_PAGE_TRANSLATE' })`);
      const restoredTitle = await evalPage(`document.title`);
      assert.equal(restoredTitle, origTitle);
    })();

    // Scenario 7: Input translator auto-matches webpage language (Japanese page -> Japanese output)
    await check('Scenario 7: Input translator auto-matches page language (<html lang="ja">) with scene engine routing', async () => {
      await evalPanel(`
        chrome.runtime.sendMessage({
          type: 'UPDATE_SETTINGS',
          patch: {
            engine: 'chrome',
            sceneEngines: { page: 'chrome', selection: 'chrome', input: 'hy-mt-1.8b', subtitle: 'chrome', panel: 'inherit' },
            inputAutoPageLang: true,
            inputTargetLang: 'en',
          }
        })
      `);

      await evalPage(`(() => {
        document.documentElement.lang = 'ja';
        const ta = document.getElementById('ta');
        ta.focus();
        ta.value = '谢谢你的帮助，祝你今天愉快。';
        ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'e', code: 'KeyE', altKey: true, bubbles: true }));
      })()`);

      const jaOutput = await waitUntil(async () => {
        return evalPage(`(() => {
          const v = document.getElementById('ta').value;
          return /[\u3040-\u30ff]/.test(v) ? v : null;
        })()`);
      }, 15000);
      assert.match(jaOutput, /[\u3040-\u30ff]/, `Expected Japanese kana output, got: ${jaOutput}`);
      await evalPage(`document.documentElement.lang = 'en'`);
    })();

    // Scenario 8: Domain alwaysTranslateDomains triggers auto-translation immediately on settings update
    await check('Scenario 8: Adding current domain to alwaysTranslateDomains auto-translates the page', async () => {
      await evalPanel(`
        chrome.runtime.sendMessage({
          type: 'UPDATE_SETTINGS',
          patch: { alwaysTranslateDomains: ['127.0.0.1'], neverTranslateDomains: [] }
        })
      `);

      let autoDone;
      try {
        autoDone = await waitUntil(async () => {
          return evalPage(`(() => {
            const w = document.querySelector('#p1 > inktrans-bilingual');
            return w && w.getAttribute('data-status') === 'done' ? w.textContent : null;
          })()`);
        }, 10000);
      } catch (err) {
        const diag = await evalPage(`({
          p1Html: document.getElementById('p1')?.innerHTML,
          hostname: location.hostname,
          pageState: null,
        })`);
        const bgState = await evalPanel(`chrome.runtime.sendMessage({ type: 'GET_PAGE_TRANSLATE_STATE' })`);
        throw new Error(`Scenario 8 timeout: diag=${JSON.stringify(diag)} bg=${JSON.stringify(bgState)}`);
      }
      assert.match(autoDone, /[\u4e00-\u9fff]/);

      // Clean up domain rule and unload GPU model
      await evalPanel(`
        (async () => {
          await chrome.runtime.sendMessage({
            type: 'UPDATE_SETTINGS',
            patch: { alwaysTranslateDomains: [], neverTranslateDomains: [] }
          });
          await chrome.runtime.sendMessage({ type: 'MODEL_UNLOAD' });
        })()
      `);
    })();

    // Scenario 9: Multi-model concurrent status, Options Sidebar Page & Kokoro-82M neural TTS
    await check('Scenario 9: Wide sidebar Options page shows all models/specs, enables multi-model presets, and Kokoro-82M synthesizes 24kHz audio', async () => {
      // Open options.html in a real wide tab and verify sidebar layout + 3 model cards with device/scene specs
      const { targetId: optTargetId } = await client.send('Target.createTarget', {
        url: `chrome-extension://${extId}/options.html`,
      });
      const { sessionId: optSession } = await client.send('Target.attachToTarget', {
        targetId: optTargetId,
        flatten: true,
      });
      await client.send('Runtime.enable', {}, optSession);
      await client.send('Page.enable', {}, optSession);
      await client.send('Target.activateTarget', { targetId: optTargetId });

      const evalOpt = async (expr) => {
        const r = await client.send(
          'Runtime.evaluate',
          { expression: expr, awaitPromise: true, returnByValue: true },
          optSession,
        );
        if (r.exceptionDetails) {
          throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
        }
        return r.result?.value;
      };

      const optSnap = await waitUntil(async () => {
        return evalOpt(`(() => {
          const cards = document.querySelectorAll('[data-model-card]');
          const gpu = document.getElementById('sb-gpu-name')?.textContent || '';
          if (cards.length !== 3 || gpu.includes('检测中')) return null;
          return {
            navCount: document.querySelectorAll('.nav-item').length,
            modelCardCount: cards.length,
            hasDeviceAdvice: document.body.innerText.includes('推荐设备配置'),
            hasSceneChips: document.body.innerText.includes('适合场景'),
            gpu,
          };
        })()`);
      }, 8000);
      assert.equal(optSnap.navCount, 7);
      assert.equal(optSnap.modelCardCount, 3);
      assert.equal(optSnap.hasDeviceAdvice, true);
      assert.equal(optSnap.hasSceneChips, true);

      // 术语表：通过设置页界面新增、编辑、删除单条词条
      await evalOpt(`(() => {
        document.getElementById('opt-gloss-src').value = 'E2E-Term';
        document.getElementById('opt-gloss-tgt').value = '端到端一';
        document.getElementById('btn-opt-gloss-add').click();
      })()`);
      const findRow = (text) => `[...document.querySelectorAll('#opt-glossary-list .data-row')].find((r) => r.textContent.includes(${JSON.stringify(text)}))`;
      await waitUntil(() => evalOpt(`Boolean(${findRow('E2E-Term')})`), 5000);
      await evalOpt(`${findRow('E2E-Term')}.querySelector('.row-actions .btn-outline').click()`);
      await evalOpt(`(() => {
        const inputs = document.querySelectorAll('#opt-glossary-list .glossary-edit input');
        inputs[1].value = '端到端二';
        inputs[1].dispatchEvent(new Event('input'));
        document.querySelector('#opt-glossary-list .row-actions .btn-ink').click();
      })()`);
      const edited = await waitUntil(
        () => evalOpt(`(() => { const r = ${findRow('E2E-Term')}; return r && !r.querySelector('input') && r.textContent.includes('端到端二') ? true : null; })()`),
        5000,
      );
      assert.equal(edited, true);
      await evalOpt(`${findRow('E2E-Term')}.querySelector('.btn-ghost-danger').click()`);
      await waitUntil(() => evalOpt(`${findRow('E2E-Term')} ? null : true`), 5000);

      // Verify three-state lifecycle UI on downloaded vs un-downloaded models:
      // 1) Enable downloaded HY-MT 1.8B -> loads resident into VRAM
      await evalOpt(`(() => {
        const card = document.querySelector('[data-model-card="hy-mt-1.8b"]');
        const enableBtn = card?.querySelector('.btn-model-enable');
        if (enableBtn) enableBtn.click();
      })()`);
      const residentSnap = await waitUntil(async () => {
        return evalOpt(`(() => {
          const card = document.querySelector('[data-model-card="hy-mt-1.8b"]');
          const qwenCard = document.querySelector('[data-model-card="qwen3-0.6b"]');
          const tgCard = document.querySelector('[data-model-card="translategemma-4b"]');
          const pill = card?.querySelector('.state-pill')?.textContent || '';
          if (!pill.includes('常驻显存')) return null;
          return {
            hyPill: pill,
            hyHasUnload: Boolean(card?.querySelector('.btn-model-unload')),
            hyHasDelete: Boolean(card?.querySelector('.btn-model-delete')),
            qwenHasEnable: Boolean(qwenCard?.querySelector('.btn-model-enable')),
            qwenHasUnload: Boolean(qwenCard?.querySelector('.btn-model-unload')),
            qwenHasDelete: Boolean(qwenCard?.querySelector('.btn-model-delete')),
            qwenPill: qwenCard?.querySelector('.state-pill')?.textContent || '',
            tgPill: tgCard?.querySelector('.state-pill')?.textContent || '',
            tgHasUnload: Boolean(tgCard?.querySelector('.btn-model-unload')),
            tgHasDelete: Boolean(tgCard?.querySelector('.btn-model-delete')),
            residentLabel: document.getElementById('sb-resident-count')?.textContent || '',
          };
        })()`);
      }, 30000);
      assert.equal(residentSnap.hyHasUnload, true);
      assert.equal(residentSnap.hyHasDelete, true);
      assert.equal(residentSnap.qwenHasEnable, true);
      // 是否已下载取决于测试 profile 的缓存
      const qwenDownloaded = !residentSnap.qwenPill.includes('未下载');
      assert.equal(residentSnap.qwenHasUnload, qwenDownloaded);
      assert.equal(residentSnap.qwenHasDelete, qwenDownloaded);
      const tgDownloaded = !residentSnap.tgPill.includes('未下载');
      assert.equal(residentSnap.tgHasUnload, tgDownloaded);
      assert.equal(residentSnap.tgHasDelete, tgDownloaded);
      assert.match(residentSnap.residentLabel, /1 \/ /);

      // Capture live Options page showing resident (HY-MT 1.8B) + unloaded-cached (Qwen3 0.6B)
      if (process.env.INKTRANS_OPTIONS_SHOT) {
        await evalOpt(`document.querySelector('[data-model-card="qwen3-0.6b"]')?.scrollIntoView({ block: 'start' })`);
        await new Promise((r) => setTimeout(r, 300));
        const shot = await client.send('Page.captureScreenshot', { format: 'png' }, optSession);
        fs.writeFileSync(process.env.INKTRANS_OPTIONS_SHOT, Buffer.from(shot.data, 'base64'));
      }

      // 2) Verify Delete two-step inline confirmation arms and cancels cleanly without wiping cache
      await evalOpt(`document.querySelector('[data-model-card="hy-mt-1.8b"] .btn-model-delete').click()`);
      const deleteArmed = await evalOpt(`({
        hasConfirm: Boolean(document.querySelector('[data-model-card="hy-mt-1.8b"] .btn-model-delete-confirm')),
        hasCancel: Boolean(document.querySelector('[data-model-card="hy-mt-1.8b"] .btn-model-delete-cancel')),
      })`);
      assert.equal(deleteArmed.hasConfirm, true);
      assert.equal(deleteArmed.hasCancel, true);
      await evalOpt(`document.querySelector('[data-model-card="hy-mt-1.8b"] .btn-model-delete-cancel').click()`);

      // 3) Click Unload on HY-MT 1.8B -> frees VRAM & removes from enabled, while preserving local disk cache
      await evalOpt(`document.querySelector('[data-model-card="hy-mt-1.8b"] .btn-model-unload').click()`);
      const unloadedSnap = await waitUntil(async () => {
        return evalOpt(`(() => {
          const card = document.querySelector('[data-model-card="hy-mt-1.8b"]');
          const pill = card?.querySelector('.state-pill')?.textContent || '';
          const res = document.getElementById('sb-resident-count')?.textContent || '';
          if (!pill.includes('已卸载') || !res.includes('0 /')) return null;
          return { pill, res };
        })()`);
      }, 10000);
      assert.match(unloadedSnap.pill, /已卸载/);
      const afterUnloadState = await evalPanel(`chrome.runtime.sendMessage({ type: 'GET_STATE' })`);
      assert.equal(afterUnloadState.data.allModelsStatus.loadedModelIds.length, 0);
      assert.equal(afterUnloadState.data.allModelsStatus.models['hy-mt-1.8b'].cached, true);
      assert.equal(afterUnloadState.data.settings.enabledLocalModels.includes('hy-mt-1.8b'), false);

      // Click Scenes tab and apply Pro dual-model preset (enables both hy-mt-1.8b & translategemma-4b)
      await evalOpt(`(() => {
        document.querySelector('[data-section="scenes"]').click();
        document.getElementById('preset-pro').click();
      })()`);
      await new Promise((r) => setTimeout(r, 400));

      if (process.env.INKTRANS_SCENES_SHOT) {
        const shot = await client.send('Page.captureScreenshot', { format: 'png' }, optSession);
        fs.writeFileSync(process.env.INKTRANS_SCENES_SHOT, Buffer.from(shot.data, 'base64'));
      }

      // Click About & Tip tab and verify reward QR shows when present and auto-hides when missing
      await evalOpt(`document.querySelector('[data-section="about"]').click()`);
      const rewardVisible = await waitUntil(async () => {
        return evalOpt(`(() => {
          const card = document.getElementById('reward-card');
          const img = document.getElementById('reward-img');
          if (!img || !img.complete || img.naturalWidth === 0) return null;
          return { hidden: card.hidden, width: img.naturalWidth };
        })()`);
      }, 5000);
      assert.equal(rewardVisible.hidden, false);
      assert.ok(rewardVisible.width > 100);

      if (process.env.INKTRANS_ABOUT_SHOT) {
        await new Promise((r) => setTimeout(r, 250));
        const shot = await client.send('Page.captureScreenshot', { format: 'png' }, optSession);
        fs.writeFileSync(process.env.INKTRANS_ABOUT_SHOT, Buffer.from(shot.data, 'base64'));
      }

      await evalOpt(`document.getElementById('reward-img').src = './assets/missing-reward.png'`);
      const hiddenWhenMissing = await waitUntil(async () => {
        return evalOpt(`document.getElementById('reward-card').hidden === true`);
      }, 3000);
      assert.equal(hiddenWhenMissing, true);
      await evalOpt(`document.getElementById('reward-img').src = './assets/reward.png'`);
      const restoredWhenPresent = await waitUntil(async () => {
        return evalOpt(`document.getElementById('reward-card').hidden === false`);
      }, 3000);
      assert.equal(restoredWhenPresent, true);

      const afterPreset = await evalPanel(`chrome.runtime.sendMessage({ type: 'GET_STATE' })`);
      assert.equal(afterPreset.ok, true);
      assert.equal(afterPreset.data.settings.enabledLocalModels.includes('hy-mt-1.8b'), true);
      assert.equal(afterPreset.data.settings.enabledLocalModels.includes('translategemma-4b'), true);
      assert.equal(afterPreset.data.settings.sceneEngines.page, 'chrome');
      assert.equal(afterPreset.data.settings.sceneEngines.selection, 'hy-mt-1.8b');
      assert.equal(afterPreset.data.settings.sceneEngines.panel, 'translategemma-4b');
      assert.equal(afterPreset.data.allModelsStatus.models['hy-mt-1.8b'].cached, true);

      // Real Kokoro-82M neural TTS synthesis inside Offscreen Worker + Web Audio playback
      const speakRes = await evalPanel(`
        chrome.runtime.sendMessage({
          type: 'KOKORO_SPEAK',
          text: 'Hello! InkTrans runs Kokoro neural voice locally inside Chrome.',
          voice: 'af_heart',
          speed: 1.0,
        })
      `);
      assert.equal(speakRes.ok, true, `KOKORO_SPEAK failed: ${JSON.stringify(speakRes)}`);
      assert.equal(speakRes.data.sampleRate, 24000);
      assert.ok(speakRes.data.audioSec > 1.0, `Expected >1s audio, got ${speakRes.data.audioSec}s`);
      console.log(
        `    [Kokoro-82M real stats] synth=${speakRes.data.durationMs}ms, audio=${speakRes.data.audioSec}s @ ${speakRes.data.sampleRate}Hz`,
      );

      // Verify clean stop and unload
      const stopRes = await evalPanel(`chrome.runtime.sendMessage({ type: 'KOKORO_STOP' })`);
      assert.equal(stopRes.ok, true);
      const unloadRes = await evalPanel(`chrome.runtime.sendMessage({ type: 'KOKORO_UNLOAD' })`);
      assert.equal(unloadRes.ok, true);
      assert.equal(unloadRes.data.state, 'idle');
      assert.equal(unloadRes.data.cached, true);

      // Verify restricted-tab fallback opens Options tab instead of a standalone popup window
      const fallbackRes = await evalPanel(
        `chrome.runtime.sendMessage({ type: 'TOGGLE_FLOATING_PANEL', tabId: 999999 })`,
      );
      assert.equal(fallbackRes.ok, true);
      assert.equal(fallbackRes.data.mode, 'options');
    })();

    // Scenario 10: Blur translation mask & subtitle SRT/Markdown export
    await check('Scenario 10: Blur mask mode blurs translations until clicked and subtitle export produces valid SRT/MD', async () => {
      // Enable blur mode and verify attribute on translated test page
      await evalPanel(`
        chrome.runtime.sendMessage({
          type: 'UPDATE_SETTINGS',
          patch: { bilingualBlurMode: true, engine: 'chrome', sceneEngines: { page: 'inherit', selection: 'inherit', input: 'inherit', subtitle: 'inherit', panel: 'inherit' } }
        })
      `);
      await waitUntil(() => evalPage(`document.documentElement.dataset.inktransBlur === '1'`), 5000);
      const revealedOk = await evalPage(`(() => {
        const el = document.querySelector('inktrans-bilingual');
        if (!el) return false;
        el.click();
        return el.classList.contains('inktrans-revealed');
      })()`);
      assert.equal(revealedOk, true);

      // Restore blur mode off
      await evalPanel(`chrome.runtime.sendMessage({ type: 'UPDATE_SETTINGS', patch: { bilingualBlurMode: false } })`);
      await waitUntil(() => evalPage(`!document.documentElement.dataset.inktransBlur`), 5000);

      // Re-activate fixture page tab (Scenario 9 activated Options tab)
      await client.send('Target.activateTarget', { targetId: pageTargetId });
      await new Promise((r) => setTimeout(r, 250));

      // Verify subtitle export API from the active test page (which captured video subtitles in Scenario 5)
      const srtRes = await evalPanel(`chrome.runtime.sendMessage({ type: 'EXPORT_PAGE_SUBTITLES', format: 'srt' })`);
      assert.equal(srtRes.ok, true, `SRT export failed: ${JSON.stringify(srtRes)}`);
      assert.equal(srtRes.data.ok, true);
      assert.ok(srtRes.data.cueCount >= 1, `Expected cueCount >= 1, got ${JSON.stringify(srtRes.data)}`);
      assert.match(srtRes.data.content, /00:00:\d\d,\d\d\d --> 00:00:\d\d,\d\d\d/);

      const mdRes = await evalPanel(`chrome.runtime.sendMessage({ type: 'EXPORT_PAGE_SUBTITLES', format: 'md' })`);
      assert.equal(mdRes.ok, true, `MD export failed: ${JSON.stringify(mdRes)}`);
      assert.equal(mdRes.data.ok, true);
      assert.match(mdRes.data.content, /^# /);
    })();

    // Scenario 11: Vocabulary notebook, batch glossary import, JSON backup/restore & loopback URL guard
    await check('Scenario 11: Vocab save, batch glossary import, JSON backup merge, and loopback-only URL guard', async () => {
      const vocabAddRes = await evalPanel(`
        chrome.runtime.sendMessage({
          type: 'VOCAB_ADD',
          item: {
            word: 'ephemeral',
            translation: '短暂的',
            context: 'An ephemeral cache is cleared after closing the tab.',
            sourceLang: 'en',
            targetLang: 'zh',
            pageTitle: 'Local Browser Translation Guide',
            pageUrl: 'http://127.0.0.1/guide'
          }
        })
      `);
      assert.equal(vocabAddRes.ok, true);
      assert.ok(vocabAddRes.data.some((v) => v.word === 'ephemeral'));

      // Open options page directly on Glossary / Vocab / Backup section
      const { targetId: dataTargetId } = await client.send('Target.createTarget', {
        url: `chrome-extension://${extId}/options.html`,
      });
      const { sessionId: dataSession } = await client.send('Target.attachToTarget', {
        targetId: dataTargetId,
        flatten: true,
      });
      await client.send('Runtime.enable', {}, dataSession);
      await client.send('Page.enable', {}, dataSession);
      await client.send('Target.activateTarget', { targetId: dataTargetId });

      const evalData = async (expr) => {
        const r = await client.send(
          'Runtime.evaluate',
          { expression: expr, awaitPromise: true, returnByValue: true },
          dataSession,
        );
        if (r.exceptionDetails) {
          throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
        }
        return r.result?.value;
      };

      // Verify loopback guard rejects cloud URL immediately in Models section
      await waitUntil(() => evalData(`Boolean(document.getElementById('opt-local-openai-url'))`), 5000);
      await evalData(`(() => {
        document.getElementById('opt-local-openai-url').value = 'https://api.openai.com/v1';
        document.getElementById('btn-local-openai-detect').click();
      })()`);
      const guardMsg = await waitUntil(
        () => evalData(`document.getElementById('local-openai-status')?.textContent?.trim() || null`),
        3000,
      );
      assert.match(guardMsg, /回环|loopback/i);
      // Restore default Ollama preset
      await evalData(`document.getElementById('btn-preset-ollama').click()`);

      // Switch to Data (Glossary / Vocab / Backup) section & test batch glossary import
      await evalData(`document.querySelector('[data-section="data"]').click()`);
      await evalData(`(() => {
        document.getElementById('btn-gloss-batch-toggle').click();
        document.getElementById('txt-gloss-batch').value = 'WebGPU = 网页图形接口\\nKV Cache -> 键值缓存';
        document.getElementById('btn-gloss-batch-apply').click();
      })()`);

      const dataSnap = await waitUntil(async () => {
        return evalData(`(() => {
          const glossText = document.getElementById('opt-glossary-list')?.textContent || '';
          const vocabText = document.getElementById('opt-vocab-list')?.textContent || '';
          if (!glossText.includes('KV Cache') || !vocabText.includes('ephemeral')) return null;
          return { glossText, vocabText };
        })()`);
      }, 5000);
      assert.ok(dataSnap.glossText.includes('WebGPU'));
      assert.ok(dataSnap.vocabText.includes('短暂的'));

      // Verify backup JSON merge import via background message
      const backupPayload = JSON.stringify({
        app: 'inktrans',
        schemaVersion: 1,
        exportedAt: new Date().toISOString(),
        settings: { translationStyle: 'tech' },
        glossary: [{ id: 'g_bkp_1', source: 'Loopback', target: '本地回环' }],
        vocab: [{
          id: 'v_bkp_1',
          word: 'idempotent',
          translation: '幂等的',
          context: 'PUT requests should be idempotent.',
          sourceLang: 'en',
          targetLang: 'zh',
          pageTitle: 'HTTP RFC',
          pageUrl: 'https://example.com/rfc',
          createdAt: Date.now(),
        }],
        history: [],
      });
      const impRes = await evalData(`chrome.runtime.sendMessage({ type: 'IMPORT_BACKUP', rawJson: ${JSON.stringify(backupPayload)}, mode: 'merge' })`);
      assert.equal(impRes.ok, true);
      assert.equal(impRes.data.settings.translationStyle, 'tech');
      assert.ok(impRes.data.glossary.some((g) => g.source === 'Loopback'));
      assert.ok(impRes.data.vocab.some((v) => v.word === 'idempotent'));

      if (process.env.INKTRANS_DATA_SHOT) {
        await new Promise((r) => setTimeout(r, 300));
        const shot = await client.send('Page.captureScreenshot', { format: 'png' }, dataSession);
        fs.writeFileSync(process.env.INKTRANS_DATA_SHOT, Buffer.from(shot.data, 'base64'));
      }
    })();

    // Scenario 12: 100% Local Bilingual PDF Reader (pdf.html)
    await check('Scenario 12: Local PDF Reader renders PDF canvas, extracts paragraphs, and translates side-by-side locally', async () => {
      // Construct a minimal spec-compliant PDF-1.4 document using standard Helvetica font
      const stream = [
        'BT',
        '/F1 18 Tf',
        '72 720 Td',
        '(Local Privacy-First Translation) Tj',
        '/F1 11 Tf',
        '0 -32 Td',
        '(InkTrans translates documents locally inside your browser.) Tj',
        '0 -16 Td',
        '(No paragraph is ever uploaded to any cloud server.) Tj',
        '0 -32 Td',
        '(Side-by-side bilingual layout keeps original figures intact.) Tj',
        'ET',
      ].join('\n');
      const objects = [
        '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
        '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
        '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>\nendobj\n',
        '4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
        `5 0 obj\n<< /Length ${Buffer.byteLength(stream, 'utf8')} >>\nstream\n${stream}\nendstream\nendobj\n`,
      ];
      let pdfStr = '%PDF-1.4\n';
      const offsets = [0];
      for (const obj of objects) {
        offsets.push(Buffer.byteLength(pdfStr, 'utf8'));
        pdfStr += obj;
      }
      const xrefOffset = Buffer.byteLength(pdfStr, 'utf8');
      pdfStr += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
      for (let i = 1; i <= objects.length; i++) {
        pdfStr += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
      }
      pdfStr += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
      const pdfBase64 = Buffer.from(pdfStr, 'utf8').toString('base64');

      const { targetId: pdfTargetId } = await client.send('Target.createTarget', {
        url: `chrome-extension://${extId}/pdf.html`,
      });
      const { sessionId: pdfSession } = await client.send('Target.attachToTarget', {
        targetId: pdfTargetId,
        flatten: true,
      });
      await client.send('Runtime.enable', {}, pdfSession);
      await client.send('Page.enable', {}, pdfSession);
      await client.send('Target.activateTarget', { targetId: pdfTargetId });

      const evalPdf = async (expr) => {
        const r = await client.send(
          'Runtime.evaluate',
          { expression: expr, awaitPromise: true, returnByValue: true },
          pdfSession,
        );
        if (r.exceptionDetails) {
          throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
        }
        return r.result?.value;
      };

      // Wait for pdf.js module init() & bindEvents() to complete (target-lang options populated)
      await waitUntil(() => evalPdf(`document.querySelectorAll('#sel-target-lang option').length > 5`), 8000);

      // Feed synthetic PDF file into #file-input via DataTransfer
      await evalPdf(`(() => {
        const bin = atob(${JSON.stringify(pdfBase64)});
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        const file = new File([bytes], 'inktrans-paper.pdf', { type: 'application/pdf' });
        const dt = new DataTransfer();
        dt.items.add(file);
        const input = document.getElementById('file-input');
        input.files = dt.files;
        input.dispatchEvent(new Event('change', { bubbles: true }));
      })()`);

      let pdfLoaded;
      try {
        pdfLoaded = await waitUntil(async () => {
          return evalPdf(`(() => {
            const canvas = document.getElementById('pdf-canvas');
            const cards = document.querySelectorAll('.para-card');
            if (!canvas || canvas.width < 100 || cards.length < 3) return null;
            return {
              width: canvas.width,
              height: canvas.height,
              cardCount: cards.length,
              firstSrc: cards[0].querySelector('.para-src')?.textContent || '',
            };
          })()`);
        }, 15000);
      } catch (err) {
        const diag = await evalPdf(`({
          status: document.getElementById('status-text')?.textContent,
          canvasW: document.getElementById('pdf-canvas')?.width,
          cards: document.querySelectorAll('.para-card').length,
          workspaceHidden: document.getElementById('workspace')?.classList.contains('hidden'),
        })`);
        throw new Error(`Scenario 12 load failed: ${err.message} diag=${JSON.stringify(diag)}`);
      }
      assert.ok(pdfLoaded.cardCount >= 3);
      assert.match(pdfLoaded.firstSrc, /Local Privacy-First Translation/);

      // Trigger local translation of current page
      await evalPdf(`document.getElementById('btn-translate-page').click()`);
      const pdfTranslated = await waitUntil(async () => {
        return evalPdf(`(() => {
          const trans = [...document.querySelectorAll('.para-tgt:not(.pending):not(.error)')].map((el) => el.textContent?.trim() || '');
          if (trans.length < 3) return null;
          if (!trans.every((t) => /[\\u4e00-\\u9fff]/.test(t))) return null;
          return trans;
        })()`);
      }, 20000);
      assert.ok(pdfTranslated.length >= 3);

      // Capture real screenshot of the rendered & translated bilingual PDF reader!
      if (process.env.INKTRANS_PDF_SHOT) {
        await new Promise((r) => setTimeout(r, 300));
        const shot = await client.send('Page.captureScreenshot', { format: 'png' }, pdfSession);
        fs.writeFileSync(process.env.INKTRANS_PDF_SHOT, Buffer.from(shot.data, 'base64'));
      }
    })();

    console.log(`\nAll ${passed}/17 E2E checks passed with zero uncaught errors.`);
  } finally {
    if (client) client.close();
    chrome.kill('SIGTERM');
    server.close();
  }
}

run().catch((err) => {
  console.error('E2E FAILED:', err);
  process.exit(1);
});
