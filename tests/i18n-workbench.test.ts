import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { WORKBENCH_MESSAGES } from '../src/i18n/workbench.js';
import { createTranslator } from '../src/shared/i18n.js';

const messages: Record<string, { zh: string; en: string }> = WORKBENCH_MESSAGES;
const placeholders = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

describe('workbench i18n messages', () => {
  it('every key has non-empty zh and en text', () => {
    for (const [key, entry] of Object.entries(messages)) {
      assert.ok(entry.zh.trim(), `${key} zh is empty`);
      assert.ok(entry.en.trim(), `${key} en is empty`);
    }
  });

  it('zh and en use the same placeholders', () => {
    for (const [key, entry] of Object.entries(messages)) {
      assert.deepEqual(placeholders(entry.en), placeholders(entry.zh), `${key} placeholder mismatch`);
    }
  });

  it('en text contains no CJK characters', () => {
    for (const [key, entry] of Object.entries(messages)) {
      assert.ok(!/[一-鿿]/.test(entry.en), `${key} en contains Chinese: ${entry.en}`);
    }
  });

  it('translator formats placeholders per locale', () => {
    let locale: 'zh' | 'en' = 'zh';
    const t = createTranslator(WORKBENCH_MESSAGES, () => locale);
    assert.equal(t('history.count', { n: 3 }), '共 3 条本地记录');
    locale = 'en';
    assert.equal(t('history.count', { n: 3 }), 'Local records: 3');
  });

  it('all data-i18n* keys referenced in workbench.html exist', () => {
    const html = fs.readFileSync(path.resolve(process.cwd(), 'src/workbench/workbench.html'), 'utf8');
    const keys = [...html.matchAll(/\sdata-i18n(?:-(?:html|title|placeholder|aria))?="([^"]+)"/g)].map(
      (m) => m[1],
    );
    assert.ok(keys.length > 20, `expected many data-i18n keys, found ${keys.length}`);
    const missing = keys.filter((k) => !(k in messages));
    assert.deepEqual(missing, [], `missing keys: ${missing.join(', ')}`);
  });
});
