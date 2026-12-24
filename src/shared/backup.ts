import { mergeSettings } from './storage.js';
import type { GlossaryEntry, HistoryItem, InkTransSettings, VocabItem } from './types.js';

export interface InkTransBackup {
  app: 'inktrans';
  schemaVersion: 1;
  exportedAt: string;
  settings: InkTransSettings;
  glossary: GlossaryEntry[];
  vocab: VocabItem[];
  history: HistoryItem[];
}

export function buildBackupPayload(params: {
  settings: InkTransSettings;
  glossary: GlossaryEntry[];
  vocab: VocabItem[];
  history: HistoryItem[];
}): InkTransBackup {
  return {
    app: 'inktrans',
    schemaVersion: 1,
    exportedAt: new Date().toISOString(),
    settings: mergeSettings(params.settings),
    glossary: params.glossary,
    vocab: params.vocab,
    history: params.history,
  };
}

function sanitizeGlossaryList(raw: unknown): GlossaryEntry[] {
  if (!Array.isArray(raw)) return [];
  const out: GlossaryEntry[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i] as Partial<GlossaryEntry> | null;
    if (!item || typeof item !== 'object') continue;
    const source = typeof item.source === 'string' ? item.source.trim() : '';
    const target = typeof item.target === 'string' ? item.target.trim() : '';
    if (!source || !target) continue;
    const key = source.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      id: typeof item.id === 'string' && item.id.trim() ? item.id.trim() : `g_imp_${Date.now()}_${i}`,
      source,
      target,
      ...(typeof item.caseSensitive === 'boolean' ? { caseSensitive: item.caseSensitive } : {}),
    });
  }
  return out;
}

