import { expect, test } from 'bun:test';
import { emphasisOf } from '../src/lib/emphasis.ts';

test('a stretch wrapped in ** is bold and loses its asterisks', () => {
  expect(emphasisOf('không chỉ sức khoẻ mà là **tinh thần** không chịu khuất phục')).toEqual([
    { text: 'không chỉ sức khoẻ mà là ', bold: false },
    { text: 'tinh thần', bold: true },
    { text: ' không chịu khuất phục', bold: false },
  ]);
  expect(emphasisOf('**bền bỉ**, **kiên cường**')).toEqual([
    { text: 'bền bỉ', bold: true }, { text: ', ', bold: false }, { text: 'kiên cường', bold: true },
  ]);
});

test('text with no pair stays as written', () => {
  expect(emphasisOf('')).toEqual([{ text: '', bold: false }]);
  expect(emphasisOf('2 ** 3 = 8')).toEqual([{ text: '2 ** 3 = 8', bold: false }]);
  expect(emphasisOf('đang viết **tinh th')).toEqual([{ text: 'đang viết **tinh th', bold: false }]);
  expect(emphasisOf('**dòng một\ndòng hai**')).toEqual([{ text: '**dòng một\ndòng hai**', bold: false }]);
  expect(emphasisOf('a * b * c')).toEqual([{ text: 'a * b * c', bold: false }]);
});

test('the pieces put together are the text without its marks', () => {
  const text = 'So sánh: **resilient** ≠ <b>stubborn</b> & **tough**.';
  expect(emphasisOf(text).map((run) => run.text).join('')).toBe('So sánh: resilient ≠ <b>stubborn</b> & tough.');
});
