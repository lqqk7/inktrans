import { shouldSkipTranslation } from '../shared/languages.js';
import { isLocalModelId } from '../shared/models.js';
import { resolveEngineForScene } from '../shared/rules.js';
import {
  cleanCueText,
  findActiveCueIndex,
  mergeSubtitleCues,
  parseTimedTextPayload,
  type SubtitleCue,
} from '../shared/subtitles.js';
import type { InkTransSettings, TranslateResult } from '../shared/types.js';

const SUBTITLE_HOST_ID = 'inktrans-subtitle-host';
const YT_HIDE_STYLE_ID = 'inktrans-yt-caption-hide';
const YT_BTN_ID = 'inktrans-yt-btn';
const PREFETCH_AHEAD = 6;

interface ManagedHtmlTrack {
  track: TextTrack;
  originalMode: TextTrackMode;
}

export class SubtitleTranslator {
  private settings: InkTransSettings;
  private isYouTube: boolean;
  private pageOverrideEnabled: boolean | null = null;

  // Shadow DOM overlay
  private host: HTMLElement | null = null;
  private shadow: ShadowRoot | null = null;
  private boxEl: HTMLDivElement | null = null;
  private translatedLineEl: HTMLDivElement | null = null;
  private originalLineEl: HTMLDivElement | null = null;

  // Active video & cues
  private activeVideo: HTMLVideoElement | null = null;
  private cues: SubtitleCue[] = [];
  private currentVideoId = '';
  private sourceTrackLang = 'auto';
  private lastRenderedCueId = '';
  private lastDomCaptionText = '';
  private domDebounceTimer: ReturnType<typeof setTimeout> | null = null;

  // Translation cache & prefetch queue
  private translations = new Map<string, string>();
  private inFlight = new Set<string>();
  private pendingQueue: Array<{ text: string; key: string; cueIdx: number }> = [];
  private activeRequests = 0;

  // Observers & HTML5 track bookkeeping
  private observedVideos = new WeakSet<HTMLVideoElement>();
  private managedTracks = new WeakMap<HTMLVideoElement, ManagedHtmlTrack>();
  private videoScanObserver: MutationObserver | null = null;
  private ytDomObserver: MutationObserver | null = null;

  constructor(settings: InkTransSettings) {
    this.settings = settings;
    this.isYouTube = /(^|\.)youtube\.com$/i.test(location.hostname);
    this.init();
  }

  public isEnabled(): boolean {
    return this.pageOverrideEnabled ?? this.settings.subtitleEnabled !== false;
  }

  public updateSettings(next: InkTransSettings) {
    const modeOrSizeChanged =
      next.subtitleDisplayMode !== this.settings.subtitleDisplayMode ||
      next.subtitleFontSize !== this.settings.subtitleFontSize;
    const enabledChanged = next.subtitleEnabled !== this.settings.subtitleEnabled;
    const engineOrLangChanged =
      resolveEngineForScene(next, 'subtitle') !== resolveEngineForScene(this.settings, 'subtitle') ||
      next.targetLang !== this.settings.targetLang;

    this.settings = next;
    if (enabledChanged && this.pageOverrideEnabled === null) {
      this.syncEnabledState();
    }
    if (modeOrSizeChanged) {
      this.applyOverlayStyles();
    }
    if (engineOrLangChanged) {
      this.pendingQueue = [];
      this.lastRenderedCueId = '';
      if (this.activeVideo) {
        this.onPlaybackTick(this.activeVideo);
      }
    }
  }

  public toggleForCurrentPage(): boolean {
    const next = !this.isEnabled();
    this.pageOverrideEnabled = next;
    this.syncEnabledState();
    return next;
  }

  public getState() {
    return {
      enabled: this.isEnabled(),
      isYouTube: this.isYouTube,
      cueCount: this.cues.length,
      hasActiveVideo: Boolean(this.activeVideo),
    };
  }

  private init() {
    this.bindWindowEvents();
    this.scanVideos();

    this.videoScanObserver = new MutationObserver(() => {
      this.scanVideos();
      if (this.isYouTube) {
        this.ensureYouTubeControlButton();
        this.attachYouTubeDomFallback();
      }
    });
    if (document.body) {
      this.videoScanObserver.observe(document.body, { childList: true, subtree: true });
    }

    if (this.isYouTube) {
      this.ensureYouTubeControlButton();
      this.attachYouTubeDomFallback();
      // Request replay in case youtube-hook captured timedtext before content.js mounted
      window.postMessage(
        { source: 'inktrans-content', type: 'REQUEST_LAST_TIMEDTEXT' },
        '*',
      );
    }
  }

