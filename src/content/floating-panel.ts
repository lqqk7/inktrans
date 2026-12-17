import { contentLocale, t } from '../i18n/content.js';
import type { InkTransSettings } from '../shared/types.js';

const FLOATING_HOST_ID = 'inktrans-floating-host';

export class FloatingPanel {
  private settings: InkTransSettings;
  private onTogglePage: () => { active: boolean; translatedCount: number };

  private host: HTMLElement | null = null;
  private shadow: ShadowRoot | null = null;
  private dockEl: HTMLDivElement | null = null;
  private winEl: HTMLDivElement | null = null;
  private iframeEl: HTMLIFrameElement | null = null;
  private pageBtnEl: HTMLButtonElement | null = null;
  private dockPageBtnEl: HTMLButtonElement | null = null;

  private isOpen = false;
  private pageActive = false;
  private appliedLocale = contentLocale();

  // Dragging state for floating window
  private dragOffset = { x: 0, y: 0 };
  private draggingWin = false;
  private winPos: { left: number; top: number } | null = null;

  // Vertical dragging state for edge dock
  private draggingDock = false;
  private dockStartY = 0;
  private dockTop = 0;
  private dockMoved = false;

  constructor(
    settings: InkTransSettings,
    onTogglePage: () => { active: boolean; translatedCount: number },
  ) {
    this.settings = settings;
    this.onTogglePage = onTogglePage;
    this.ensureHost();
    this.syncDockVisibility();
    this.bindGlobalEvents();
  }

  public updateSettings(next: InkTransSettings) {
    this.settings = next;
    this.syncDockVisibility();
    if (this.appliedLocale !== contentLocale()) this.applyLocale();
  }

  // 界面语言变化时逐项刷新外壳文案，不重建 iframe
  private applyLocale() {
    this.appliedLocale = contentLocale();
    if (!this.dockEl || !this.winEl) return;
    const grip = this.dockEl.querySelector<HTMLElement>('.dock-grip');
    if (grip) grip.title = t('dock.drag');
    const panelBtn = this.dockEl.querySelector<HTMLElement>('.dock-panel');
    if (panelBtn) panelBtn.title = t('dock.togglePanel');
    const title = this.winEl.querySelector<HTMLElement>('.win-title');
    if (title?.firstChild) title.firstChild.textContent = t('brand.name');
    const titleEn = this.winEl.querySelector<HTMLElement>('.win-en');
    if (titleEn) titleEn.textContent = this.brandSubtitle();
    const settingsBtn = this.winEl.querySelector<HTMLElement>('.win-settings');
    if (settingsBtn) settingsBtn.title = t('win.settings');
    const closeBtn = this.winEl.querySelector<HTMLElement>('.win-close');
    if (closeBtn) closeBtn.title = t('win.close');
    this.setPageActive(this.pageActive);
  }

  public setPageActive(active: boolean) {
    this.pageActive = active;
    if (this.pageBtnEl) {
      this.pageBtnEl.textContent = active ? t('win.restorePage') : t('win.translatePage');
      this.pageBtnEl.classList.toggle('active', active);
    }
    if (this.dockPageBtnEl) {
      this.dockPageBtnEl.classList.toggle('active', active);
      this.dockPageBtnEl.title = active ? t('dock.restorePage') : t('dock.translatePage');
    }
  }

  public getOpenState(): boolean {
    return this.isOpen;
  }

  public toggle(): boolean {
    if (this.isOpen) {
      this.close();
    } else {
      this.open();
    }
    return this.isOpen;
  }

  public open() {
    this.ensureHost();
    if (!this.winEl) return;

    if (!this.iframeEl) {
      // 用 getURL 构造地址（兼容 use_dynamic_url）；扩展更新后旧脚本上下文失效会抛错
      let src: string;
      try {
        src = chrome.runtime.getURL('workbench.html?embedded=1');
      } catch {
        const panelBtn = this.dockEl?.querySelector<HTMLElement>('.dock-panel');
        if (panelBtn) panelBtn.title = t('common.extensionUpdated');
        return;
      }
      const iframe = document.createElement('iframe');
      iframe.className = 'win-iframe';
      iframe.src = src;
      iframe.allow = 'clipboard-write';
      this.winEl.appendChild(iframe);
      this.iframeEl = iframe;
    }

    this.isOpen = true;
    this.winEl.style.display = 'flex';
    this.positionWindowInViewport();
  }

  public close() {
    this.isOpen = false;
    if (this.winEl) {
      this.winEl.style.display = 'none';
    }
  }

