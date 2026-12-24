import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { CONTEXT_MENU_TITLES, localizeRuntimeText } from '../src/i18n/runtime.js';

const ROOT = path.resolve(process.cwd());
const BACKEND_FILES = [
  'src/background/index.ts',
  'src/offscreen/index.ts',
  'src/offscreen/worker.ts',
  'src/offscreen/kokoro-worker.ts',
  'src/engines/chrome-translator.ts',
  'src/engines/local-openai.ts',
  'src/shared/backup.ts',
];
const HAN = /[一-鿿]/;

/** 提取源码中含中文的字符串/模板字面量（跳过注释），${...} 以占位值代入。 */
function chineseLiterals(src: string): string[] {
  const out: string[] = [];
  const re = /\/\/[^\n]*|\/\*[\s\S]*?\*\/|'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|`(?:\\.|[^`\\])*`/g;
  for (const m of src.matchAll(re)) {
    const tok = m[0];
    if (tok.startsWith('//') || tok.startsWith('/*')) continue;
    const body = tok.slice(1, -1).replace(/\$\{[^}]*\}/g, 'x1');
    if (HAN.test(body)) out.push(body);
  }
  return out;
}

describe('runtime text localization', () => {
  it('keeps Chinese unchanged for zh and passes unknown text through', () => {
    assert.equal(localizeRuntimeText('翻译已中断', 'zh'), '翻译已中断');
    assert.equal(localizeRuntimeText('some upstream error', 'en'), 'some upstream error');
    assert.equal(localizeRuntimeText(undefined, 'en'), '');
  });

  it('maps parameterized progress and error text', () => {
    assert.equal(localizeRuntimeText('正在下载 onnx/model.onnx', 'en'), 'Downloading onnx/model.onnx');
    assert.equal(localizeRuntimeText('准备下载 Kokoro-82M (~88 MB)...', 'en'), 'Preparing to download Kokoro-82M (~88 MB)...');
    assert.equal(
      localizeRuntimeText('Chrome 内置翻译暂不支持 en → xx 语言对', 'en'),
      'Chrome built-in translation does not support en → xx yet',
    );
  });

  it('every user-facing Chinese literal in background/offscreen code has an English mapping', () => {
    const missing: string[] = [];
    for (const rel of BACKEND_FILES) {
      const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
      for (const lit of chineseLiterals(src)) {
        // 右键菜单标题由 CONTEXT_MENU_TITLES 管理
        if (Object.values(CONTEXT_MENU_TITLES).some((v) => v.zh === lit)) continue;
        if (HAN.test(localizeRuntimeText(lit, 'en'))) missing.push(`${rel}: ${lit}`);
      }
    }
    assert.deepEqual(missing, []);
  });

  it('context menu titles have both languages without Chinese in English', () => {
    for (const v of Object.values(CONTEXT_MENU_TITLES)) {
      assert.ok(v.zh && v.en);
      assert.ok(!HAN.test(v.en));
    }
  });
});
