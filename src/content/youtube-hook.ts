// Runs in YouTube MAIN world at document_start to passively capture YouTube's
// own /api/timedtext subtitle responses without forging extra requests.
(() => {
  const win = window as unknown as Window & { __inktransYtHookInstalled?: boolean };
  if (win.__inktransYtHookInstalled) return;
  win.__inktransYtHookInstalled = true;

  interface CapturedTimedText {
    videoId: string;
    lang: string;
    url: string;
    body: string;
    capturedAt: number;
  }

  let lastCaptured: CapturedTimedText | null = null;

  function parseTimedTextUrl(rawUrl: string): { videoId: string; lang: string } | null {
    try {
      const url = new URL(rawUrl, location.href);
      if (!url.pathname.includes('/api/timedtext')) return null;
      return {
        videoId: url.searchParams.get('v') || '',
        lang: url.searchParams.get('tlang') || url.searchParams.get('lang') || 'auto',
      };
    } catch {
      return null;
    }
  }

  function emitCaptured(meta: { videoId: string; lang: string }, url: string, body: string) {
    if (!body || !body.trim()) return;
    lastCaptured = {
      videoId: meta.videoId,
      lang: meta.lang,
      url,
      body,
      capturedAt: Date.now(),
    };
    window.postMessage(
      {
        source: 'inktrans-yt-hook',
        type: 'TIMEDTEXT_CAPTURED',
        ...lastCaptured,
      },
      '*',
    );
  }

  // Allow isolated content script to replay last captured track on late mount
  window.addEventListener('message', (event: MessageEvent) => {
    if (event.source !== window) return;
    if (event.data?.source === 'inktrans-content' && event.data?.type === 'REQUEST_LAST_TIMEDTEXT') {
      if (lastCaptured) {
        window.postMessage(
          {
            source: 'inktrans-yt-hook',
            type: 'TIMEDTEXT_CAPTURED',
            ...lastCaptured,
          },
          '*',
        );
      }
    }
  });

  // Hook window.fetch
  const origFetch = window.fetch;
  if (typeof origFetch === 'function') {
    window.fetch = function patchedFetch(input: RequestInfo | URL, init?: RequestInit) {
      const urlStr =
        typeof input === 'string'
          ? input
          : input instanceof URL
            ? input.href
            : input instanceof Request
              ? input.url
              : '';
      const meta = parseTimedTextUrl(urlStr);
      const promise = origFetch.call(this, input, init);
      if (meta) {
        promise
          .then((resp) => {
            if (!resp || !resp.ok) return;
            return resp
              .clone()
              .text()
              .then((text) => emitCaptured(meta, urlStr, text));
          })
          .catch(() => {});
      }
      return promise;
    };
  }

  // Hook XMLHttpRequest
  const origOpen = XMLHttpRequest.prototype.open;
  const origSend = XMLHttpRequest.prototype.send;

  XMLHttpRequest.prototype.open = function patchedOpen(
    method: string,
    url: string | URL,
    ...rest: unknown[]
  ) {
    (this as XMLHttpRequest & { __inktransUrl?: string }).__inktransUrl = String(url);
    return (origOpen as (...args: unknown[]) => unknown).call(this, method, url, ...rest);
  };

  XMLHttpRequest.prototype.send = function patchedSend(body?: Parameters<typeof origSend>[0]) {
    const urlStr = (this as XMLHttpRequest & { __inktransUrl?: string }).__inktransUrl || '';
    const meta = parseTimedTextUrl(urlStr);
    if (meta) {
      this.addEventListener('load', () => {
        try {
          if (this.responseType === '' || this.responseType === 'text') {
            emitCaptured(meta, urlStr, this.responseText);
          }
        } catch {
          // ignore
        }
      });
    }
    return origSend.call(this, body);
  };
})();
