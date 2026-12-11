import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  getLanguageDef,
  heuristicDetectLanguage,
  isChineseCode,
  LANGUAGES,
  normalizeLangCode,
  shouldSkipTranslation,
} from '../src/shared/languages.js';
import {
  getLocalModelSpec,
  KOKORO_VOICES,
  LOCAL_TRANSLATION_MODELS,
  normalizeEngineId,
} from '../src/shared/models.js';
import {
  buildHyMtMessages,
  buildLocalModelMessages,
  cleanHyMtOutput,
  matchGlossaryEntries,
  toTranslateGemmaLangCode,
} from '../src/shared/prompts.js';
import {
  disableLocalModelInSettings,
  domainMatchesPattern,
  enableLocalModelInSettings,
  matchCuratedSiteRule,
  normalizeDomain,
  resolveDomainPolicy,
  resolveEngineForScene,
  resolveInputTargetLanguage,
} from '../src/shared/rules.js';
import { DEFAULT_SETTINGS, mergeSettings } from '../src/shared/storage.js';
import {
  findActiveCueIndex,
  mergeSubtitleCues,
  parseTimedTextPayload,
  parseWebVtt,
  parseYouTubeJson3,
  parseYouTubeXml,
} from '../src/shared/subtitles.js';

describe('languages helpers', () => {
  it('exposes unique language codes with valid chromeCode mappings', () => {
    const codes = new Set(LANGUAGES.map((l) => l.code));
    assert.equal(codes.size, LANGUAGES.length);
    assert.ok(LANGUAGES.length >= 15);
    assert.equal(getLanguageDef('zh').chromeCode, 'zh');
    assert.equal(getLanguageDef('en').nameZh, '英语');
  });

  it('normalizes language codes consistently', () => {
    assert.equal(normalizeLangCode('zh-CN'), 'zh');
    assert.equal(normalizeLangCode('zh-TW'), 'zh-Hant');
    assert.equal(normalizeLangCode('zh-HK'), 'zh-Hant');
    assert.equal(normalizeLangCode('en-US'), 'en');
    assert.equal(normalizeLangCode('ja-JP'), 'ja');
    assert.equal(normalizeLangCode('auto'), 'auto');
    assert.equal(normalizeLangCode(undefined), 'auto');
    assert.equal(isChineseCode('zh-HK'), true);
    assert.equal(isChineseCode('zh'), true);
    assert.equal(isChineseCode('en'), false);
  });

  it('detects common languages heuristically', () => {
    assert.equal(heuristicDetectLanguage('这是一段简体中文测试文本'), 'zh');
    assert.equal(heuristicDetectLanguage('Hello world from Chrome WebGPU'), 'en');
    assert.equal(heuristicDetectLanguage('これは日本語のテストです'), 'ja');
    assert.equal(heuristicDetectLanguage('안녕하세요 반갑습니다'), 'ko');
    assert.equal(heuristicDetectLanguage('Привет мир'), 'ru');
    assert.equal(heuristicDetectLanguage('مرحبا بالعالم'), 'ar');
  });

  it('skips non-translatable noise strings', () => {
    assert.equal(shouldSkipTranslation('   '), true);
    assert.equal(shouldSkipTranslation('123,456.78%'), true);
    assert.equal(shouldSkipTranslation('https://example.com/foo'), true);
    assert.equal(shouldSkipTranslation('@litutu'), true);
    assert.equal(shouldSkipTranslation('#webgpu'), true);
    assert.equal(shouldSkipTranslation('Hello world'), false);
    assert.equal(shouldSkipTranslation('你好世界'), false);
  });
});

