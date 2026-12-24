import { contentLocale, t } from '../i18n/content.js';
import { shouldSkipTranslation } from '../shared/languages.js';
import { isLocalModelId } from '../shared/models.js';
import { resolveEngineForScene } from '../shared/rules.js';
import {
  cleanCueText,
  exportSubtitlesAsMarkdown,
  exportSubtitlesAsSrt,
  findActiveCueIndex,
  getYouTubeVideoIdFromUrl,
  mergeSubtitleCues,
  parseTimedTextPayload,
  type SubtitleCue,
} from '../shared/subtitles.js';
import type { InkTransSettings, TranslateResult } from '../shared/types.js';

const SUBTITLE_HOST_ID = 'inktrans-subtitle-host';
const YT_HIDE_STYLE_ID = 'inktrans-yt-caption-hide';
const YT_BTN_ID = 'inktrans-yt-btn';
const PREFETCH_AHEAD = 6;
// 失败退避：失败后 10s 内不重试，最多尝试 3 次
const FAIL_RETRY_MS = 10_000;
const MAX_FAIL_COUNT = 3;

export class SubtitleTranslator {
  private settings: InkTransSettings;
  private appliedLocale = contentLocale();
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
  private failures = new Map<string, { count: number; retryAt: number }>();

  // Observers & HTML5 track bookkeeping
  private observedVideos = new WeakSet<HTMLVideoElement>();
  private managedTracks = new WeakMap<HTMLVideoElement, TextTrack>();
  private cueListenedTracks = new WeakSet<TextTrack>();
  private trackInspectors = new WeakMap<HTMLVideoElement, () => void>();
  // 被我们改成 hidden 的字幕轨及其原 mode，关闭时全部恢复
  private hiddenTracks = new Map<TextTrack, TextTrackMode>();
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
    if (this.appliedLocale !== contentLocale()) this.applyLocale();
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
    let translatedCount = 0;
    for (const cue of this.cues) {
      if (this.translations.has(this.cacheKey(cue.text))) translatedCount += 1;
    }
    return {
      enabled: this.isEnabled(),
      isYouTube: this.isYouTube,
      cueCount: this.cues.length,
      translatedCount,
      hasActiveVideo: Boolean(this.activeVideo),
    };
  }

  public exportSubtitles(format: 'srt' | 'md'): {
    ok: boolean;
    content: string;
    filename: string;
    cueCount: number;
    translatedCount: number;
  } {
    if (!this.cues.length) {
      return { ok: false, content: '', filename: '', cueCount: 0, translatedCount: 0 };
    }
    const byId = new Map<string, string>();
    let translatedCount = 0;
    for (const cue of this.cues) {
      const hit = this.translations.get(this.cacheKey(cue.text));
      if (hit) {
        byId.set(cue.id, hit);
        translatedCount += 1;
      }
    }
    const rawTitle = (document.title || 'subtitles')
      .replace(/ - YouTube$/i, '')
      .replace(/[\\/:*?"<>|]/g, '_')
      .trim()
      .slice(0, 60) || 'subtitles';
    const mode = this.settings.subtitleDisplayMode || 'bilingual';
    const content =
      format === 'srt'
        ? exportSubtitlesAsSrt(this.cues, byId, mode)
        : exportSubtitlesAsMarkdown(this.cues, byId, {
            title: document.title.replace(/ - YouTube$/i, ''),
            url: location.href,
            mode,
          });
    return {
      ok: true,
      content,
      filename: `${rawTitle}.${format}`,
      cueCount: this.cues.length,
      translatedCount,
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

      const msgVideoId = String(data.videoId || '');
      // YouTube 上字幕必须属于当前页面的视频，否则丢弃（避免预览/上一个视频串台）
      if (this.isYouTube && (!msgVideoId || msgVideoId !== getYouTubeVideoIdFromUrl(location.href))) {
        return;
      }

      const parsed = parseTimedTextPayload(data.body);
      if (!parsed.length) return;

      this.refreshActiveVideo();
      this.currentVideoId = msgVideoId;
      this.sourceTrackLang = String(data.lang || 'auto');
      this.cues = mergeSubtitleCues(parsed);
      this.pendingQueue = [];
      this.lastRenderedCueId = '';

      if (this.activeVideo) {
        this.syncEnabledState();
      }
    });

    // YouTube SPA navigation resets cue timeline
    window.addEventListener('yt-navigate-finish', () => {
      // 新视频的字幕可能先于导航完成到达，已绑定当前视频的字幕保留
      if (
        this.cues.length > 0 &&
        this.currentVideoId &&
        this.currentVideoId === getYouTubeVideoIdFromUrl(location.href)
      ) {
        this.ensureYouTubeControlButton();
        return;
      }
      this.currentVideoId = '';
      this.cues = [];
      this.pendingQueue = [];
      this.lastRenderedCueId = '';
      this.lastDomCaptionText = '';
      this.hideSubtitleBox();
      this.setYouTubeNativeCaptionsHidden(false);
      this.ensureYouTubeControlButton();
      // 导航前因 URL 未更新被丢弃的字幕，请求 hook 重放一次
      window.postMessage({ source: 'inktrans-content', type: 'REQUEST_LAST_TIMEDTEXT' }, '*');
    });

    const reposition = () => this.repositionOverlay();
    window.addEventListener('resize', reposition, { passive: true });
    window.addEventListener('scroll', reposition, { passive: true });
    document.addEventListener('fullscreenchange', () => {
      this.mountHostForFullscreen();
      this.repositionOverlay();
    });
  }

  // 主视频：YouTube 取主播放器；其他站点按 正在播放 > 未静音 > 面积 选择
  private findPrimaryVideo(): HTMLVideoElement | null {
    if (this.isYouTube) {
      const main =
        document.querySelector<HTMLVideoElement>('#movie_player video.html5-main-video') ||
        document.querySelector<HTMLVideoElement>('#movie_player video');
      if (main) return main;
    }
    const videos = Array.from(document.querySelectorAll<HTMLVideoElement>('video'));
    if (!videos.length) return null;
    let best: HTMLVideoElement | null = null;
    let bestScore = -1;
    for (const v of videos) {
      const r = v.getBoundingClientRect();
      const area = Math.min(r.width * r.height, 99_999_999);
      const playing = !v.paused && !v.ended;
      const audible = !v.muted && v.volume > 0;
      const score = ((playing ? 4 : 0) + (audible ? 2 : 0)) * 100_000_000 + area;
      if (score > bestScore) {
        bestScore = score;
        best = v;
      }
    }
    return best;
  }

  private refreshActiveVideo() {
    const best = this.findPrimaryVideo();
    if (best) this.attachVideo(best);
    this.setActiveVideo(best);
  }

  // 切换主视频：恢复旧视频被改动的字幕轨，并基于新视频重建 cues
  private setActiveVideo(next: HTMLVideoElement | null) {
    if (next === this.activeVideo) return;
    const prev = this.activeVideo;
    this.activeVideo = next;
    this.pendingQueue = [];
    this.lastRenderedCueId = '';
    this.hideSubtitleBox();
    if (this.isYouTube) return;
    if (prev) this.restoreHiddenTracks(prev);
    this.cues = [];
    if (next) this.trackInspectors.get(next)?.();
  }

  private scanVideos() {
    const videos = document.querySelectorAll<HTMLVideoElement>('video');
    videos.forEach((video) => this.attachVideo(video));
    if (!this.activeVideo || !this.activeVideo.isConnected) {
      this.refreshActiveVideo();
    }
  }

  private attachVideo(video: HTMLVideoElement) {
    if (this.observedVideos.has(video)) return;
    this.observedVideos.add(video);

    // 只处理主视频的播放事件，避免多视频串台
    video.addEventListener('timeupdate', () => {
      if (video !== this.activeVideo) return;
      this.onPlaybackTick(video);
    });
    video.addEventListener('seeked', () => {
      if (video !== this.activeVideo) return;
      this.pendingQueue = [];
      this.lastRenderedCueId = '';
      this.onPlaybackTick(video);
    });
    video.addEventListener('play', () => {
      this.refreshActiveVideo();
      if (video !== this.activeVideo) return;
      this.syncEnabledState();
    });
    video.addEventListener('volumechange', () => this.refreshActiveVideo());
    // 换片（src 变化）时清空旧字幕
    const onSourceReset = () => {
      if (video === this.activeVideo) this.resetCuesForSourceChange();
    };
    video.addEventListener('emptied', onSourceReset);
    video.addEventListener('loadstart', onSourceReset);

    if (!this.isYouTube) {
      this.bindHtml5TextTracks(video);
    }
  }

  private resetCuesForSourceChange() {
    // YouTube 上已绑定当前视频的字幕保留（字幕可能先于 loadstart 到达）
    if (
      this.isYouTube &&
      this.currentVideoId &&
      this.currentVideoId === getYouTubeVideoIdFromUrl(location.href)
    ) {
      return;
    }
    if (this.isYouTube) this.currentVideoId = '';
    this.cues = [];
    this.pendingQueue = [];
    this.lastRenderedCueId = '';
    this.lastDomCaptionText = '';
    this.hideSubtitleBox();
  }

  private hideTrack(track: TextTrack) {
    if (!this.hiddenTracks.has(track)) {
      this.hiddenTracks.set(track, track.mode);
    }
    track.mode = 'hidden';
  }

  private restoreHiddenTracks(video?: HTMLVideoElement) {
    const scope = video ? new Set(Array.from(video.textTracks || [])) : null;
    for (const [track, mode] of this.hiddenTracks) {
      if (scope && !scope.has(track)) continue;
      if (track.mode === 'hidden') track.mode = mode;
      this.hiddenTracks.delete(track);
    }
  }

  private bindHtml5TextTracks(video: HTMLVideoElement) {
    const inspectTracks = () => {
      const tracks = Array.from(video.textTracks || []).filter(
        (t) => t.kind === 'subtitles' || t.kind === 'captions',
      );
      // 不选 disabled 轨：用户在播放器里关掉字幕时不再显示译文
      const candidate =
        tracks.find((t) => t.mode === 'showing') || tracks.find((t) => t.mode === 'hidden');

      if (!candidate) {
        this.managedTracks.delete(video);
        if (video === this.activeVideo) {
          this.cues = [];
          this.pendingQueue = [];
          this.lastRenderedCueId = '';
          this.hideSubtitleBox();
        }
        return;
      }

      const prevTrack = this.managedTracks.get(video);
      this.managedTracks.set(video, candidate);
      if (!this.cueListenedTracks.has(candidate)) {
        this.cueListenedTracks.add(candidate);
        candidate.addEventListener('cuechange', () => {
          if (video !== this.activeVideo || this.managedTracks.get(video) !== candidate) return;
          this.syncCuesFromHtmlTrack(candidate);
          this.onPlaybackTick(video);
        });
      }

      // 非主视频只登记，不改动其字幕轨
      if (video !== this.activeVideo) return;

      if (this.isEnabled() && candidate.mode === 'showing') {
        this.hideTrack(candidate);
      }
      if (prevTrack && prevTrack !== candidate) {
        this.cues = [];
        this.pendingQueue = [];
        this.lastRenderedCueId = '';
      }
      this.syncCuesFromHtmlTrack(candidate);
      if (this.cues.length > 0) {
        this.onPlaybackTick(video);
      }
    };

    this.trackInspectors.set(video, inspectTracks);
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
    if (!this.isEnabled()) return;
    // 无需翻译的句子直接显示原文
    if (shouldSkipTranslation(text)) {
      this.showSubtitle(text, text);
      return;
    }
    const key = this.cacheKey(text);
    const cached = this.translations.get(key);
    if (cached !== undefined) {
      this.showSubtitle(text, cached);
      return;
    }
    // 失败过的句子显示原文；退避期内不重试
    this.showSubtitle(text, this.failures.has(key) ? text : '...');
    if (!this.canRetry(key)) return;

    const translated = await this.translateCueText(text, key);
    if (this.isEnabled() && this.lastDomCaptionText === text) {
      if (translated) {
        this.showSubtitle(text, translated);
      } else if (this.failures.has(key)) {
        this.showSubtitle(text, text);
      }
    }
  }

  private canRetry(key: string): boolean {
    const f = this.failures.get(key);
    return !f || (f.count < MAX_FAIL_COUNT && Date.now() >= f.retryAt);
  }

  private recordFailure(key: string) {
    const count = (this.failures.get(key)?.count ?? 0) + 1;
    this.failures.set(key, { count, retryAt: Date.now() + FAIL_RETRY_MS });
  }

  // 播放器字幕按钮处于关闭状态（如按 c 关闭 CC）
  private isYouTubeCaptionsOff(): boolean {
    // 优先取当前主视频所在播放器的按钮，避免命中页面上其他预览播放器
    const btn =
      this.activeVideo?.closest('.html5-video-player')?.querySelector('.ytp-subtitles-button') ??
      document.querySelector('#movie_player .ytp-subtitles-button');
    return btn?.getAttribute('aria-pressed') === 'false';
  }

  private onPlaybackTick(video: HTMLVideoElement) {
    if (!this.isEnabled()) {
      this.hideSubtitleBox();
      return;
    }

    if (this.isYouTube && this.isYouTubeCaptionsOff()) {
      this.lastRenderedCueId = '';
      this.hideSubtitleBox();
      this.setYouTubeNativeCaptionsHidden(false);
      return;
    }

    // For HTML5 tracks whose cues loaded lazily, check activeCues too
    if (!this.isYouTube && this.cues.length === 0) {
      const managed = this.managedTracks.get(video);
      if (managed) {
        this.syncCuesFromHtmlTrack(managed);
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
    // 跳过翻译或已失败的句子显示原文，不再一直显示 "..."
    const translated =
      this.translations.get(key) ??
      (shouldSkipTranslation(cue.text) || this.failures.has(key) ? cue.text : '...');

    if (this.isYouTube) {
      this.setYouTubeNativeCaptionsHidden(true);
    }

    this.lastRenderedCueId = cue.id;
    this.showSubtitle(cue.text, translated);

    // Schedule active cue + lookahead prefetch window
    this.schedulePrefetchWindow(activeIdx);
  }

  private schedulePrefetchWindow(activeIdx: number) {
    const end = Math.min(this.cues.length, activeIdx + 1 + PREFETCH_AHEAD);
    for (let i = activeIdx; i < end; i++) {
      const cue = this.cues[i];
      if (!cue) continue;
      const key = this.cacheKey(cue.text);
      if (shouldSkipTranslation(cue.text)) {
        // 无需翻译的句子以原文作为译文缓存，不再反复排队
        if (!this.translations.has(key)) this.translations.set(key, cue.text);
        continue;
      }
      if (this.translations.has(key) || this.inFlight.has(key)) continue;
      if (!this.canRetry(key)) continue;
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
      if (!this.canRetry(item.key)) continue;
      this.activeRequests += 1;
      this.translateCueText(item.text, item.key)
        .then((translated) => {
          if (!this.isEnabled() || !this.activeVideo) return;
          if (this.isYouTube && this.isYouTubeCaptionsOff()) return;
          const activeIdx = findActiveCueIndex(
            this.cues,
            Math.round(this.activeVideo.currentTime * 1000),
          );
          if (activeIdx !== -1 && this.cues[activeIdx].text === item.text) {
            if (translated) {
              this.showSubtitle(item.text, translated);
            } else if (this.failures.has(item.key)) {
              this.showSubtitle(item.text, item.text);
            }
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

      if (!resp || !resp.ok) {
        this.recordFailure(key);
        return null;
      }
      const out = resp.data.translatedText.trim();
      if (out) {
        this.translations.set(key, out);
        this.failures.delete(key);
        return out;
      }
      this.recordFailure(key);
      return null;
    } catch {
      this.recordFailure(key);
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
      // 恢复所有被我们改成 hidden 的字幕轨（不只是当前视频）
      this.restoreHiddenTracks();
      return;
    }

    if (this.activeVideo && !this.isYouTube) {
      const managed = this.managedTracks.get(this.activeVideo);
      if (managed && managed.mode === 'showing') {
        this.hideTrack(managed);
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
    btn.title = t('subtitle.toggle');
    btn.style.cssText =
      'display:inline-flex;align-items:center;justify-content:center;width:44px;height:100%;position:relative;vertical-align:top;';
    btn.innerHTML = `
      <span style="font-size:13px;font-weight:700;color:#faf8f3;letter-spacing:0.02em;">${t('subtitle.badge')}</span>
      <span class="inktrans-yt-bar" style="position:absolute;bottom:9px;left:12px;right:12px;height:2.5px;background:#c9462e;transition:opacity 0.15s ease;"></span>
    `;
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.toggleForCurrentPage();
    });

    rightControls.insertBefore(btn, rightControls.firstChild);
    this.updateYouTubeControlButtonState(this.isEnabled());
  }

  // 界面语言变化时刷新 YouTube 控制栏按钮文案
  private applyLocale() {
    this.appliedLocale = contentLocale();
    const btn = document.getElementById(YT_BTN_ID);
    if (!btn) return;
    btn.title = t('subtitle.toggle');
    const badge = btn.querySelector('span');
    if (badge) badge.textContent = t('subtitle.badge');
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
      .sub-original:empty {
        display: none;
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
    // 显示原文作为译文时不重复显示原文行
    this.originalLineEl.textContent = translated === original ? '' : original;
    this.boxEl.style.display = 'flex';
    this.repositionOverlay();
  }

  private hideSubtitleBox() {
    if (this.boxEl) {
      this.boxEl.style.display = 'none';
    }
  }
}
