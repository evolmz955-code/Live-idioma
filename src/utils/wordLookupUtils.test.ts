import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildWordLookupCacheKey,
  lookupOfflineWordMeaning,
  tokenizeClickableText,
} from './wordLookupUtils.ts';

test('tokenizeClickableText splits Spanish sentence while preserving punctuation and spaces', () => {
  const tokens = tokenizeClickableText('Buenas tardes, ¿me pones un café?');
  const words = tokens.filter((t) => t.isWord).map((t) => t.cleanWord);

  assert.deepEqual(words, ['Buenas', 'tardes', 'me', 'pones', 'un', 'café']);
  assert.equal(tokens.map((t) => t.text).join(''), 'Buenas tardes, ¿me pones un café?');
});

test('tokenizeClickableText splits Persian sentence cleanly including ZWNJ and diacritics', () => {
  const tokens = tokenizeClickableText('لطفاً سفر کردن همراه با زیرنویس زنده می‌خواهم.');
  const words = tokens.filter((t) => t.isWord).map((t) => t.cleanWord);

  assert.deepEqual(words, ['لطفاً', 'سفر', 'کردن', 'همراه', 'با', 'زیرنویس', 'زنده', 'می‌خواهم']);
});

test('lookupOfflineWordMeaning resolves Spanish and Persian words case-insensitively', () => {
  const cafe = lookupOfflineWordMeaning('Café');
  assert.ok(cafe);
  assert.equal(cafe.meaningPersian, 'قهوه');
  assert.equal(cafe.spanishEquivalent, 'café');

  const persian = lookupOfflineWordMeaning('زیرنویس');
  assert.ok(persian);
  assert.equal(persian.spanishEquivalent, 'subtítulos');
});

test('buildWordLookupCacheKey normalizes case and trims sentence', () => {
  const keyA = buildWordLookupCacheKey('Café', true, 'Un café con leche');
  const keyB = buildWordLookupCacheKey('café', true, 'un café con leche');
  assert.equal(keyA, keyB);
});
