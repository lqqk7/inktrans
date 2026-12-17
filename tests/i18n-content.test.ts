import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  CONTENT_MESSAGES,
  contentLocale,
  engineName,
  langName,
  setContentLocale,
  t,
} from '../src/i18n/content.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CJK_RE = /[㐀-鿿＀-￯]/;

/** 去掉 JS/TS 源码中的注释，保留字符串、模板字符串与正则字面量内容。 */
function stripComments(src: string): string {
  let out = '';
  let i = 0;
  // 模板字符串内 ${ } 的嵌套深度栈
  const templateStack: number[] = [];
  let braceDepth = 0;
  const prevSignificant = () => {
    for (let j = out.length - 1; j >= 0; j--) {
      if (!/\s/.test(out[j])) return out[j];
    }
    return '';
  };
  // 这些关键字之后的 / 是正则字面量而非除号
  const REGEX_KEYWORDS = new Set(['return', 'typeof', 'case', 'do', 'else', 'in', 'of', 'void', 'yield', 'await', 'delete', 'instanceof', 'new']);
  const regexAllowed = () => {
    const p = prevSignificant();
    if (p === '' || '(,=:[!&|?{};+-*%<>~^'.includes(p)) return true;
    const word = /([A-Za-z_$][\w$]*)\s*$/.exec(out);
    return Boolean(word && REGEX_KEYWORDS.has(word[1]));
  };
  const readQuoted = (quote: string) => {
    out += src[i++];
    while (i < src.length && src[i] !== quote) {
      if (src[i] === '\\') out += src[i++];
      if (src[i] === '\n' && quote !== '`') break;
      out += src[i++];
    }
    if (i < src.length) out += src[i++];
  };
  const readTemplate = () => {
    // 已位于模板字符串内部
    while (i < src.length) {
      const c = src[i];
      if (c === '\\') {
        out += src[i++];
        out += src[i++];
      } else if (c === '`') {
        out += src[i++];
        return;
      } else if (c === '$' && src[i + 1] === '{') {
        out += '${';
        i += 2;
        templateStack.push(braceDepth);
        braceDepth += 1;
        return;
      } else {
        out += src[i++];
      }
    }
  };
  while (i < src.length) {
    const c = src[i];
    const n = src[i + 1];
    if (c === '/' && n === '/') {
      while (i < src.length && src[i] !== '\n') i++;
    } else if (c === '/' && n === '*') {
      const end = src.indexOf('*/', i + 2);
      const block = src.slice(i, end < 0 ? src.length : end + 2);
      out += block.replace(/[^\n]/g, '');
      i = end < 0 ? src.length : end + 2;
    } else if (c === '/' && regexAllowed()) {
      // 正则字面量
      out += src[i++];
      let inClass = false;
      while (i < src.length && src[i] !== '\n') {
        const r = src[i];
        if (r === '\\') {
          out += src[i++];
        } else if (r === '[') {
          inClass = true;
        } else if (r === ']') {
          inClass = false;
        } else if (r === '/' && !inClass) {
          out += src[i++];
          break;
        }
        out += src[i++];
      }
    } else if (c === '"' || c === "'") {
      readQuoted(c);
    } else if (c === '`') {
      out += src[i++];
      readTemplate();
    } else if (c === '{') {
      braceDepth += 1;
      out += src[i++];
    } else if (c === '}') {
      braceDepth -= 1;
      out += src[i++];
      if (templateStack.length && templateStack[templateStack.length - 1] === braceDepth) {
        templateStack.pop();
        readTemplate();
      }
    } else {
      out += src[i++];
    }
  }
  return out;
}

describe('content i18n messages', () => {
  it('every key has non-empty zh and en text', () => {
    for (const [key, entry] of Object.entries(CONTENT_MESSAGES)) {
      assert.ok(entry.zh.trim(), `${key} zh is empty`);
      assert.ok(entry.en.trim(), `${key} en is empty`);
    }
  });

  it('zh and en use the same placeholders', () => {
    const names = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
    for (const [key, entry] of Object.entries(CONTENT_MESSAGES)) {
      assert.deepEqual(names(entry.zh), names(entry.en), `${key} placeholders differ`);
    }
  });

  it('english text contains no CJK characters', () => {
    for (const [key, entry] of Object.entries(CONTENT_MESSAGES)) {
      assert.ok(!CJK_RE.test(entry.en), `${key} en contains CJK: ${entry.en}`);
    }
  });

  it('t / langName / engineName follow setContentLocale', () => {
    const before = contentLocale();
    try {
      setContentLocale('zh');
      assert.equal(t('card.retry'), '重译');
      assert.equal(t('input.done', { lang: '英语', stats: '12ms' }), '已译为英语 (12ms)');
      assert.equal(langName('ja'), '日语');
      assert.equal(engineName('chrome'), 'Chrome 原生');
      assert.equal(engineName('hy-mt-1.8b'), '混元 1.8B');

      assert.equal(setContentLocale('en'), true);
      assert.equal(setContentLocale('en'), false);
      assert.equal(t('card.retry'), 'Retry');
      assert.equal(langName('ja'), 'Japanese');
      assert.equal(engineName('chrome'), 'Chrome built-in');
      assert.equal(engineName('hy-mt-1.8b'), 'HY-MT 1.8B');
      assert.equal(engineName('qwen3-0.6b'), 'Qwen3 0.6B');
      assert.equal(
        t('common.translateFailedWith', { error: 'boom' }),
        'Translation failed: boom',
      );
    } finally {
      setContentLocale(before);
    }
  });
});

describe('content scripts contain no hard-coded UI Chinese', () => {
  it('comment stripper keeps strings and drops comments', () => {
    const sample = [
      "const a = '中'; // 注释",
      '/* 块注释 */ const b = `x${"文"}y`;',
      'const re = /\\/\\//g; const c = "字";',
      'function f(t) { return /```|~~~/.test(t) || /\'/.test(t); } // 尾注释',
    ].join('\n');
    const stripped = stripComments(sample);
    assert.ok(stripped.includes("'中'"));
    assert.ok(!stripped.includes('注释'));
    assert.ok(stripped.includes('"文"'));
    assert.ok(stripped.includes('"字"'));
    assert.ok(!stripped.includes('尾注释'));
  });

  it('src/content/*.ts has no CJK literals outside comments and console calls', () => {
    const dir = path.join(ROOT, 'src/content');
    const offenders: string[] = [];
    for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.ts'))) {
      const lines = stripComments(fs.readFileSync(path.join(dir, file), 'utf8')).split('\n');
      lines.forEach((line, idx) => {
        if (!CJK_RE.test(line)) return;
        if (/\bconsole\.(log|info|warn|error|debug)\(/.test(line)) return;
        offenders.push(`${file}:${idx + 1}: ${line.trim()}`);
      });
    }
    assert.deepEqual(offenders, []);
  });
});