  private bindWindowEvents() {
    // Receive timedtext payloads captured by youtube-hook.js (or E2E tests)
    window.addEventListener('message', (event: MessageEvent) => {
      if (event.source !== window) return;
      const data = event.data;
      if (data?.source !== 'inktrans-yt-hook' || data?.type !== 'TIMEDTEXT_CAPTURED') return;
      if (typeof data.body !== 'string') return;

      const parsed = parseTimedTextPayload(data.body);
      if (!parsed.length) return;

      this.currentVideoId = String(data.videoId || '');
      this.sourceTrackLang = String(data.lang || 'auto');
      this.cues = mergeSubtitleCues(parsed);
      this.pendingQueue = [];
      this.lastRenderedCueId = '';

      const video = this.findPrimaryVideo();
      if (video) {
        this.attachVideo(video);
        this.syncEnabledState();
        this.onPlaybackTick(video);
      }
    });

    // YouTube SPA navigation resets cue timeline
    window.addEventListener('yt-navigate-finish', () => {
      this.cues = [];
      this.pendingQueue = [];
      this.lastRenderedCueId = '';
      this.lastDomCaptionText = '';
      this.hideSubtitleBox();
      this.setYouTubeNativeCaptionsHidden(false);
      this.ensureYouTubeControlButton();
    });

    const reposition = () => this.repositionOverlay();
    window.addEventListener('resize', reposition, { passive: true });
    window.addEventListener('scroll', reposition, { passive: true });
    document.addEventListener('fullscreenchange', () => {
      this.mountHostForFullscreen();
      this.repositionOverlay();
    });
  }

  private findPrimaryVideo(): HTMLVideoElement | null {
    const videos = Array.from(document.querySelectorAll<HTMLVideoElement>('video'));
    if (!videos.length) return null;
    // Prefer currently playing or largest visible video
    let best: HTMLVideoElement | null = null;
    let bestScore = -1;
    for (const v of videos) {
      const r = v.getBoundingClientRect();
      const area = r.width * r.height;
      const score = area + (v.paused ? 0 : 1_000_000);
      if (score > bestScore) {
        bestScore = score;
        best = v;
      }
    }
    return best;
  }

  private scanVideos() {
    const videos = document.querySelectorAll<HTMLVideoElement>('video');
    videos.forEach((video) => this.attachVideo(video));
  }

  private attachVideo(video: HTMLVideoElement) {
    if (this.observedVideos.has(video)) {
      if (!this.activeVideo) this.activeVideo = video;
      return;
    }
    this.observedVideos.add(video);
    if (!this.activeVideo) this.activeVideo = video;

    video.addEventListener('timeupdate', () => {
      this.activeVideo = video;
      this.onPlaybackTick(video);
    });
    video.addEventListener('seeked', () => {
      this.activeVideo = video;
      this.pendingQueue = [];
      this.lastRenderedCueId = '';
      this.onPlaybackTick(video);
    });
    video.addEventListener('play', () => {
      this.activeVideo = video;
      this.syncEnabledState();
      this.onPlaybackTick(video);
    });

    if (!this.isYouTube) {
      this.bindHtml5TextTracks(video);
    }
  }

  private bindHtml5TextTracks(video: HTMLVideoElement) {
    const inspectTracks = () => {
      const tracks = Array.from(video.textTracks || []);
      const candidate =
        tracks.find(
          (t) =>
            (t.kind === 'subtitles' || t.kind === 'captions') &&
            (t.mode === 'showing' || t.mode === 'hidden'),
        ) ||
        tracks.find((t) => t.kind === 'subtitles' || t.kind === 'captions');

      if (!candidate) return;

      const existing = this.managedTracks.get(video);
      if (!existing || existing.track !== candidate) {
        this.managedTracks.set(video, {
          track: candidate,
          originalMode: candidate.mode === 'disabled' ? 'showing' : candidate.mode,
        });

        candidate.addEventListener('cuechange', () => {
          this.activeVideo = video;
          this.syncCuesFromHtmlTrack(candidate);
          this.onPlaybackTick(video);
        });
      }

      if (this.isEnabled() && candidate.mode === 'showing') {
        candidate.mode = 'hidden';
      }
      this.syncCuesFromHtmlTrack(candidate);
      if (this.cues.length > 0) {
        this.onPlaybackTick(video);
      }
    };

    inspectTracks();
    video.textTracks?.addEventListener('addtrack', inspectTracks);
    video.textTracks?.addEventListener('change', inspectTracks);
    video.addEventListener('loadedmetadata', inspectTracks);
    // Also listen for <track> load events on child elements
    video.querySelectorAll('track').forEach((trackEl) => {
      trackEl.addEventListener('load', inspectTracks);
    });
  }

