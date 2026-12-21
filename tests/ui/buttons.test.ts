import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';

/** Meng's button system (canvas "Hệ nút bấm của Meng", 20/12/2026): a button is `Button` or `IconButton` of `@meng/ui`, so its sizes, states, focus
 *  ring and tooltip are the same everywhere. A `<button>` written by hand with classes of its own drifts from them. The pages still hold some, kept
 *  here file by file; the numbers may only go down, and when they do this list goes down with them. */
const HAND_WRITTEN: Readonly<Record<string, number>> = {
  'apps/extension/src/pages/news-view.tsx': 2,
  'apps/extension/src/pages/options.tsx': 5,
  'apps/extension/src/pages/panel.tsx': 8,
  'apps/extension/src/pages/pdf/chrome.tsx': 5,
  'apps/extension/src/pages/pdf/note-buttons.tsx': 3,
  'apps/extension/src/pages/pdf/notes-ui.tsx': 3,
  'apps/extension/src/pages/pdf/seg.tsx': 1,
  'apps/extension/src/pages/pdf/sidebar.tsx': 2,
  'apps/extension/src/pages/quick-lookup.tsx': 5,
  'apps/extension/src/pages/report.tsx': 6,
  'apps/extension/src/pages/viewer.tsx': 1,
  'apps/web/src/app.tsx': 1,
  'apps/web/src/locale.tsx': 1,
  'apps/web/src/screens/admin.tsx': 2,
  'apps/web/src/screens/ai.tsx': 2,
  'apps/web/src/screens/word.tsx': 1,
  'apps/web/src/screens/words.tsx': 2,
  'apps/web/src/show.tsx': 1,
};

/** A native `title` on a button, where Meng's tooltip belongs (`IconButton`, or `Tooltip` round a `Button` with words). The same rule as above. */
const NATIVE_TITLE: Readonly<Record<string, number>> = {
  'apps/extension/src/pages/panel.tsx': 1,
  'apps/extension/src/pages/pdf/chrome.tsx': 12,
  'apps/extension/src/pages/pdf/note-buttons.tsx': 2,
  'apps/extension/src/pages/pdf/notes-ui.tsx': 2,
  'apps/extension/src/pages/quick-lookup.tsx': 3,
  'apps/extension/src/pages/report.tsx': 1,
  'apps/extension/src/pages/viewer.tsx': 1,
  'apps/web/src/locale.tsx': 1,
  'apps/web/src/screens/admin-reports.tsx': 2,
  'apps/web/src/screens/admin.tsx': 1,
};

const ROOT = new URL('../../', import.meta.url);
const sources = (): string[] =>
  ['apps/extension/src', 'apps/web/src'].flatMap((dir) =>
    readdirSync(new URL(dir, ROOT), { recursive: true, encoding: 'utf8' })
      .filter((name) => name.endsWith('.tsx'))
      .map((name) => `${dir}/${name}`),
  );

/** The opening tags of `<button` and `<Button` in a source: from the `<` to the `>` that closes the tag, past any `{…}` inside it. */
const buttonTags = (source: string): { tag: string; native: boolean }[] => {
  const tags: { tag: string; native: boolean }[] = [];
  for (const match of source.matchAll(/<(button|Button|IconButton)[\s>]/g)) {
    let depth = 0;
    let end = match.index + 1;
    for (; end < source.length; end++) {
      const char = source[end];
      if (char === '{') depth++;
      else if (char === '}') depth--;
      else if (char === '>' && depth === 0 && source[end - 1] !== '=') break;
    }
    tags.push({ tag: source.slice(match.index, end + 1), native: match[1] === 'button' });
  }
  return tags;
};

const count = (rule: (tag: { tag: string; native: boolean }) => boolean): Record<string, number> => {
  const found: Record<string, number> = {};
  for (const file of sources()) {
    const n = buttonTags(readFileSync(new URL(file, ROOT), 'utf8')).filter(rule).length;
    if (n > 0) found[file] = n;
  }
  return found;
};

test('a tag reader that sees past arrows and braces', () => {
  const tags = buttonTags('<button type="button" onClick={() => go(a > b)} className="x">A</button><Button title={t("x")} />');
  assert.deepEqual(tags.map(({ native }) => native), [true, false]);
  assert.match(tags[0]?.tag ?? '', /className="x">$/);
  assert.match(tags[1]?.tag ?? '', /title=/);
});

test('no new hand-written <button>: a page uses Button or IconButton of @meng/ui', () => {
  assert.deepEqual(count(({ native }) => native), HAND_WRITTEN, 'a file left the list or came onto it: write the button with @meng/ui, or lower its number here');
});

test('no native title on a button: an icon button carries Meng\'s tooltip', () => {
  assert.deepEqual(count(({ tag }) => /\stitle=/.test(tag)), NATIVE_TITLE, 'use IconButton (its label is the tooltip and the accessible name), or lower the number here');
});

test('the kit: a pointer on every button, a delete is never solid red, one tooltip', () => {
  const kit = (name: string): string => readFileSync(new URL(`packages/ui/src/components/${name}`, ROOT), 'utf8');
  const button = kit('button.tsx');
  assert.match(button, /cursor-pointer/);
  assert.match(button, /disabled:cursor-not-allowed/);
  assert.doesNotMatch(/destructive:[^\n]*/.exec(button)?.[0] ?? '', /bg-primary|bg-red-deep/);
  assert.match(button, /"destructive-quiet":\s*"text-ink-muted hover:bg-red-soft hover:text-red-press/);
  const tooltip = kit('tooltip.tsx');
  assert.match(tooltip, /const TOOLTIP_DELAY = 400/);
  assert.match(tooltip, /pointer-events-none/);
  assert.match(kit('icon-button.tsx'), /aria-label=\{label\}/);
  assert.match(kit('confirm-popover.tsx'), /initialFocus=\{keep\}/);
});
