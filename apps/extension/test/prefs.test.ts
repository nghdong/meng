import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { DEFAULT_LOCALE, MESSAGES } from '@meng/ui/i18n';
import { BYOK_MAX, DEFAULT_EXTENSION_PREFS, DEFAULT_VIDEO_PREFS, M_TIPS, OCR_TIPS, PDF_HINTS, byokOf, extensionPrefsOf, videoPrefsOf } from '../src/storage.ts';
import { DEFAULT_DOT_PREFS, DOT_RANGES, dotOf, videoPrefsOf as videoPrefsOfMessage } from '../src/protocol.ts';

test('Meng has one look: a UI style stored by an older version is dropped when read, and Options names no style', () => {
  assert.deepEqual(extensionPrefsOf({ uiStyle: 'office', snapToWord: false } as Partial<typeof DEFAULT_EXTENSION_PREFS>), { snapToWord: false, hoverLookup: false, dot: {}, locale: DEFAULT_LOCALE, pinned: 'explanation', mTipsLeft: 5, pdfHintsLeft: 3, ocrTipsLeft: 3, video: { meng: true, vietnamese: 'paused', view: 'sentence', size: 1, hoverPause: true, background: 'dark', replay: true } });
  assert.deepEqual(extensionPrefsOf({ uiStyle: 'neon' } as Partial<typeof DEFAULT_EXTENSION_PREFS>), DEFAULT_EXTENSION_PREFS, 'written by a newer version');
  for (const messages of Object.values(MESSAGES)) assert.deepEqual(Object.keys(messages).filter((key) => key.startsWith('style.') || key.startsWith('options.style')), []);
});

test('the "underline every place" switch is gone: a value stored by an older version is dropped when read', () => {
  const stored = { underlineAll: false } as Partial<typeof DEFAULT_EXTENSION_PREFS>;
  assert.deepEqual(extensionPrefsOf(stored), { snapToWord: true, hoverLookup: false, dot: {}, locale: DEFAULT_LOCALE, pinned: 'explanation', mTipsLeft: 5, pdfHintsLeft: 3, ocrTipsLeft: 3, video: { meng: true, vietnamese: 'paused', view: 'sentence', size: 1, hoverPause: true, background: 'dark', replay: true } });
});

test('the interface language is Vietnamese on a new device, the stored choice is kept, and an unknown one falls back', () => {
  assert.equal(DEFAULT_EXTENSION_PREFS.locale, 'vi');
  assert.equal(extensionPrefsOf(undefined).locale, 'vi', 'nothing stored yet');
  assert.equal(extensionPrefsOf({ snapToWord: false }).locale, 'vi', 'prefs stored before the switch existed');
  assert.equal(extensionPrefsOf({ locale: 'en' }).locale, 'en');
  assert.equal(extensionPrefsOf({ locale: 'fr' as never }).locale, 'vi', 'written by a newer version');
});

test('looking up by resting on the M dot is off until the reader turns it on', () => {
  assert.equal(DEFAULT_EXTENSION_PREFS.hoverLookup, false);
  assert.equal(extensionPrefsOf({ snapToWord: true }).hoverLookup, false, 'prefs stored before the switch existed');
  assert.equal(extensionPrefsOf({ hoverLookup: true }).hoverLookup, true);
  assert.equal(extensionPrefsOf({ hoverLookup: 'yes' as never }).hoverLookup, false);
});

test('only the values of the M dot that the reader changed are kept, so a later default reaches everyone who left it alone', () => {
  assert.deepEqual(extensionPrefsOf({ hoverLookup: true }).dot, {}, 'prefs stored before the values existed');
  assert.deepEqual(extensionPrefsOf({ dot: { aside: 20, size: DEFAULT_DOT_PREFS.size } }).dot, { aside: 20 }, 'back at the default is no change');
  assert.deepEqual(extensionPrefsOf({ dot: { aside: 400, rest: 0, size: 'x', fade: null, colour: 'grey' } as never }).dot, { aside: DOT_RANGES.aside.max, rest: DOT_RANGES.rest.min }, 'each inside its range, and nothing else');
  assert.deepEqual(extensionPrefsOf({ dot: null as never }).dot, {});
});

