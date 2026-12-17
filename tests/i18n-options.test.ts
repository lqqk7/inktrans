import assert from 'node:assert/strict';
import fs from 'node:fs';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { OPTIONS_MESSAGES } from '../src/i18n/options.js';
import { CHROME_BUILTIN_SPEC, KOKORO_VOICES, LOCAL_TRANSLATION_MODELS } from '../src/shared/models.js';

// 测试经 esbuild 打包到 .test-build/ 后运行，相对路径以打包产物所在目录为基准
const OPTIONS_HTML = fileURLToPath(new URL('../src/options/options.html', import.meta.url));

const messages = OPTIONS_MESSAGES as Record<string, { zh: string; en: string }>;

function placeholders(text: string): string[] {
  return Array.from(text.matchAll(/\{(\w+)\}/g), (m) => m[1]).sort();
}

describe('options page i18n messages', () => {
  it('has non-empty zh and en text for every key', () => {
    const keys = Object.keys(messages);
    assert.ok(keys.length > 50);
    for (const key of keys) {
      const entry = messages[key];
      assert.ok(entry.zh.trim(), `${key}.zh is empty`);
      assert.ok(entry.en.trim(), `${key}.en is empty`);
    }
  });

  it('uses the same placeholders in zh and en', () => {
    for (const [key, entry] of Object.entries(messages)) {
      assert.deepEqual(placeholders(entry.en), placeholders(entry.zh), `${key} placeholders differ`);
    }
  });

  it('defines every data-i18n* key referenced by options.html', () => {
    const html = fs.readFileSync(OPTIONS_HTML, 'utf8');
    const refs = Array.from(
      html.matchAll(/data-i18n(?:-html|-title|-placeholder|-aria)?="([^"]+)"/g),
      (m) => m[1],
    );
    assert.ok(refs.length > 50, 'options.html should reference i18n keys');
    const missing = refs.filter((k) => !(k in messages));
    assert.deepEqual(missing, []);
  });
});

describe('model display fields', () => {
  it('provides English counterparts for every user-facing model field', () => {
    for (const m of LOCAL_TRANSLATION_MODELS) {
      for (const field of [
        m.labelEn,
        m.shortLabelEn,
        m.tierTagEn,
        m.descriptionEn,
        m.vramRequirementEn,
        m.deviceAdviceEn,
        m.speedProfileEn,
        m.languagesNoteEn,
      ]) {
        assert.ok(field.trim(), `${m.id} has an empty English field`);
        assert.doesNotMatch(field, /[一-鿿]/, `${m.id}: ${field}`);
      }
      assert.equal(m.bestScenesEn.length, m.bestScenes.length);
    }
    assert.ok(CHROME_BUILTIN_SPEC.shortLabelEn.trim());
    for (const v of KOKORO_VOICES) {
      assert.ok(v.labelEn.trim());
      assert.doesNotMatch(v.labelEn, /[一-鿿]/);
    }
  });
});
