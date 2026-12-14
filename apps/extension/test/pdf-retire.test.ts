import assert from 'node:assert/strict';
import { test } from 'node:test';
import { retireable } from '../src/pages/pdf/retire.ts';

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

test('a retired document answers no getPage, neither later nor already on the way, and forwards everything else', async () => {
  let fail: (error: Error) => void = () => {};
  const doc = {
    numPages: 3,
    secret: 'kept',
    getPage(number: number): Promise<unknown> {
      return number === 2 ? new Promise((_, reject) => { fail = reject; }) : Promise.resolve({ number });
    },
    title(this: { secret: string }) { return this.secret; },
  };
  const { doc: shown, retire } = retireable(doc);
  assert.equal(shown.numPages, 3);
  assert.equal(shown.title(), 'kept', 'methods keep their own document as this');
  assert.deepEqual(await shown.getPage(1), { number: 1 });

  const settled: string[] = [];
  shown.getPage(2).then(() => settled.push('resolved'), () => settled.push('rejected'));
  shown.getPage(3).then(() => settled.push('resolved'), () => settled.push('rejected'));
  retire();
  fail(new Error('Transport destroyed'));
  shown.getPage(1).then(() => settled.push('resolved'), () => settled.push('rejected'));
  await tick();
  await tick();
  assert.deepEqual(settled, [], 'pdf.js logs nothing for the pages of a document it no longer shows');
});

test('before it is retired, a failing page still fails', async () => {
  const { doc } = retireable({ getPage: (_number: number): Promise<unknown> => Promise.reject(new Error('bad page')) });
  await assert.rejects(doc.getPage(1), /bad page/);
});
