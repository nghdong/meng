import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LIMITS } from '@meng/domain';
import { PART, contextOf, sentenceAt } from '../src/content/sentence.ts';

const sentence = (text: string, word: string): string => {
  const at = text.indexOf(word);
  return text.slice(...sentenceAt(text, at, at + word.length)).replace(/\s+/g, ' ').trim();
};

test('Test 50: a stop ends a sentence unless there is a reason to doubt it', () => {
  assert.equal(sentence('It rained. Dr. Lee closed the clinic. Nobody came.', 'clinic'), 'Dr. Lee closed the clinic.');
  assert.equal(sentence('They moved to San Jose, CA. Sixty people work there.', 'work'), 'Sixty people work there.', 'capitals are not the Latin form');
  assert.equal(sentence('See Fig. 3 for the delay. It grew.', 'delay'), 'See Fig. 3 for the delay.');
  assert.equal(sentence('The U.S. economy grew. Rates fell.', 'economy'), 'The U.S. economy grew.');
  assert.equal(sentence('He moved to the U.S. The firm followed.', 'firm'), 'The firm followed.');
  assert.equal(sentence('Take vitamin C. The body needs it.', 'body'), 'The body needs it.');
  assert.equal(sentence('Buy pens, paper, etc. Then leave.', 'leave'), 'Then leave.');
  assert.equal(sentence('“Stop!” she said, and the car slowed. It stalled.', 'slowed'), '“Stop!” she said, and the car slowed.');
  assert.equal(sentence('Wait… is it over? No.', 'over'), 'Wait… is it over?');
  assert.equal(sentence('The tide locks it.[3] The Moon follows.', 'Moon'), 'The Moon follows.');
});

test('Test 50: people who write in small letters still end their sentences', () => {
  assert.equal(sentence('i tried that. it broke my build. any ideas?', 'broke'), 'it broke my build.');
});

test('Test 50: the sentence ends after the last letter taken, over as many sentences as the selection runs', () => {
  const text = 'One came. Two left. Three stayed.';
  const from = text.indexOf('came');
  assert.equal(text.slice(...sentenceAt(text, from, text.indexOf('left') + 4)).trim(), 'One came. Two left.');
  assert.equal(text.slice(...sentenceAt(text, from, text.indexOf('left.') + 5)).trim(), 'One came. Two left.', 'its stop is its own end');
});

test('Test 50: a line only wrapped goes on in the next, a line ended on purpose does not', () => {
  const mail = 'The committee concluded after a long night of talks that the Treasury\nDepartment had been negligent in its oversight of the regional banks and\nthat no one would resign.';
  assert.equal(sentence(mail, 'negligent'), mail.replaceAll('\n', ' '));
  assert.equal(sentence('Ingredients\nTwo eggs\nA pinch of salt', 'eggs'), 'Two eggs');
  assert.equal(sentence('omg the landlord is so stubborn\ni told him twice about the leak\nstill nothing', 'twice'), 'i told him twice about the leak', 'short lines of a chat, in small letters');
  assert.equal(sentence('hot take: brevity is so very much overrated these days\n\nlong emails are fine', 'brevity'), 'hot take: brevity is so very much overrated these days', 'a blank line');
  assert.equal(sentence('Prices fell\nand rents rose\novernight.', 'rents'), 'Prices fell and rents rose overnight.', 'short lines that go on to a stop');
  assert.equal(sentence('The loss is L = a + b\nwhich we minimise jointly.', 'minimise'), 'The loss is L = a + b which we minimise jointly.');
  assert.equal(sentence('He came home late\nanh ấy về nhà muộn', 'home'), 'He came home late', 'a translation set under its sentence');
  assert.equal(sentence(`Prices fell${PART}and rents rose.`, 'rents'), 'and rents rose.', 'two blocks');
});

test('Test 50: a sentence or a paragraph over its limit is cut around the word, between words', () => {
  const long = `${'before '.repeat(400)}TARGET ${'after '.repeat(400)}`;
  const at = long.indexOf('TARGET');
  const { sentence: cut, paragraph } = contextOf(long, at, at + 6);
  assert.ok(cut.length <= LIMITS.sentence && paragraph.length <= LIMITS.paragraph);
  assert.match(cut, /^…before .*before TARGET after .*after…$/);
  assert.match(paragraph, /^…before .*TARGET.*after…$/);
});