  private syncCuesFromHtmlTrack(track: TextTrack) {
    const list = track.cues;
    if (!list || list.length === 0) return;

    const extracted: SubtitleCue[] = [];
    for (let i = 0; i < list.length; i++) {
      const rawCue = list[i] as VTTCue;
      const text = cleanCueText(rawCue.text || '');
      if (!text) continue;
      extracted.push({
        id: `html_${i}_${Math.round(rawCue.startTime * 1000)}`,
        startMs: Math.round(rawCue.startTime * 1000),
        endMs: Math.round(rawCue.endTime * 1000),
        text,
      });
    }
    if (extracted.length > 0) {
      this.sourceTrackLang = track.language || 'auto';
      this.cues = extracted;
    }
  }

  private attachYouTubeDomFallback() {
    if (this.ytDomObserver) return;
    const container = document.querySelector('.ytp-caption-window-container');
    if (!container) return;

    this.ytDomObserver = new MutationObserver(() => {
      if (!this.isEnabled()) return;
      // Only use DOM fallback when no timedtext cue track has been captured
      if (this.cues.length > 0) return;

      const segments = Array.from(
        container.querySelectorAll<HTMLElement>('.ytp-caption-segment'),
      );
      const rawText = cleanCueText(segments.map((s) => s.textContent || '').join(' '));
      if (!rawText) {
        this.hideSubtitleBox();
        this.lastDomCaptionText = '';
        return;
      }
      if (rawText === this.lastDomCaptionText) return;
      this.lastDomCaptionText = rawText;

      if (this.domDebounceTimer) clearTimeout(this.domDebounceTimer);
      this.domDebounceTimer = setTimeout(() => {
        void this.renderAndTranslateAdHocText(rawText);
      }, 110);
    });

    this.ytDomObserver.observe(container, {
      childList: true,
      subtree: true,
      characterData: true,
    });
  }

  private async renderAndTranslateAdHocText(text: string) {
    if (!this.isEnabled() || shouldSkipTranslation(text)) return;
    const key = this.cacheKey(text);
    const cached = this.translations.get(key);
    this.showSubtitle(text, cached ?? '...');
    if (cached !== undefined) return;

    const translated = await this.translateCueText(text, key);
    if (this.isEnabled() && this.lastDomCaptionText === text && translated) {
      this.showSubtitle(text, translated);
    }
  }

  private onPlaybackTick(video: HTMLVideoElement) {
    if (!this.isEnabled()) {
      this.hideSubtitleBox();
      return;
    }

    // For HTML5 tracks whose cues loaded lazily, check activeCues too
    if (!this.isYouTube && this.cues.length === 0) {
      const managed = this.managedTracks.get(video);
      if (managed) {
        this.syncCuesFromHtmlTrack(managed.track);
      }
    }

    if (this.cues.length === 0) return;

    const currentMs = Math.round(video.currentTime * 1000);
    const activeIdx = findActiveCueIndex(this.cues, currentMs);
    if (activeIdx === -1) {
      if (this.lastRenderedCueId !== '') {
        this.lastRenderedCueId = '';
        this.hideSubtitleBox();
      }
      return;
    }

    const cue = this.cues[activeIdx];
    const key = this.cacheKey(cue.text);
    const translated = this.translations.get(key);

    if (this.isYouTube) {
      this.setYouTubeNativeCaptionsHidden(true);
    }

    this.lastRenderedCueId = cue.id;
    this.showSubtitle(cue.text, translated ?? '...');

    // Schedule active cue + lookahead prefetch window
    this.schedulePrefetchWindow(activeIdx);
  }

  private schedulePrefetchWindow(activeIdx: number) {
    const end = Math.min(this.cues.length, activeIdx + 1 + PREFETCH_AHEAD);
    for (let i = activeIdx; i < end; i++) {
      const cue = this.cues[i];
      if (!cue || shouldSkipTranslation(cue.text)) continue;
      const key = this.cacheKey(cue.text);
      if (this.translations.has(key) || this.inFlight.has(key)) continue;
      if (this.pendingQueue.some((item) => item.key === key)) continue;
      this.pendingQueue.push({ text: cue.text, key, cueIdx: i });
    }
    // Prioritize cues closest to current playback index
    this.pendingQueue.sort((a, b) => a.cueIdx - b.cueIdx);
    void this.drainPrefetchQueue();
  }