test('the values of the M dot count only while hovering looks up, since Options shows them only then', () => {
  assert.deepEqual(dotOf({ hoverLookup: true, dot: { aside: 12 } }), { ...DEFAULT_DOT_PREFS, aside: 12 });
  assert.deepEqual(dotOf({ hoverLookup: false, dot: { aside: 12 } }), DEFAULT_DOT_PREFS);
  for (const [key, { min, max, step }] of Object.entries(DOT_RANGES)) {
    const value = DEFAULT_DOT_PREFS[key as keyof typeof DEFAULT_DOT_PREFS];
    assert.ok(value >= min && value <= max && (value - min) % step === 0, `${key}: the slider can stand on its default`);
  }
});

test('the tooltip beside the M shows the first few times: a new device starts with all of them, and a stored count stays in range', () => {
  assert.equal(extensionPrefsOf(undefined).mTipsLeft, M_TIPS, 'nothing stored yet');
  assert.equal(extensionPrefsOf({ snapToWord: true }).mTipsLeft, M_TIPS, 'prefs stored before the count existed');
  assert.equal(extensionPrefsOf({ mTipsLeft: 2 }).mTipsLeft, 2);
  assert.equal(extensionPrefsOf({ mTipsLeft: 0 }).mTipsLeft, 0);
  assert.equal(extensionPrefsOf({ mTipsLeft: -3 }).mTipsLeft, 0);
  assert.equal(extensionPrefsOf({ mTipsLeft: 'x' as never }).mTipsLeft, M_TIPS);
});

test('the hint under "Đọc PDF" shows the first few times the panel opens, also on a device that stored prefs before the hint existed', () => {
  assert.equal(extensionPrefsOf(undefined).pdfHintsLeft, PDF_HINTS);
  assert.equal(extensionPrefsOf({ mTipsLeft: 0 }).pdfHintsLeft, PDF_HINTS, 'updated from 0.2.0');
  assert.equal(extensionPrefsOf({ pdfHintsLeft: 0 }).pdfHintsLeft, 0);
  assert.equal(extensionPrefsOf({ pdfHintsLeft: 9 }).pdfHintsLeft, PDF_HINTS);
});

test('the chim Lạc tells how to pick the words of an image only during the first reads, also on a device that stored prefs before the count existed', () => {
  assert.equal(extensionPrefsOf(undefined).ocrTipsLeft, OCR_TIPS);
  assert.equal(extensionPrefsOf({ mTipsLeft: 0, pdfHintsLeft: 0 }).ocrTipsLeft, OCR_TIPS, 'updated from 0.3.0');
  assert.equal(extensionPrefsOf({ ocrTipsLeft: 0 }).ocrTipsLeft, 0);
  assert.equal(extensionPrefsOf({ ocrTipsLeft: 7 }).ocrTipsLeft, OCR_TIPS);
});

test('the BYOK order: the one provider stored before Gemini becomes a list of one, and no key stored means an empty list', () => {
  assert.deepEqual(byokOf(null), [], 'stored before Gemini, with no key');
  assert.deepEqual(byokOf(undefined), [], 'nothing stored yet');
  assert.deepEqual(byokOf({ provider: 'anthropic', model: null }), [{ id: 'anthropic', provider: 'anthropic', model: null }], 'stored before Gemini, with a key');
  assert.deepEqual(byokOf([{ provider: 'google', model: null }, { provider: 'anthropic', model: 'claude-haiku-5-5' }]),
    [{ id: 'google', provider: 'google', model: null }, { id: 'anthropic', provider: 'anthropic', model: 'claude-haiku-5-5' }], 'stored with one key per provider: the provider is the id');
  assert.deepEqual(byokOf([{ id: 'anthropic', provider: 'anthropic', model: null }, { id: 'k2', provider: 'anthropic', model: null }, { id: 'k2', provider: 'google', model: null }]),
    [{ id: 'anthropic', provider: 'anthropic', model: null }, { id: 'k2', provider: 'anthropic', model: null }], 'two keys of one provider stay, a repeated id is dropped');
  assert.equal(byokOf(Array.from({ length: 8 }, (_, index) => ({ id: `k${index}`, provider: 'google', model: null }))).length, BYOK_MAX, 'no more than five keys');
  assert.deepEqual(byokOf([{ model: null }, 'x']), [], 'entries with no provider are dropped');
});