describe('HY-MT1.5 prompt builder & glossary', () => {
  const glossary = [
    { id: '1', source: 'WebGPU', target: 'WebGPU', caseSensitive: false },
    { id: '2', source: 'race condition', target: '竞态条件', caseSensitive: false },
    { id: '3', source: 'PR', target: 'PR', caseSensitive: true },
    { id: '4', source: 'UnrelatedTerm', target: '无关词', caseSensitive: false },
  ];

  it('filters only matched glossary entries and respects caseSensitive', () => {
    const matched = matchGlossaryEntries('This fixes the Race Condition in WebGPU.', glossary);
    assert.deepEqual(
      matched.map((m) => m.source),
      ['WebGPU', 'race condition'],
    );

    const matchedCase = matchGlossaryEntries('This pr is lowercase, not PR.', glossary);
    assert.deepEqual(
      matchedCase.map((m) => m.source),
      ['PR'],
    );
  });

  it('uses official Chinese prompt template for ZH <=> XX', () => {
    const msgs = buildHyMtMessages({
      text: 'Fixes race condition.',
      sourceLang: 'en',
      targetLang: 'zh',
      glossary,
    });
    assert.equal(msgs.length, 1);
    assert.equal(msgs[0].role, 'user');
    assert.match(msgs[0].content, /参考下面的翻译：/);
    assert.match(msgs[0].content, /race condition 翻译成 竞态条件/);
    assert.doesNotMatch(msgs[0].content, /UnrelatedTerm/);
    assert.match(msgs[0].content, /将以下文本翻译为中文/);
  });

  it('uses official Chinese prompt template for ZH -> EN too', () => {
    const msgs = buildHyMtMessages({
      text: '这是一个本地翻译插件。',
      sourceLang: 'zh',
      targetLang: 'en',
      glossary: [],
    });
    assert.match(msgs[0].content, /将以下文本翻译为英语/);
  });

  it('uses official English prompt template for non-Chinese pairs', () => {
    const msgs = buildHyMtMessages({
      text: 'Hello world',
      sourceLang: 'en',
      targetLang: 'ja',
      glossary: [],
    });
    assert.match(
      msgs[0].content,
      /^Translate the following segment into Japanese, without additional explanation\./,
    );
  });

  it('cleans stray wrapper quotes and Qwen3 think blocks while preserving original quotes', () => {
    assert.equal(cleanHyMtOutput('“你好世界”', 'Hello world'), '你好世界');
    assert.equal(cleanHyMtOutput('"Hello"', '你好'), 'Hello');
    assert.equal(cleanHyMtOutput('“你好世界”', '“Hello world”'), '“你好世界”');
    assert.equal(cleanHyMtOutput('<think>reasoning...</think>\n你好世界', 'Hello world'), '你好世界');
    assert.equal(cleanHyMtOutput('  hello  ', '你好'), 'hello');
  });

  it('builds valid model-specific prompts for all three local translation tiers', () => {
    assert.equal(LOCAL_TRANSLATION_MODELS.length, 3);
    assert.equal(getLocalModelSpec('qwen3-0.6b').repoId, 'onnx-community/Qwen3-0.6B-ONNX');
    assert.equal(
      getLocalModelSpec('translategemma-4b').repoId,
      'onnx-community/translategemma-text-4b-it-ONNX',
    );
    assert.ok(KOKORO_VOICES.length >= 8);

    const qwenMsgs = buildLocalModelMessages({
      modelId: 'qwen3-0.6b',
      text: 'WebGPU works locally.',
      sourceLang: 'en',
      targetLang: 'zh',
      glossary,
    });
    assert.equal(qwenMsgs.length, 2);
    assert.equal(qwenMsgs[0].role, 'system');
    assert.match(String(qwenMsgs[1].content), /\/no_think$/);

    const tgMsgs = buildLocalModelMessages({
      modelId: 'translategemma-4b',
      text: 'Hello world',
      sourceLang: 'en',
      targetLang: 'zh',
    });
    assert.equal(tgMsgs.length, 1);
    assert.equal(Array.isArray(tgMsgs[0].content), true);
    const firstPart = (tgMsgs[0].content as Array<Record<string, string>>)[0];
    assert.equal(firstPart.type, 'text');
    assert.equal(firstPart.source_lang_code, 'en');
    assert.equal(firstPart.target_lang_code, 'zh-Hans');
    assert.equal(toTranslateGemmaLangCode('zh-TW'), 'zh-Hant');
  });
});