function sanitizeVocabList(raw: unknown): VocabItem[] {
  if (!Array.isArray(raw)) return [];
  const out: VocabItem[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i] as Partial<VocabItem> | null;
    if (!item || typeof item !== 'object') continue;
    const word = typeof item.word === 'string' ? item.word.trim().slice(0, 200) : '';
    const translation = typeof item.translation === 'string' ? item.translation.trim().slice(0, 500) : '';
    if (!word || !translation) continue;
    const targetLang = typeof item.targetLang === 'string' && item.targetLang.trim() ? item.targetLang.trim() : 'zh';
    const key = `${word.toLowerCase()}|${targetLang}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      id: typeof item.id === 'string' && item.id.trim() ? item.id.trim() : `v_imp_${Date.now()}_${i}`,
      word,
      translation,
      context: typeof item.context === 'string' ? item.context.trim().slice(0, 500) : '',
      sourceLang: typeof item.sourceLang === 'string' && item.sourceLang.trim() ? item.sourceLang.trim() : 'en',
      targetLang,
      pageTitle: typeof item.pageTitle === 'string' ? item.pageTitle.trim().slice(0, 200) : '',
      pageUrl:
        typeof item.pageUrl === 'string' && /^https?:\/\//i.test(item.pageUrl.trim())
          ? item.pageUrl.trim().slice(0, 500)
          : '',
      createdAt: typeof item.createdAt === 'number' && Number.isFinite(item.createdAt) ? item.createdAt : Date.now(),
    });
  }
  return out;
}

function sanitizeHistoryList(raw: unknown): HistoryItem[] {
  if (!Array.isArray(raw)) return [];
  const out: HistoryItem[] = [];
  for (let i = 0; i < raw.length && out.length < 200; i++) {
    const item = raw[i] as Partial<HistoryItem> | null;
    if (!item || typeof item !== 'object') continue;
    if (typeof item.sourceText !== 'string' || typeof item.translatedText !== 'string') continue;
    out.push({
      id: typeof item.id === 'string' && item.id.trim() ? item.id.trim() : `h_imp_${Date.now()}_${i}`,
      sourceText: item.sourceText.slice(0, 4000),
      translatedText: item.translatedText.slice(0, 4000),
      sourceLang: typeof item.sourceLang === 'string' ? item.sourceLang : 'auto',
      targetLang: typeof item.targetLang === 'string' ? item.targetLang : 'zh',
      engine: (item.engine as HistoryItem['engine']) || 'chrome',
      scene: (item.scene as HistoryItem['scene']) || 'panel',
      durationMs: typeof item.durationMs === 'number' && Number.isFinite(item.durationMs) ? item.durationMs : 0,
      createdAt: typeof item.createdAt === 'number' && Number.isFinite(item.createdAt) ? item.createdAt : Date.now(),
    });
  }
  return out;
}

export function parseBackupPayload(rawJson: string): InkTransBackup {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    throw new Error('备份文件不是有效的 JSON 格式');
  }
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('备份文件内容格式无效');
  }
  const obj = parsed as Record<string, unknown>;
  if (obj.app !== 'inktrans') {
    throw new Error('不是墨译 (InkTrans) 导出的备份文件');
  }
  if (obj.schemaVersion !== 1) {
    throw new Error(`不支持的备份版本: ${String(obj.schemaVersion)}`);
  }

  return {
    app: 'inktrans',
    schemaVersion: 1,
    exportedAt: typeof obj.exportedAt === 'string' ? obj.exportedAt : new Date().toISOString(),
    settings: mergeSettings((obj.settings as Partial<InkTransSettings>) ?? {}),
    glossary: sanitizeGlossaryList(obj.glossary),
    vocab: sanitizeVocabList(obj.vocab),
    history: sanitizeHistoryList(obj.history),
  };
}

function unquoteCsvCell(raw: string): string {
  const s = raw.trim();
  if (s.length >= 2 && s.startsWith('"') && s.endsWith('"')) {
    return s.slice(1, -1).replace(/""/g, '"').trim();
  }
  return s;
}

function parseCsvLine(line: string): [string, string] | null {
  const cells: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      cells.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  cells.push(cur.trim());
  if (cells.length >= 2 && cells[0] && cells[1]) {
    return [cells[0], cells[1]];
  }
  return null;
}

/**
 * Parses batch glossary lines supporting:
 * - `source = target`
 * - `source -> target` / `source => target` / `source → target`
 * - `source\ttarget` (TSV)
 * - `source,target` (CSV, including quoted cells and optional header row)
 */
export function parseGlossaryBatchText(raw: string): GlossaryEntry[] {
  const lines = raw.replace(/\r\n/g, '\n').split('\n');
  const result: GlossaryEntry[] = [];
  const seen = new Set<string>();
  const now = Date.now();

  for (let idx = 0; idx < lines.length; idx++) {
    const line = lines[idx].trim();
    if (!line || line.startsWith('#') || line.startsWith('//')) continue;

    let pair: [string, string] | null = null;
    if (line.includes('\t')) {
      const parts = line.split('\t');
      if (parts.length >= 2) pair = [unquoteCsvCell(parts[0]), unquoteCsvCell(parts[1])];
    } else if (/\s*(?:->|=>|→)\s*/.test(line)) {
      const parts = line.split(/\s*(?:->|=>|→)\s*/);
      if (parts.length >= 2) pair = [parts[0].trim(), parts.slice(1).join(' -> ').trim()];
    } else if (line.includes('=')) {
      const eq = line.indexOf('=');
      pair = [line.slice(0, eq).trim(), line.slice(eq + 1).trim()];
    } else if (line.includes(',')) {
      pair = parseCsvLine(line);
    }

    if (!pair) continue;
    const [source, target] = pair;
    if (!source || !target) continue;
    // Skip common CSV headers
    if (
      idx === 0 &&
      /^(source|term|原文|原词)$/i.test(source) &&
      /^(target|translation|译文|翻译)$/i.test(target)
    ) {
      continue;
    }
    const key = source.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push({
      id: `g_batch_${now}_${idx}`,
      source,
      target,
    });
  }
  return result;
}

function escapeCsvCell(val: string): string {
  const safe = /^[=+\-@\t\r]/.test(val) ? `'${val}` : val;
  if (/[",\r\n]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

export function exportGlossaryCsv(entries: readonly GlossaryEntry[]): string {
  const rows = ['source,target'];
  for (const e of entries) {
    rows.push(`${escapeCsvCell(e.source)},${escapeCsvCell(e.target)}`);
  }
  return `\uFEFF${rows.join('\n')}\n`;
}

function escapeAnkiField(val: string): string {
  return val
    .replace(/\t/g, ' ')
    .replace(/\r?\n/g, '<br>')
    .trim();
}

/**
 * Exports local vocabulary notebook in standard Anki-importable TSV format:
 * Front (word) \t Back (translation) \t Context sentence \t Source title / URL
 */
export function exportVocabAnkiTsv(items: readonly VocabItem[]): string {
  const header = [
    '#separator:tab',
    '#html:true',
    '#columns:Front\tBack\tContext\tSource',
  ];
  const rows = items.map((item) => {
    const src = item.pageTitle
      ? item.pageUrl
        ? `${item.pageTitle} (${item.pageUrl})`
        : item.pageTitle
      : item.pageUrl;
    return [
      escapeAnkiField(item.word),
      escapeAnkiField(item.translation),
      escapeAnkiField(item.context),
      escapeAnkiField(src),
    ].join('\t');
  });
  return `${[...header, ...rows].join('\n')}\n`;
}