  private async drainPrefetchQueue() {
    const subEngine = resolveEngineForScene(this.settings, 'subtitle');
    const maxConcurrency = isLocalModelId(subEngine) ? 1 : 3;
    while (this.isEnabled() && this.activeRequests < maxConcurrency && this.pendingQueue.length > 0) {
      const item = this.pendingQueue.shift()!;
      if (this.translations.has(item.key) || this.inFlight.has(item.key)) continue;
      this.activeRequests += 1;
      this.translateCueText(item.text, item.key)
        .then((translated) => {
          if (!this.isEnabled() || !translated || !this.activeVideo) return;
          const activeIdx = findActiveCueIndex(
            this.cues,
            Math.round(this.activeVideo.currentTime * 1000),
          );
          if (activeIdx !== -1 && this.cues[activeIdx].text === item.text) {
            this.showSubtitle(item.text, translated);
          }
        })
        .finally(() => {
          this.activeRequests -= 1;
          void this.drainPrefetchQueue();
        });
    }
  }

  private cacheKey(text: string): string {
    const subEngine = resolveEngineForScene(this.settings, 'subtitle');
    return `${subEngine}|${this.settings.targetLang}|${text}`;
  }

  private async translateCueText(text: string, key: string): Promise<string | null> {
    if (this.translations.has(key)) return this.translations.get(key)!;
    if (this.inFlight.has(key)) return null;
    this.inFlight.add(key);

    try {
      const subEngine = resolveEngineForScene(this.settings, 'subtitle');
      const resp = (await chrome.runtime.sendMessage({
        type: 'TRANSLATE',
        payload: {
          requestId: `sub_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          text,
          sourceLang: this.sourceTrackLang || 'auto',
          targetLang: this.settings.targetLang,
          engine: subEngine,
          scene: 'subtitle',
          stream: false,
          saveHistory: false,
          useGlossary: true,
        },
      })) as { ok: true; data: TranslateResult } | { ok: false; error: string };

      if (!resp || !resp.ok) return null;
      const out = resp.data.translatedText.trim();
      if (out) {
        this.translations.set(key, out);
        return out;
      }
      return null;
    } catch {
      return null;
    } finally {
      this.inFlight.delete(key);
    }
  }

  private syncEnabledState() {
    const enabled = this.isEnabled();
    this.updateYouTubeControlButtonState(enabled);

    if (!enabled) {
      this.hideSubtitleBox();
      this.setYouTubeNativeCaptionsHidden(false);
      // Restore managed HTML5 textTracks back to showing
      if (this.activeVideo) {
        const managed = this.managedTracks.get(this.activeVideo);
        if (managed && managed.track.mode === 'hidden') {
          managed.track.mode = managed.originalMode;
        }
      }
      return;
    }

    if (this.activeVideo && !this.isYouTube) {
      const managed = this.managedTracks.get(this.activeVideo);
      if (managed && managed.track.mode === 'showing') {
        managed.track.mode = 'hidden';
      }
    }
    if (this.activeVideo) {
      this.onPlaybackTick(this.activeVideo);
    }
  }

  private setYouTubeNativeCaptionsHidden(hide: boolean) {
    if (!this.isYouTube) return;
    const existing = document.getElementById(YT_HIDE_STYLE_ID);
    if (hide) {
      if (existing) return;
      const style = document.createElement('style');
      style.id = YT_HIDE_STYLE_ID;
      style.textContent = '.ytp-caption-window-container { opacity: 0 !important; pointer-events: none !important; }';
      document.head.appendChild(style);
    } else if (existing) {
      existing.remove();
    }
  }

  private ensureYouTubeControlButton() {
    if (!this.isYouTube) return;
    if (document.getElementById(YT_BTN_ID)) return;
    const rightControls = document.querySelector('.ytp-right-controls');
    if (!rightControls) return;

    const btn = document.createElement('button');
    btn.id = YT_BTN_ID;
    btn.className = 'ytp-button';
    btn.type = 'button';
    btn.title = '墨译：开启 / 关闭双语字幕';
    btn.style.cssText =
      'display:inline-flex;align-items:center;justify-content:center;width:44px;height:100%;position:relative;vertical-align:top;';
    btn.innerHTML = `
      <span style="font-size:13px;font-weight:700;color:#faf8f3;letter-spacing:0.02em;">墨</span>
      <span class="inktrans-yt-bar" style="position:absolute;bottom:9px;left:12px;right:12px;height:2.5px;background:#c9462e;transition:opacity 0.15s ease;"></span>
    `;
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.toggleForCurrentPage();
    });

    rightControls.insertBefore(btn, rightControls.firstChild);
    this.updateYouTubeControlButtonState(this.isEnabled());
  }

  private updateYouTubeControlButtonState(enabled: boolean) {
    const bar = document.querySelector<HTMLElement>(`#${YT_BTN_ID} .inktrans-yt-bar`);
    if (bar) {
      bar.style.opacity = enabled ? '1' : '0';
    }
  }

  private ensureOverlayHost() {
    if (this.host && this.shadow) return;

    this.host = document.createElement('div');
    this.host.id = SUBTITLE_HOST_ID;
    this.host.style.cssText =
      'position:fixed;left:0;top:0;width:0;height:0;z-index:2147483645;pointer-events:none;';
    this.shadow = this.host.attachShadow({ mode: 'open' });

    const style = document.createElement('style');
    style.textContent = `
      * {
        box-sizing: border-box;
        font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Segoe UI", sans-serif;
      }
      .sub-box {
        position: fixed;
        display: none;
        flex-direction: column;
        align-items: center;
        text-align: center;
        max-width: min(860px, 88vw);
        padding: 7px 15px 8px;
        background: rgba(16, 18, 23, 0.80);
        backdrop-filter: blur(8px);
        -webkit-backdrop-filter: blur(8px);
        border: 1px solid rgba(250, 248, 243, 0.12);
        color: #faf8f3;
        pointer-events: none;
        transform: translateX(-50%);
        line-height: 1.45;
      }
      .sub-translated {
        font-weight: 600;
        color: #faf8f3;
        text-shadow: 0 1px 2px rgba(0, 0, 0, 0.45);
      }
      .sub-original {
        margin-top: 3px;
        color: rgba(246, 242, 232, 0.76);
        font-weight: 400;
      }
      .sub-box[data-mode="target-only"] .sub-original {
        display: none;
      }
      .sub-box[data-size="sm"] .sub-translated { font-size: 16px; }
      .sub-box[data-size="sm"] .sub-original { font-size: 12.5px; }
      .sub-box[data-size="md"] .sub-translated { font-size: 20px; }
      .sub-box[data-size="md"] .sub-original { font-size: 14.5px; }
      .sub-box[data-size="lg"] .sub-translated { font-size: 25px; }
      .sub-box[data-size="lg"] .sub-original { font-size: 17px; }
    `;

    this.boxEl = document.createElement('div');
    this.boxEl.className = 'sub-box';
    this.translatedLineEl = document.createElement('div');
    this.translatedLineEl.className = 'sub-translated';
    this.originalLineEl = document.createElement('div');
    this.originalLineEl.className = 'sub-original';

    this.boxEl.appendChild(this.translatedLineEl);
    this.boxEl.appendChild(this.originalLineEl);
    this.shadow.appendChild(style);
    this.shadow.appendChild(this.boxEl);

    this.mountHostForFullscreen();
    this.applyOverlayStyles();
  }

  private mountHostForFullscreen() {
    if (!this.host) return;
    const container = document.fullscreenElement || document.documentElement;
    if (this.host.parentElement !== container) {
      container.appendChild(this.host);
    }
  }

  private applyOverlayStyles() {
    if (!this.boxEl) return;
    this.boxEl.setAttribute('data-mode', this.settings.subtitleDisplayMode || 'bilingual');
    this.boxEl.setAttribute('data-size', this.settings.subtitleFontSize || 'md');
  }

  private repositionOverlay() {
    if (!this.boxEl || !this.activeVideo || this.boxEl.style.display === 'none') return;
    const rect = this.activeVideo.getBoundingClientRect();
    if (rect.width < 100 || rect.height < 80) {
      this.boxEl.style.display = 'none';
      return;
    }

    const centerX = rect.left + rect.width / 2;
    const bottomInset = Math.min(84, Math.max(44, Math.round(rect.height * 0.11)));
    const bottomOffsetFromViewport = window.innerHeight - rect.bottom + bottomInset;

    this.boxEl.style.left = `${Math.round(centerX)}px`;
    this.boxEl.style.bottom = `${Math.max(16, Math.round(bottomOffsetFromViewport))}px`;
    this.boxEl.style.maxWidth = `${Math.round(rect.width * 0.88)}px`;
  }

  private showSubtitle(original: string, translated: string) {
    this.ensureOverlayHost();
    if (!this.boxEl || !this.translatedLineEl || !this.originalLineEl) return;

    this.mountHostForFullscreen();
    this.applyOverlayStyles();
    this.translatedLineEl.textContent = translated;
    this.originalLineEl.textContent = original;
    this.boxEl.style.display = 'flex';
    this.repositionOverlay();
  }

  private hideSubtitleBox() {
    if (this.boxEl) {
      this.boxEl.style.display = 'none';
    }
  }
}