test('the popup pins Explanation on a new device, keeps a stored pin or no pin, and a pin from a newer version falls back', () => {
  assert.equal(DEFAULT_EXTENSION_PREFS.pinned, 'explanation');
  assert.equal(extensionPrefsOf({ snapToWord: true }).pinned, 'explanation', 'prefs stored before the pin existed');
  assert.equal(extensionPrefsOf({ pinned: 'dictionary' }).pinned, 'dictionary');
  assert.equal(extensionPrefsOf({ pinned: null }).pinned, null, 'unpinned: the card shows the word and its meaning only');
  assert.equal(extensionPrefsOf({ pinned: 'examples' as never }).pinned, 'explanation', 'written by a newer version');
});

test('Meng\'s subtitles on YouTube follow the video\'s captions, show whole sentences at the "Vừa" size, with the Vietnamese only while paused; a stored choice is kept and an unknown one falls back', () => {
  assert.deepEqual(DEFAULT_EXTENSION_PREFS.video, { meng: true, vietnamese: 'paused', view: 'sentence', size: 1, hoverPause: true, background: 'dark', replay: true });
  assert.deepEqual(extensionPrefsOf({ snapToWord: true }).video, DEFAULT_VIDEO_PREFS, 'prefs stored before the subtitles existed');
  assert.deepEqual(extensionPrefsOf({ video: { on: false, vietnamese: 'always' } as never }).video, { ...DEFAULT_VIDEO_PREFS, vietnamese: 'always' },
    'stored when M turned the subtitles on: `on: false` meant "not pressed yet", not "YouTube\'s captions", so Meng\'s subtitles are on');
  assert.equal(extensionPrefsOf({ video: { ...DEFAULT_VIDEO_PREFS, meng: false } }).video.meng, false, 'the reader chose YouTube\'s own captions');
  assert.deepEqual(extensionPrefsOf({ video: { ...DEFAULT_VIDEO_PREFS, vietnamese: 'off', view: 'short', size: 3, hoverPause: false, background: 'none', replay: false } }).video,
    { meng: true, vietnamese: 'off', view: 'short', size: 3, hoverPause: false, background: 'none', replay: false });
  assert.deepEqual(videoPrefsOf({ on: 'yes', vietnamese: 'karaoke', view: 'karaoke', size: 9, hoverPause: 1, background: 'blur', replay: 'no', extra: 1 }), DEFAULT_VIDEO_PREFS, 'sent by a page, or written by a newer version');
  assert.deepEqual(videoPrefsOf({ size: 1.5 }).size, DEFAULT_VIDEO_PREFS.size, 'a size between two steps');
  assert.deepEqual(videoPrefsOf(null), DEFAULT_VIDEO_PREFS);
});

test('the YouTube script reads the video prefs it is sent through the same parse as storage, so prefs from an earlier build show whole sentences', () => {
  assert.equal(videoPrefsOf, videoPrefsOfMessage, 'one parse path');
  assert.deepEqual(videoPrefsOfMessage({ on: true, vietnamese: 'paused' }), DEFAULT_VIDEO_PREFS, 'sent by a background of an earlier 0.4.0 build');
  const script = readFileSync(join(import.meta.dirname, '../src/content/youtube.ts'), 'utf8');
  assert.match(script, /let prefs = videoPrefsOf\(first\.video\);/, 'the prefs read at start');
  assert.match(script, /prefs = videoPrefsOf\(next\.video\);/, 'the prefs sent on a change');
  assert.doesNotMatch(script, /=\s*\w+\.video;/, 'no video prefs taken as sent');
});