  // 中文界面在“墨译”后附英文名；英文界面标题已是 InkTrans，不再重复
  private brandSubtitle(): string {
    return contentLocale() === 'zh' ? 'InkTrans' : '';
  }

  private syncDockVisibility() {
    if (!this.dockEl) return;
    this.dockEl.style.display = this.settings.floatingDockEnabled !== false ? 'flex' : 'none';
  }

  private positionWindowInViewport() {
    if (!this.winEl) return;
    const width = Math.min(396, window.innerWidth - 24);
    const height = Math.min(624, window.innerHeight - 36);
    this.winEl.style.width = `${width}px`;
    this.winEl.style.height = `${height}px`;

    if (!this.winPos) {
      this.winPos = {
        left: Math.max(12, window.innerWidth - width - 18),
        top: 18,
      };
    }

    const clampedLeft = Math.min(Math.max(8, this.winPos.left), Math.max(8, window.innerWidth - width - 8));
    const clampedTop = Math.min(Math.max(8, this.winPos.top), Math.max(8, window.innerHeight - 64));
    this.winPos = { left: clampedLeft, top: clampedTop };
    this.winEl.style.left = `${clampedLeft}px`;
    this.winEl.style.top = `${clampedTop}px`;
  }

  private ensureHost() {
    if (this.host && this.shadow) return;

    this.host = document.createElement('div');
    this.host.id = FLOATING_HOST_ID;
    this.host.style.cssText = 'position:fixed;inset:0;z-index:2147483646;pointer-events:none;';
    this.shadow = this.host.attachShadow({ mode: 'open' });

    const iconUrl = chrome.runtime.getURL('assets/icons/icon32.png');

    const style = document.createElement('style');
    style.textContent = `
      * {
        box-sizing: border-box;
        font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Segoe UI", sans-serif;
      }

      /* Right-edge minimal ink dock */
      .dock {
        position: fixed;
        right: 0;
        top: 42%;
        pointer-events: auto;
        display: flex;
        flex-direction: column;
        background: #faf8f3;
        border: 1px solid #d8d2c6;
        border-right: none;
        box-shadow: -2px 6px 18px rgba(21, 23, 28, 0.12);
        opacity: 0.72;
        transform: translateX(3px);
        transition: opacity 0.16s ease, transform 0.16s ease;
        user-select: none;
      }
      .dock:hover {
        opacity: 1;
        transform: translateX(0);
      }
      .dock-btn {
        width: 34px;
        height: 34px;
        border: none;
        background: transparent;
        color: #15171c;
        display: flex;
        align-items: center;
        justify-content: center;
        cursor: pointer;
        padding: 0;
        position: relative;
      }
      .dock-btn + .dock-btn {
        border-top: 1px solid #e4dfd4;
      }
      .dock-btn:hover {
        background: #efece3;
      }
      .dock-btn.active {
        background: #c9462e;
        color: #faf8f3;
      }
      .dock-btn img {
        width: 18px;
        height: 18px;
        display: block;
        pointer-events: none;
      }
      .dock-btn.active img {
        filter: contrast(1.08);
      }
      .dock-grip {
        height: 12px;
        display: flex;
        align-items: center;
        justify-content: center;
        cursor: ns-resize;
        border-bottom: 1px solid #e4dfd4;
        background: #f2efe7;
      }
      .dock-grip::after {
        content: "";
        width: 12px;
        height: 2px;
        background: #b8b2a6;
      }

      /* Draggable Floating Workbench Window */
      .win {
        position: fixed;
        pointer-events: auto;
        display: none;
        flex-direction: column;
        background: #faf8f3;
        border: 1px solid #15171c;
        box-shadow: 0 18px 48px rgba(15, 17, 22, 0.24), 0 2px 8px rgba(15, 17, 22, 0.1);
        overflow: hidden;
      }
      .win-bar {
        height: 44px;
        flex-shrink: 0;
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 0 10px 0 12px;
        background: #faf8f3;
        border-bottom: 1px solid #ded8cc;
        cursor: grab;
        user-select: none;
      }
      .win-bar:active {
        cursor: grabbing;
      }
      .win-brand {
        display: flex;
        align-items: center;
        gap: 8px;
        min-width: 0;
      }
      .win-logo {
        width: 22px;
        height: 22px;
        display: block;
        pointer-events: none;
      }
      .win-title {
        font-size: 13.5px;
        font-weight: 700;
        color: #15171c;
        letter-spacing: 0.02em;
      }
      .win-en {
        font-size: 11px;
        font-weight: 500;
        color: #747882;
        margin-left: 4px;
        letter-spacing: 0.04em;
        text-transform: uppercase;
      }
      .win-actions {
        display: flex;
        align-items: center;
        gap: 6px;
      }
      .win-page-btn {
        border: 1px solid #c9462e;
        background: #c9462e;
        color: #faf8f3;
        font-size: 11.5px;
        font-weight: 600;
        padding: 4px 10px;
        cursor: pointer;
        letter-spacing: 0.02em;
      }
      .win-page-btn:hover {
        opacity: 0.92;
      }
      .win-page-btn.active {
        background: #15171c;
        border-color: #15171c;
        color: #faf8f3;
      }
      .win-settings {
        width: 26px;
        height: 26px;
        border: 1px solid transparent;
        background: transparent;
        color: #5b606b;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        cursor: pointer;
        padding: 0;
      }
      .win-settings:hover {
        border-color: #d8d2c6;
        background: #efece3;
        color: #15171c;
      }
      .win-close {
        width: 26px;
        height: 26px;
        border: 1px solid transparent;
        background: transparent;
        color: #5b606b;
        font-size: 15px;
        line-height: 1;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        cursor: pointer;
      }
      .win-close:hover {
        border-color: #d8d2c6;
        background: #efece3;
        color: #15171c;
      }
      .win-iframe {
        flex: 1;
        width: 100%;
        border: none;
        background: #faf8f3;
        display: block;
      }
      .win.dragging .win-iframe {
        pointer-events: none;
      }

      @media (prefers-color-scheme: dark) {
        .dock {
          background: #181b22;
          border-color: #323744;
        }
        .dock-grip {
          background: #12141a;
          border-bottom-color: #2b303c;
        }
        .dock-grip::after {
          background: #4c5261;
        }
        .dock-btn {
          color: #f2eee6;
        }
        .dock-btn + .dock-btn {
          border-top-color: #2b303c;
        }
        .dock-btn:hover {
          background: #232733;
        }
        .win {
          background: #14161b;
          border-color: #3b404e;
        }
        .win-bar {
          background: #181b22;
          border-bottom-color: #2c313d;
        }
        .win-title {
          color: #f2eee6;
        }
        .win-en {
          color: #8f94a0;
        }
        .win-page-btn.active {
          background: #f2eee6;
          border-color: #f2eee6;
          color: #14161b;
        }
        .win-settings, .win-close {
          color: #9ba0ac;
        }
        .win-settings:hover, .win-close:hover {
          border-color: #353b4a;
          background: #232733;
          color: #f2eee6;
        }
        .win-iframe {
          background: #14161b;
        }
      }
    `;

    // Build edge dock
    this.dockEl = document.createElement('div');
    this.dockEl.className = 'dock';
    this.dockEl.innerHTML = `
      <div class="dock-grip" title="${t('dock.drag')}"></div>
      <button class="dock-btn dock-page" title="${t('dock.translatePage')}">
        <img src="${iconUrl}" alt="InkTrans" />
      </button>
      <button class="dock-btn dock-panel" title="${t('dock.togglePanel')}">
        <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6">
          <rect x="2" y="2.5" width="12" height="11"/>
          <line x1="2" y1="6" x2="14" y2="6"/>
        </svg>
      </button>
    `;

    this.dockPageBtnEl = this.dockEl.querySelector<HTMLButtonElement>('.dock-page')!;
    this.dockPageBtnEl.addEventListener('click', () => {
      if (this.dockMoved) return;
      const state = this.onTogglePage();
      this.setPageActive(state.active);
    });

    this.dockEl.querySelector('.dock-panel')!.addEventListener('click', () => {
      if (this.dockMoved) return;
      this.toggle();
    });

    const grip = this.dockEl.querySelector('.dock-grip')!;
    grip.addEventListener('mousedown', (e) => {
      const ev = e as MouseEvent;
      ev.preventDefault();
      this.draggingDock = true;
      this.dockMoved = false;
      this.dockStartY = ev.clientY;
      this.dockTop = this.dockEl!.getBoundingClientRect().top;
    });

    // Build floating window
    this.winEl = document.createElement('div');
    this.winEl.className = 'win';
    this.winEl.innerHTML = `
      <div class="win-bar">
        <div class="win-brand">
          <img class="win-logo" src="${iconUrl}" alt="InkTrans" />
          <span class="win-title">${t('brand.name')}<span class="win-en">${this.brandSubtitle()}</span></span>
        </div>
        <div class="win-actions">
          <button class="win-page-btn" type="button">${t('win.translatePage')}</button>
          <button class="win-settings" type="button" title="${t('win.settings')}">
            <svg width="14" height="14" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round">
              <circle cx="10" cy="10" r="3"/>
              <path d="M16.5 10a6.5 6.5 0 0 0-.1-1l1.8-1.4-1.6-2.8-2.1.8a6.4 6.4 0 0 0-1.7-1L12.5 2.4h-5l-.3 2.2a6.4 6.4 0 0 0-1.7 1l-2.1-.8-1.6 2.8L3.6 9a6.5 6.5 0 0 0 0 2l-1.8 1.4 1.6 2.8 2.1-.8a6.4 6.4 0 0 0 1.7 1l.3 2.2h5l.3-2.2a6.4 6.4 0 0 0 1.7-1l2.1.8 1.6-2.8L16.4 11c.1-.3.1-.7.1-1z"/>
            </svg>
          </button>
          <button class="win-close" type="button" title="${t('win.close')}">×</button>
        </div>
      </div>
    `;

    const bar = this.winEl.querySelector<HTMLDivElement>('.win-bar')!;
    this.pageBtnEl = this.winEl.querySelector<HTMLButtonElement>('.win-page-btn')!;
    const settingsBtn = this.winEl.querySelector<HTMLButtonElement>('.win-settings')!;
    const closeBtn = this.winEl.querySelector<HTMLButtonElement>('.win-close')!;

    this.pageBtnEl.addEventListener('mousedown', (e) => e.stopPropagation());
    this.pageBtnEl.addEventListener('click', () => {
      const state = this.onTogglePage();
      this.setPageActive(state.active);
    });

    settingsBtn.addEventListener('mousedown', (e) => e.stopPropagation());
    settingsBtn.addEventListener('click', () => {
      try {
        chrome.runtime.sendMessage({ type: 'OPEN_OPTIONS_PAGE', section: 'models' }).catch(() => {});
      } catch {
        // 扩展上下文失效时同步抛错，忽略
      }
    });

    closeBtn.addEventListener('mousedown', (e) => e.stopPropagation());
    closeBtn.addEventListener('click', () => this.close());

    bar.addEventListener('mousedown', (e) => {
      if (e.button !== 0 || !this.winEl) return;
      e.preventDefault();
      const rect = this.winEl.getBoundingClientRect();
      this.draggingWin = true;
      this.dragOffset = { x: e.clientX - rect.left, y: e.clientY - rect.top };
      this.winEl.classList.add('dragging');
    });

    this.shadow.appendChild(style);
    this.shadow.appendChild(this.dockEl);
    this.shadow.appendChild(this.winEl);
    document.documentElement.appendChild(this.host);
  }