describe('video subtitle parsing & ASR cue merging', () => {
  it('parses YouTube timedtext JSON3 payloads', () => {
    const json3 = JSON.stringify({
      events: [
        { tStartMs: 1000, dDurationMs: 1800, segs: [{ utf8: 'Hello ' }, { utf8: 'everyone' }] },
        { tStartMs: 2800, dDurationMs: 2000, segs: [{ utf8: 'welcome back.' }] },
      ],
    });
    const cues = parseYouTubeJson3(json3);
    assert.equal(cues.length, 2);
    assert.equal(cues[0].text, 'Hello everyone');
    assert.equal(cues[0].startMs, 1000);
    assert.equal(cues[0].endMs, 2800);
    assert.equal(parseTimedTextPayload(json3).length, 2);
  });

  it('parses YouTube XML (srv3 & legacy) and WebVTT formats', () => {
    const xmlSrv3 = '<timedtext><body><p t="500" d="1500"><s>WebGPU &amp; Chrome</s></p></body></timedtext>';
    const c1 = parseYouTubeXml(xmlSrv3);
    assert.equal(c1.length, 1);
    assert.equal(c1[0].text, 'WebGPU & Chrome');
    assert.equal(c1[0].startMs, 500);

    const xmlLegacy = '<transcript><text start="2.5" dur="1.5">Line &quot;one&quot;</text></transcript>';
    const c2 = parseYouTubeXml(xmlLegacy);
    assert.equal(c2.length, 1);
    assert.equal(c2[0].text, 'Line "one"');
    assert.equal(c2[0].startMs, 2500);

    const vtt = `WEBVTT

00:00:01.000 --> 00:00:03.500
First subtitle line

00:04.000 --> 00:06.250
<i>Second</i> line`;
    const c3 = parseWebVtt(vtt);
    assert.equal(c3.length, 2);
    assert.equal(c3[0].text, 'First subtitle line');
    assert.equal(c3[1].text, 'Second line');
    assert.equal(c3[1].endMs, 6250);
  });

  it('merges fragmented ASR cues into full sentences and preserves sentence boundaries', () => {
    const fragmented = [
      { id: '1', startMs: 1000, endMs: 2100, text: 'Local models can run' },
      { id: '2', startMs: 2200, endMs: 3600, text: 'right inside Chrome.' },
      { id: '3', startMs: 3800, endMs: 5200, text: 'No cloud API needed.' },
    ];
    const merged = mergeSubtitleCues(fragmented);
    assert.equal(merged.length, 2);
    assert.equal(merged[0].text, 'Local models can run right inside Chrome.');
    assert.equal(merged[0].startMs, 1000);
    assert.equal(merged[0].endMs, 3600);
    assert.equal(merged[1].text, 'No cloud API needed.');
  });

  it('binary-searches active cue index accurately', () => {
    const cues = [
      { id: '1', startMs: 1000, endMs: 3000, text: 'A' },
      { id: '2', startMs: 4000, endMs: 6000, text: 'B' },
    ];
    assert.equal(findActiveCueIndex(cues, 500), -1);
    assert.equal(findActiveCueIndex(cues, 1500), 0);
    assert.equal(findActiveCueIndex(cues, 3500), -1);
    assert.equal(findActiveCueIndex(cues, 4000), 1);
    assert.equal(findActiveCueIndex(cues, 6500), -1);
  });
});

