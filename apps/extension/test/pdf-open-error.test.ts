import assert from 'node:assert/strict';
import { test } from 'node:test';
import { errorText, translator } from '@meng/ui/i18n';
import { OPEN_CANCELLED, openErrorOf } from '../src/pages/pdf/open-error.ts';

const failure = (name: string, message: string): Error => Object.assign(new Error(message), { name });

test('what pdf.js throws becomes a code of the catalog, so its English message is never shown', () => {
  assert.deepEqual(openErrorOf(failure('PasswordException', 'No password given'), false), { code: 'viewer_pdf_locked' });
  assert.deepEqual(openErrorOf(failure('InvalidPDFException', 'Invalid PDF structure.'), false), { code: 'viewer_pdf_invalid' });
  assert.deepEqual(openErrorOf(failure('UnknownErrorException', 'Something broke'), false), { code: 'viewer_pdf_unreadable' });
  assert.deepEqual(openErrorOf('a string', false), { code: 'viewer_pdf_unreadable' });
  assert.deepEqual(openErrorOf(failure('AbortException', 'Loading aborted'), true), { code: OPEN_CANCELLED }, 'a closed password prompt is no failure');
  for (const locale of ['vi', 'en'] as const) {
    const t = translator(locale);
    for (const code of ['viewer_pdf_locked', 'viewer_pdf_invalid', 'viewer_pdf_unreadable']) {
      const text = errorText(t, code);
      assert.doesNotMatch(text, /viewer_pdf|password given|Invalid PDF structure/);
    }
  }
});
