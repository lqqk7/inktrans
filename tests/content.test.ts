import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { isTripleSpaceAtEnd, looksLikeCode } from '../src/content/input-translator.js';
import {
  cleanCueText,
  decodeHtmlEntities,
  getYouTubeVideoIdFromUrl,
  parseWebVtt,
  parseYouTubeXml,
} from '../src/shared/subtitles.js';

describe('subtitle text cleaning', () => {
  it('decodes entities after stripping tags so literal < > survive', () => {
    assert.equal(cleanCueText('a &lt; b and c &gt; d'), 'a < b and c > d');
    assert.equal(cleanCueText('<i>Hello</i> <c.yellow>world</c>'), 'Hello world');
    assert.equal(cleanCueText('<00:00:01.000>timed <b>word</b>'), 'timed word');
  });

  it('keeps literal comparisons that are not tag-like', () => {
    assert.equal(cleanCueText('if a < b and c > d'), 'if a < b and c > d');
  });

  it('keeps invalid numeric entities instead of throwing', () => {
    assert.equal(decodeHtmlEntities('x&#99999999;y'), 'x&#99999999;y');
    assert.equal(decodeHtmlEntities('&#xD800;'), '&#xD800;');
    assert.equal(decodeHtmlEntities('&#x110000;'), '&#x110000;');
    assert.equal(decodeHtmlEntities('&#65;&#x42;'), 'AB');
  });

  it('decodes in a single pass', () => {
    assert.equal(decodeHtmlEntities('&amp;#60;'), '&#60;');
    assert.equal(decodeHtmlEntities('&amp;lt;'), '&lt;');
  });

  it('does not fail the whole track on a bad entity', () => {
    const vtt = 'WEBVTT\n\n00:00.000 --> 00:01.000\nbad &#99999999; ok\n\n00:01.000 --> 00:02.000\nnext\n';
    const cues = parseWebVtt(vtt);
    assert.equal(cues.length, 2);
    assert.equal(cues[0].text, 'bad &#99999999; ok');
  });

  it('handles double-encoded legacy YouTube XML text', () => {
    const xml = '<transcript><text start="0" dur="1">I&amp;#39;m here &lt;i&gt;now&lt;/i&gt;</text><text start="1" dur="1">a &lt; b</text></transcript>';
    const cues = parseYouTubeXml(xml);
    assert.equal(cues[0].text, "I'm here now");
    assert.equal(cues[1].text, 'a < b');
  });
});

describe('YouTube video id', () => {
  it('extracts id from watch / shorts / embed URLs', () => {
    assert.equal(getYouTubeVideoIdFromUrl('https://www.youtube.com/watch?v=abcDEF12345&t=3'), 'abcDEF12345');
    assert.equal(getYouTubeVideoIdFromUrl('https://www.youtube.com/shorts/abcDEF12345'), 'abcDEF12345');
    assert.equal(getYouTubeVideoIdFromUrl('https://www.youtube.com/embed/abcDEF12345?x=1'), 'abcDEF12345');
    assert.equal(getYouTubeVideoIdFromUrl('https://www.youtube.com/'), '');
  });
});

describe('input triple-space trigger', () => {
  it('triggers only when caret is at end after two trailing spaces', () => {
    assert.equal(isTripleSpaceAtEnd('hello world  ', ''), true);
    assert.equal(isTripleSpaceAtEnd('hello world  ', 'tail'), false);
    assert.equal(isTripleSpaceAtEnd('hello world ', ''), false);
    assert.equal(isTripleSpaceAtEnd('hello  world', ''), false);
  });

  it('does not trigger on line-leading indentation', () => {
    assert.equal(isTripleSpaceAtEnd('  ', ''), false);
    assert.equal(isTripleSpaceAtEnd('first line\n  ', ''), false);
    assert.equal(isTripleSpaceAtEnd('first line\n\t  ', ''), false);
  });

  it('does not trigger when content looks like code', () => {
    assert.equal(looksLikeCode('```js\nconst a = 1;\n```'), true);
    assert.equal(looksLikeCode('function x() {\n    return 1;\n}'), true);
    assert.equal(looksLikeCode('plain sentence here'), false);
    assert.equal(isTripleSpaceAtEnd('```\ncode  ', ''), false);
    assert.equal(isTripleSpaceAtEnd('text\n    return x;  ', ''), false);
  });

  it('only judges the current line, so earlier indented paragraphs do not disable it', () => {
    assert.equal(isTripleSpaceAtEnd('  首段缩进\n第二段写完了  ', ''), true);
    assert.equal(isTripleSpaceAtEnd('```\ncode\n```\nafter fence  ', ''), true);
  });
});