describe('rules engine (per-scene multi-model, domains, curated sites, input auto-lang)', () => {
  it('supports multiple simultaneously enabled models routed independently per scene and migrates legacy hy-mt', () => {
    assert.equal(normalizeEngineId('hy-mt'), 'hy-mt-1.8b');
    assert.equal(normalizeEngineId('translategemma-4b'), 'translategemma-4b');

    const migrated = mergeSettings({
      engine: 'hy-mt' as unknown as 'hy-mt-1.8b',
      sceneEngines: {
        page: 'chrome',
        selection: 'hy-mt-1.8b',
        input: 'qwen3-0.6b',
        subtitle: 'hy-mt-1.8b',
        panel: 'translategemma-4b',
      },
    });
    assert.equal(migrated.engine, 'hy-mt-1.8b');
    assert.deepEqual(migrated.enabledLocalModels.sort(), [
      'hy-mt-1.8b',
      'qwen3-0.6b',
      'translategemma-4b',
    ]);
    assert.equal(resolveEngineForScene(migrated, 'page'), 'chrome');
    assert.equal(resolveEngineForScene(migrated, 'selection'), 'hy-mt-1.8b');
    assert.equal(resolveEngineForScene(migrated, 'input'), 'qwen3-0.6b');
    assert.equal(resolveEngineForScene(migrated, 'panel'), 'translategemma-4b');
    assert.equal(resolveEngineForScene(migrated, 'page', 'translategemma-4b'), 'translategemma-4b');
  });

  it('enforces domain rule priority: never > always > default', () => {
    assert.equal(normalizeDomain('https://www.GitHub.com/foo/bar'), 'github.com');
    assert.equal(domainMatchesPattern('sub.github.com', 'github.com'), true);
    assert.equal(domainMatchesPattern('notgithub.com', 'github.com'), false);

    const settings = {
      alwaysTranslateDomains: ['github.com', 'news.ycombinator.com'],
      neverTranslateDomains: ['gist.github.com'],
      disabledDomains: [],
    };
    assert.equal(resolveDomainPolicy('github.com', settings), 'always');
    assert.equal(resolveDomainPolicy('gist.github.com', settings), 'never');
    assert.equal(resolveDomainPolicy('example.org', settings), 'default');
  });

  it('matches curated high-traffic site rules accurately', () => {
    assert.equal(matchCuratedSiteRule('x.com')?.id, 'x');
    assert.equal(matchCuratedSiteRule('www.github.com')?.id, 'github');
    assert.equal(matchCuratedSiteRule('news.ycombinator.com')?.id, 'hackernews');
    assert.equal(matchCuratedSiteRule('myblog.substack.com')?.id, 'medium');
    assert.equal(matchCuratedSiteRule('arxiv.org')?.id, 'arxiv');
    assert.equal(matchCuratedSiteRule('random-unknown.test'), null);
  });

  it('auto-matches webpage language for input translation when enabled', () => {
    const resJa = resolveInputTargetLanguage({
      inputText: '你好世界',
      pageLangAttr: 'ja-JP',
      settings: { inputTargetLang: 'en', inputAutoPageLang: true },
    });
    assert.deepEqual(resJa, { targetLang: 'ja', matchedPageLang: true });

    // Same language as page falls back to configured inputTargetLang
    const resSame = resolveInputTargetLanguage({
      inputText: '你好世界',
      pageLangAttr: 'zh-CN',
      settings: { inputTargetLang: 'en', inputAutoPageLang: true },
    });
    assert.deepEqual(resSame, { targetLang: 'en', matchedPageLang: false });

    // Disabled auto-match always uses configured inputTargetLang
    const resOff = resolveInputTargetLanguage({
      inputText: '你好世界',
      pageLangAttr: 'ja',
      settings: { inputTargetLang: 'en', inputAutoPageLang: false },
    });
    assert.deepEqual(resOff, { targetLang: 'en', matchedPageLang: false });
  });

  it('handles enable (resident auto-expand) and unload/delete (fallback routing) cleanly', () => {
    assert.equal(DEFAULT_SETTINGS.autoUnloadMinutes, 0);

    const base = mergeSettings({
      engine: 'hy-mt-1.8b',
      enabledLocalModels: ['hy-mt-1.8b'],
      maxResidentModels: 1,
      sceneEngines: {
        page: 'chrome',
        selection: 'hy-mt-1.8b',
        input: 'hy-mt-1.8b',
        subtitle: 'inherit',
        panel: 'hy-mt-1.8b',
      },
    });

    // Enabling a 2nd local model expands maxResidentModels so the 1st stays resident
    const enabled2 = mergeSettings({
      ...base,
      ...enableLocalModelInSettings(base, 'qwen3-0.6b'),
    });
    assert.deepEqual(enabled2.enabledLocalModels.sort(), ['hy-mt-1.8b', 'qwen3-0.6b']);
    assert.equal(enabled2.maxResidentModels, 2);

    // Unloading/deleting hy-mt-1.8b falls back global & scene routes to remaining model (qwen3-0.6b)
    const afterUnloadOne = mergeSettings({
      ...enabled2,
      ...disableLocalModelInSettings(enabled2, 'hy-mt-1.8b'),
    });
    assert.deepEqual(afterUnloadOne.enabledLocalModels, ['qwen3-0.6b']);
    assert.equal(afterUnloadOne.engine, 'qwen3-0.6b');
    assert.equal(afterUnloadOne.sceneEngines.selection, 'inherit');
    assert.equal(resolveEngineForScene(afterUnloadOne, 'selection'), 'qwen3-0.6b');

    // Unloading the last local model falls back cleanly to chrome
    const afterUnloadAll = mergeSettings({
      ...afterUnloadOne,
      ...disableLocalModelInSettings(afterUnloadOne, 'qwen3-0.6b'),
    });
    assert.deepEqual(afterUnloadAll.enabledLocalModels, []);
    assert.equal(afterUnloadAll.engine, 'chrome');
    assert.equal(resolveEngineForScene(afterUnloadAll, 'selection'), 'chrome');
  });
});