  private bindGlobalEvents() {
    window.addEventListener('mousemove', (e) => {
      if (this.draggingWin && this.winEl) {
        const rect = this.winEl.getBoundingClientRect();
        const nextLeft = Math.min(
          Math.max(8, e.clientX - this.dragOffset.x),
          Math.max(8, window.innerWidth - rect.width - 8),
        );
        const nextTop = Math.min(
          Math.max(8, e.clientY - this.dragOffset.y),
          Math.max(8, window.innerHeight - 54),
        );
        this.winPos = { left: nextLeft, top: nextTop };
        this.winEl.style.left = `${nextLeft}px`;
        this.winEl.style.top = `${nextTop}px`;
      } else if (this.draggingDock && this.dockEl) {
        const delta = e.clientY - this.dockStartY;
        if (Math.abs(delta) > 3) this.dockMoved = true;
        const clampedTop = Math.min(
          Math.max(24, this.dockTop + delta),
          window.innerHeight - 110,
        );
        this.dockEl.style.top = `${clampedTop}px`;
      }
    });

    window.addEventListener('mouseup', () => {
      if (this.draggingWin && this.winEl) {
        this.draggingWin = false;
        this.winEl.classList.remove('dragging');
      }
      if (this.draggingDock) {
        this.draggingDock = false;
        setTimeout(() => {
          this.dockMoved = false;
        }, 0);
      }
    });

    window.addEventListener('resize', () => {
      if (this.isOpen) {
        this.positionWindowInViewport();
      }
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.isOpen) {
        this.close();
      }
    });

    // Allow embedded workbench iframe to request closing or syncing state
    window.addEventListener('message', (e) => {
      if (!this.iframeEl || e.source !== this.iframeEl.contentWindow) return;
      if (e.data?.type === 'INKTRANS_CLOSE_FLOAT') {
        this.close();
      }
    });
  }
}
