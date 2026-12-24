import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  listLocalOpenAiModels,
  translateWithLocalOpenAi,
  validateLoopbackBaseUrl,
} from '../src/engines/local-openai.js';
import { PDF_MESSAGES } from '../src/i18n/pdf.js';
import {
  buildBackupPayload,
  exportGlossaryCsv,
  exportVocabAnkiTsv,
  parseBackupPayload,
  parseGlossaryBatchText,
} from '../src/shared/backup.js';
import { mergePdfTextItemsToParagraphs } from '../src/shared/pdf-layout.js';
import {
  buildHyMtMessages,
  buildOpenAiMessages,
  buildQwen3Messages,
} from '../src/shared/prompts.js';
import { DEFAULT_SETTINGS } from '../src/shared/storage.js';
import {
  exportSubtitlesAsMarkdown,
  exportSubtitlesAsSrt,
  type SubtitleCue,
} from '../src/shared/subtitles.js';

describe('backup, batch glossary & Anki TSV export', () => {
  it('round-trips a full backup payload and strips unsafe vocab URLs', () => {
    const payload = buildBackupPayload({
      settings: { ...DEFAULT_SETTINGS, bilingualBlurMode: true, translationStyle: 'tech' },
      glossary: [{ id: 'g1', source: 'WebGPU', target: 'WebGPU 图形计算' }],
      vocab: [
        {
          id: 'v1',
          word: 'ephemeral',
          translation: '短暂的',
          context: 'An ephemeral cache is cleared on restart.',
          sourceLang: 'en',
          targetLang: 'zh',
          pageTitle: 'Architecture Notes',
          pageUrl: 'https://example.com/notes',
          createdAt: 1700000000000,
        },
        {
          id: 'v2',
          word: 'unsafe',
          translation: '不安全',
          context: '',
          sourceLang: 'en',
          targetLang: 'zh',
          pageTitle: 'Bad',
          pageUrl: 'javascript:alert(1)',
          createdAt: 1700000000001,
        },
      ],
      history: [],
    });

    const parsed = parseBackupPayload(JSON.stringify(payload));
    assert.equal(parsed.app, 'inktrans');
    assert.equal(parsed.schemaVersion, 1);
    assert.equal(parsed.settings.bilingualBlurMode, true);
    assert.equal(parsed.settings.translationStyle, 'tech');
    assert.equal(parsed.glossary.length, 1);
    assert.equal(parsed.vocab.length, 2);
    assert.equal(parsed.vocab[0].pageUrl, 'https://example.com/notes');
    assert.equal(parsed.vocab[1].pageUrl, '');
  });

  it('rejects malformed or non-InkTrans backup JSON', () => {
    assert.throws(() => parseBackupPayload('{bad json'), /JSON/);
    assert.throws(() => parseBackupPayload(JSON.stringify({ app: 'other', schemaVersion: 1 })), /墨译/);
    assert.throws(() => parseBackupPayload(JSON.stringify({ app: 'inktrans', schemaVersion: 99 })), /不支持的备份版本/);
  });

  it('parses multi-format batch glossary lines and skips headers/comments/duplicates', () => {
    const raw = [
      'source,target',
      '# comment line',
      'WebGPU = 网页 GPU',
      'KV Cache -> 键值缓存',
      'quantization => 量化',
      'Transformer\t变换器架构',
      '"Comma, Term","带逗号，译文"',
      'webgpu = 重复词条应被忽略',
    ].join('\n');

    const entries = parseGlossaryBatchText(raw);
    assert.equal(entries.length, 5);
    assert.deepEqual(
      entries.map((e) => [e.source, e.target]),
      [
        ['WebGPU', '网页 GPU'],
        ['KV Cache', '键值缓存'],
        ['quantization', '量化'],
        ['Transformer', '变换器架构'],
        ['Comma, Term', '带逗号，译文'],
      ],
    );
  });

  it('exports CSV safely with formula-injection neutralization and Anki TSV', () => {
    const csv = exportGlossaryCsv([
      { id: '1', source: '=CMD()', target: '公式,测试' },
      { id: '2', source: 'RAG', target: '检索增强生成' },
    ]);
    assert.ok(csv.startsWith('\uFEFFsource,target\n'));
    assert.ok(csv.includes(`'=CMD(),"公式,测试"`));
    assert.ok(csv.includes('RAG,检索增强生成'));

    const tsv = exportVocabAnkiTsv([
      {
        id: 'v1',
        word: 'idempotent',
        translation: '幂等的',
        context: 'Line 1\nLine 2\twith tab',
        sourceLang: 'en',
        targetLang: 'zh',
        pageTitle: 'HTTP Spec',
        pageUrl: 'https://example.com/http',
        createdAt: 1700000000000,
      },
    ]);
    assert.ok(tsv.includes('#separator:tab'));
    assert.ok(tsv.includes('idempotent\t幂等的\tLine 1<br>Line 2 with tab\tHTTP Spec (https://example.com/http)'));
  });
});

