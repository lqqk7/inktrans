export interface SubtitleCue {
  id: string;
  startMs: number;
  endMs: number;
  text: string;
}

const HTML_ENTITIES: Record<string, string> = {
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#39;': "'",
  '&apos;': "'",
  '&nbsp;': ' ',
};

export function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&(?:amp|lt|gt|quot|#39|apos|nbsp);/g, (m) => HTML_ENTITIES[m] ?? m)
    .replace(/&#(\d+);/g, (_, num) => String.fromCodePoint(Number(num)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)));
}

export function cleanCueText(raw: string): string {
  return decodeHtmlEntities(raw)
    .replace(/<[^>]+>/g, '')
    .replace(/\r?\n+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Parses YouTube timedtext JSON3 format (`fmt=json3`).
 */
export function parseYouTubeJson3(raw: string): SubtitleCue[] {
  let parsed: {
    events?: Array<{
      tStartMs?: number;
      dDurationMs?: number;
      segs?: Array<{ utf8?: string }>;
    }>;
  };
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed?.events)) return [];

  const cues: SubtitleCue[] = [];
  for (let i = 0; i < parsed.events.length; i++) {
    const ev = parsed.events[i];
    if (!Array.isArray(ev.segs) || typeof ev.tStartMs !== 'number') continue;
    const text = cleanCueText(ev.segs.map((s) => s.utf8 ?? '').join(''));
    if (!text) continue;
    const startMs = Math.max(0, Math.round(ev.tStartMs));
    const dur = typeof ev.dDurationMs === 'number' && ev.dDurationMs > 0 ? ev.dDurationMs : 2500;
    cues.push({
      id: `ytj_${i}_${startMs}`,
      startMs,
      endMs: startMs + Math.round(dur),
      text,
    });
  }
  return cues;
}

/**
 * Parses YouTube timedtext XML (both legacy `<text start dur>` and srv3 `<p t d>`).
 */
export function parseYouTubeXml(raw: string): SubtitleCue[] {
  const cues: SubtitleCue[] = [];

  // srv3 format: <p t="1230" d="2400"><s>hello</s><s> world</s></p>
  const pRegex = /<p\b([^>]*)>([\s\S]*?)<\/p>/gi;
  let idx = 0;
  let match: RegExpExecArray | null;
  while ((match = pRegex.exec(raw)) !== null) {
    const attrs = match[1];
    const tMatch = /\bt="(\d+)"/i.exec(attrs);
    if (!tMatch) continue;
    const dMatch = /\bd="(\d+)"/i.exec(attrs);
    const startMs = Number(tMatch[1]);
    const durMs = dMatch ? Number(dMatch[1]) : 2500;
    const text = cleanCueText(match[2]);
    if (!text) continue;
    cues.push({
      id: `ytp_${idx++}_${startMs}`,
      startMs,
      endMs: startMs + Math.max(300, durMs),
      text,
    });
  }
  if (cues.length > 0) return cues;

  // Legacy format: <text start="1.23" dur="2.4">Hello</text>
  const textRegex = /<text\b([^>]*)>([\s\S]*?)<\/text>/gi;
  while ((match = textRegex.exec(raw)) !== null) {
    const attrs = match[1];
    const startMatch = /\bstart="([\d.]+)"/i.exec(attrs);
    if (!startMatch) continue;
    const durMatch = /\bdur="([\d.]+)"/i.exec(attrs);
    const startMs = Math.round(Number(startMatch[1]) * 1000);
    const durMs = durMatch ? Math.round(Number(durMatch[1]) * 1000) : 2500;
    const text = cleanCueText(match[2]);
    if (!text) continue;
    cues.push({
      id: `ytx_${idx++}_${startMs}`,
      startMs,
      endMs: startMs + Math.max(300, durMs),
      text,
    });
  }
  return cues;
}

function parseTimestampMs(ts: string): number {
  const parts = ts.trim().replace(',', '.').split(':');
  if (parts.length === 3) {
    const [h, m, s] = parts;
    return Math.round((Number(h) * 3600 + Number(m) * 60 + Number(s)) * 1000);
  }
  if (parts.length === 2) {
    const [m, s] = parts;
    return Math.round((Number(m) * 60 + Number(s)) * 1000);
  }
  return 0;
}

/**
 * Parses standard WebVTT or SRT subtitle text.
 */
export function parseWebVtt(raw: string): SubtitleCue[] {
  const lines = raw.replace(/\r\n/g, '\n').split('\n');
  const cues: SubtitleCue[] = [];
  let i = 0;
  let idx = 0;

  while (i < lines.length) {
    const line = lines[i].trim();
    const arrow = line.match(
      /^(\d{1,2}:\d{2}(?::\d{2})?[.,]\d{3})\s*-->\s*(\d{1,2}:\d{2}(?::\d{2})?[.,]\d{3})/,
    );
    if (arrow) {
      const startMs = parseTimestampMs(arrow[1]);
      const endMs = parseTimestampMs(arrow[2]);
      const textLines: string[] = [];
      i++;
      while (i < lines.length && lines[i].trim() !== '') {
        textLines.push(lines[i]);
        i++;
      }
      const text = cleanCueText(textLines.join(' '));
      if (text && endMs > startMs) {
        cues.push({ id: `vtt_${idx++}_${startMs}`, startMs, endMs, text });
      }
    } else {
      i++;
    }
  }
  return cues;
}

/**
 * Auto-detects YouTube timedtext body format (JSON3 / VTT / XML) and parses it.
 */
export function parseTimedTextPayload(body: string): SubtitleCue[] {
  const trimmed = body.trim();
  if (!trimmed) return [];
  if (trimmed.startsWith('{')) return parseYouTubeJson3(trimmed);
  if (trimmed.startsWith('WEBVTT')) return parseWebVtt(trimmed);
  if (trimmed.startsWith('<')) return parseYouTubeXml(trimmed);
  return parseWebVtt(trimmed);
}

const SENTENCE_END_RE = /[.?!。？！…」』"'】\]]$/;

/**
 * Merges fragmented ASR subtitle cues (especially YouTube auto-captions) into
 * coherent sentence-level segments so local translation models produce natural
 * grammar without mid-phrase breaks.
 */
export function mergeSubtitleCues(
  rawCues: readonly SubtitleCue[],
  options?: { maxGapMs?: number; maxDurationMs?: number; maxChars?: number },
): SubtitleCue[] {
  if (!rawCues.length) return [];
  const maxGapMs = options?.maxGapMs ?? 700;
  const maxDurationMs = options?.maxDurationMs ?? 7500;
  const maxChars = options?.maxChars ?? 150;

  const sorted = [...rawCues].sort((a, b) => a.startMs - b.startMs);
  const merged: SubtitleCue[] = [];
  let cur: SubtitleCue = { ...sorted[0] };

  for (let i = 1; i < sorted.length; i++) {
    const next = sorted[i];
    // Skip exact duplicate rolling captions
    if (next.text === cur.text && next.startMs - cur.startMs < 1500) {
      cur.endMs = Math.max(cur.endMs, next.endMs);
      continue;
    }

    const gap = next.startMs - cur.endMs;
    const combinedDuration = Math.max(cur.endMs, next.endMs) - cur.startMs;
    const needsSpace =
      /[A-Za-z0-9,;:]$/.test(cur.text) && /^[A-Za-z0-9]/.test(next.text);
    const combinedText = needsSpace ? `${cur.text} ${next.text}` : `${cur.text}${next.text}`;

    const shouldMerge =
      !SENTENCE_END_RE.test(cur.text) &&
      gap <= maxGapMs &&
      combinedDuration <= maxDurationMs &&
      combinedText.length <= maxChars;

    if (shouldMerge) {
      cur.text = combinedText;
      cur.endMs = Math.max(cur.endMs, next.endMs);
    } else {
      // Prevent slight overlap from blinking previous cue over next cue
      if (cur.endMs > next.startMs && next.startMs > cur.startMs) {
        cur.endMs = next.startMs;
      }
      merged.push(cur);
      cur = { ...next };
    }
  }
  merged.push(cur);
  return merged;
}

/**
 * Binary-searches the active cue index for a given playback position in ms.
 */
export function findActiveCueIndex(
  cues: readonly SubtitleCue[],
  currentMs: number,
): number {
  let lo = 0;
  let hi = cues.length - 1;
  let candidate = -1;

  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (cues[mid].startMs <= currentMs) {
      candidate = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }

  if (candidate !== -1 && currentMs <= cues[candidate].endMs) {
    return candidate;
  }
  return -1;
}
