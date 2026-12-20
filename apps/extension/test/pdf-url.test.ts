import assert from 'node:assert/strict';
import { test } from 'node:test';
import { urlsOf } from '../src/pages/pdf/url.ts';

test('a URL with its scheme is tried as it is', () => {
  assert.deepEqual(urlsOf(' https://example.com/a.pdf '), ['https://example.com/a.pdf']);
  assert.deepEqual(urlsOf('http://localhost:8790/article.pdf'), ['http://localhost:8790/article.pdf']);
  assert.deepEqual(urlsOf('file:///home/me/a.pdf'), ['file:///home/me/a.pdf']);
  assert.deepEqual(urlsOf('javascript:alert(1)'), ['javascript:alert(1)'], 'kept as it is, so the viewer refuses it');
});

test('a URL with no scheme tries https first, and http first for this computer or the local network', () => {
  assert.deepEqual(urlsOf('example.com/a.pdf'), ['https://example.com/a.pdf', 'http://example.com/a.pdf']);
  assert.deepEqual(urlsOf('//cdn.example.com/a.pdf'), ['https://cdn.example.com/a.pdf', 'http://cdn.example.com/a.pdf']);
  assert.deepEqual(urlsOf('localhost:8790/article.pdf'), ['http://localhost:8790/article.pdf', 'https://localhost:8790/article.pdf']);
  assert.deepEqual(urlsOf('192.168.1.20/a.pdf'), ['http://192.168.1.20/a.pdf', 'https://192.168.1.20/a.pdf']);
  assert.deepEqual(urlsOf('   '), []);
});