describe('local OpenAI-compatible loopback engine', () => {
  it('allows only local http loopback addresses and rejects all cloud/LAN hosts', () => {
    assert.deepEqual(validateLoopbackBaseUrl('http://127.0.0.1:11434/v1/'), {
      baseUrl: 'http://127.0.0.1:11434/v1',
      originPattern: 'http://127.0.0.1/*',
    });
    assert.deepEqual(validateLoopbackBaseUrl('http://localhost:1234/v1'), {
      baseUrl: 'http://localhost:1234/v1',
      originPattern: 'http://localhost/*',
    });
    assert.deepEqual(validateLoopbackBaseUrl('http://[::1]:8000/v1'), {
      baseUrl: 'http://[::1]:8000/v1',
      originPattern: 'http://[::1]/*',
    });

    for (const bad of [
      '',
      'not-a-url',
      'https://api.openai.com/v1',
      'https://127.0.0.1:11434/v1',
      'http://192.168.1.5:11434/v1',
      'http://example.com/v1',
      'file:///etc/passwd',
    ]) {
      assert.throws(() => validateLoopbackBaseUrl(bad), `should reject ${bad}`);
    }
  });

  it('lists models and translates (non-streaming & SSE streaming) against a loopback HTTP server', async () => {
    let lastAuth = '';
    const server = http.createServer((req, res) => {
      lastAuth = req.headers.authorization || '';
      if (req.url === '/v1/models' && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: 'qwen3:8b' }, { id: 'gemma3:4b' }] }));
        return;
      }
      if (req.url === '/v1/chat/completions' && req.method === 'POST') {
        let body = '';
        req.on('data', (c) => {
          body += c;
        });
        req.on('end', () => {
          const payload = JSON.parse(body) as { stream?: boolean };
          if (payload.stream) {
            res.writeHead(200, { 'Content-Type': 'text/event-stream' });
            const chunks = [
              '<think>internal reasoning</think>',
              '本地',
              '回环',
              '翻译',
            ];
            for (const c of chunks) {
              res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: c } }] })}\n\n`);
            }
            res.write('data: [DONE]\n\n');
            res.end();
          } else {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(
              JSON.stringify({
                choices: [{ message: { content: '本地模型返回译文' } }],
                usage: { completion_tokens: 12 },
              }),
            );
          }
        });
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    assert.ok(addr && typeof addr === 'object');
    const baseUrl = `http://127.0.0.1:${addr.port}/v1`;

    try {
      const models = await listLocalOpenAiModels({ baseUrl, apiKey: 'local-secret' });
      assert.deepEqual(models, ['qwen3:8b', 'gemma3:4b']);
      assert.equal(lastAuth, 'Bearer local-secret');

      const res = await translateWithLocalOpenAi({
        config: { enabled: true, baseUrl, model: 'qwen3:8b', apiKey: '' },
        text: 'Hello local server',
        sourceLang: 'en',
        targetLang: 'zh',
        style: 'tech',
        contextHint: 'Chrome Extension Docs',
        stream: false,
      });
      assert.equal(res.translatedText, '本地模型返回译文');
      assert.equal(res.tokensGenerated, 12);

      const seen: string[] = [];
      const streamed = await translateWithLocalOpenAi({
        config: { enabled: true, baseUrl, model: 'qwen3:8b', apiKey: '' },
        text: 'Hello stream',
        sourceLang: 'en',
        targetLang: 'zh',
        stream: true,
        onChunk: (_c, acc) => seen.push(acc),
      });
      assert.equal(streamed.translatedText, '本地回环翻译');
      assert.ok(seen.some((s) => s.includes('本地回环')));
      assert.ok(seen.every((s) => !s.includes('internal reasoning')));
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

describe('translation style, page context prompts & subtitle export', () => {
  it('injects style & context hints across HY-MT, Qwen3, and OpenAI prompts', () => {
    const hy = buildHyMtMessages({
      text: 'Zero-copy buffer sharing',
      sourceLang: 'en',
      targetLang: 'zh',
      style: 'tech',
      contextHint: 'WebGPU Specification',
    });
    assert.ok(hy[0].content.includes('WebGPU Specification'));
    assert.ok(hy[0].content.includes('技术文档'));

    const qwen = buildQwen3Messages({
      text: 'The experiment yields significant gains.',
      sourceLang: 'en',
      targetLang: 'zh',
      style: 'academic',
      contextHint: 'NeurIPS Paper',
    });
    assert.ok(qwen[0].content.includes('NeurIPS Paper'));
    assert.ok(qwen[0].content.includes('academic'));

    const oai = buildOpenAiMessages({
      text: 'Ship it!',
      sourceLang: 'en',
      targetLang: 'zh',
      style: 'social',
      contextHint: 'Release Thread',
    });
    assert.ok(oai[0].content.includes('Release Thread'));
    assert.ok(oai[0].content.includes('natural conversational'));
  });

  it('exports subtitles as standard SRT and Markdown in bilingual and target-only modes', () => {
    const cues: SubtitleCue[] = [
      { id: 'c1', startMs: 1250, endMs: 4500, text: 'Welcome to InkTrans.' },
      { id: 'c2', startMs: 65000, endMs: 69100, text: 'Everything runs locally.' },
    ];
    const map = new Map<string, string>([
      ['c1', '欢迎使用墨译。'],
      ['c2', '一切都在本地运行。'],
    ]);

    const srtBi = exportSubtitlesAsSrt(cues, map, 'bilingual');
    assert.ok(srtBi.includes('1\n00:00:01,250 --> 00:00:04,500\n欢迎使用墨译。\nWelcome to InkTrans.'));
    assert.ok(srtBi.includes('2\n00:01:05,000 --> 00:01:09,100\n一切都在本地运行。\nEverything runs locally.'));

    const srtOnly = exportSubtitlesAsSrt(cues, map, 'target-only');
    assert.ok(!srtOnly.includes('Welcome to InkTrans.'));
    assert.ok(srtOnly.includes('欢迎使用墨译。'));

    const md = exportSubtitlesAsMarkdown(cues, map, {
      title: 'Demo Talk',
      url: 'https://www.youtube.com/watch?v=demo',
    });
    assert.ok(md.includes('# Demo Talk'));
    assert.ok(md.includes('- **[00:01]** 欢迎使用墨译。'));
    assert.ok(md.includes('- **[01:05]** 一切都在本地运行。'));
  });
});

describe('PDF layout paragraph reconstruction & PDF i18n', () => {
  it('merges lines, rejoins English hyphenation, detects headings, and drops page numbers', () => {
    const items = [
      // Heading
      { str: '1. Introduction', x: 72, y: 740, width: 180, height: 18 },
      // Paragraph 1 (2 lines with hyphenated break)
      { str: 'Local neural trans-', x: 72, y: 700, width: 120, height: 11 },
      { str: 'lation protects privacy.', x: 72, y: 685, width: 140, height: 11 },
      // Paragraph 2 (large vertical gap)
      { str: 'Second paragraph starts here.', x: 72, y: 645, width: 160, height: 11 },
      // Isolated page number at bottom
      { str: '12', x: 295, y: 36, width: 12, height: 10 },
    ];

    const paras = mergePdfTextItemsToParagraphs(items, 792, 0);
    assert.equal(paras.length, 3);
    assert.equal(paras[0].text, '1. Introduction');
    assert.equal(paras[0].isHeading, true);
    assert.equal(paras[1].text, 'Local neural translation protects privacy.');
    assert.equal(paras[1].isHeading, false);
    assert.equal(paras[2].text, 'Second paragraph starts here.');
    assert.ok(paras[0].topRatio < paras[1].topRatio && paras[1].topRatio < paras[2].topRatio);
  });

  it('PDF reader i18n keys match pdf.html and contain no Chinese in English strings', () => {
    const messages = PDF_MESSAGES as Record<string, { zh: string; en: string }>;
    const placeholders = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

    for (const [key, entry] of Object.entries(messages)) {
      assert.ok(entry.zh.trim(), `${key}.zh empty`);
      assert.ok(entry.en.trim(), `${key}.en empty`);
      assert.deepEqual(placeholders(entry.zh), placeholders(entry.en), `${key} placeholders mismatch`);
      assert.ok(!/[一-鿿]/.test(entry.en), `${key}.en contains CJK: ${entry.en}`);
    }

    const html = fs.readFileSync(path.resolve(process.cwd(), 'src/pdf/pdf.html'), 'utf8');
    const refs = [...html.matchAll(/\sdata-i18n(?:-(?:html|title|placeholder|aria))?="([^"]+)"/g)].map(
      (m) => m[1],
    );
    assert.ok(refs.length > 10);
    const missing = refs.filter((k) => !(k in messages));
    assert.deepEqual(missing, []);
  });
});
