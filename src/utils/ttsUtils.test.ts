import assert from 'node:assert/strict';
import test from 'node:test';
import { concatAudioChunks, splitTtsTextChunks, stripId3v2Header } from './ttsUtils.ts';

test('splitTtsTextChunks keeps short text in a single chunk', () => {
  const chunks = splitTtsTextChunks('  Hola,   ¿cómo estás hoy?  ', 180);
  assert.deepEqual(chunks, ['Hola, ¿cómo estás hoy?']);
});

test('splitTtsTextChunks splits multi-sentence text without exceeding maxLength', () => {
  const text =
    'Primero cortamos la cebolla en tiras muy finas para que se cocine rápido. ' +
    'Después añadimos un poco de aceite de oliva virgen extra en la sartén caliente. ' +
    'Por último servimos con pan tostado.';
  const chunks = splitTtsTextChunks(text, 100);
  assert.ok(chunks.length >= 2);
  for (const c of chunks) {
    assert.ok(c.length <= 100, `chunk exceeded limit: ${c.length}`);
  }
  assert.equal(chunks.join(' '), text);
});

test('splitTtsTextChunks splits overly long single sentence on word boundaries', () => {
  const longSentence = Array.from({ length: 25 }, (_, i) => `palabra${i}`).join(' ');
  const chunks = splitTtsTextChunks(longSentence, 60);
  assert.ok(chunks.length > 2);
  for (const c of chunks) {
    assert.ok(c.length <= 60);
  }
  assert.equal(chunks.join(' '), longSentence);
});

test('stripId3v2Header removes ID3v2 header when present and concatAudioChunks merges cleanly', () => {
  // ID3v2 tag with synchsafe size = 3 ("ID3" + 7 bytes header + 3 bytes tag payload)
  const chunk1 = new Uint8Array([0x49, 0x44, 0x33, 3, 0, 0, 0, 0, 0, 3, 1, 2, 3, 0xff, 0xfb]);
  const chunk2 = new Uint8Array([0x49, 0x44, 0x33, 3, 0, 0, 0, 0, 0, 2, 9, 9, 0xff, 0xf3]);

  assert.deepEqual(Array.from(stripId3v2Header(chunk2)), [0xff, 0xf3]);
  const merged = concatAudioChunks([chunk1, chunk2]);
  assert.deepEqual(Array.from(merged), [0x49, 0x44, 0x33, 3, 0, 0, 0, 0, 0, 3, 1, 2, 3, 0xff, 0xfb, 0xff, 0xf3]);
});
