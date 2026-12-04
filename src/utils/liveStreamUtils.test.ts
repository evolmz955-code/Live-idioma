import test from 'node:test';
import assert from 'node:assert/strict';
import {
  extractStreamingSegment,
  INITIAL_TURN_STATE,
  normalizeLanguageLabel,
} from './liveStreamUtils';

test('extractStreamingSegment holds short unpunctuated interim words as preview', () => {
  const res = extractStreamingSegment('First, slice the', INITIAL_TURN_STATE, false);
  assert.equal(res.toTranslate, null);
  assert.equal(res.interimPreview, 'First, slice the');
});

test('extractStreamingSegment flushes completed sentence immediately and skips duplicate on final', () => {
  const step1 = extractStreamingSegment('First, slice the onions thinly.', INITIAL_TURN_STATE, false);
  assert.equal(step1.toTranslate, 'First, slice the onions thinly.');
  assert.equal(step1.interimPreview, '');

  const step2 = extractStreamingSegment('First, slice the onions thinly.', step1.nextState, true);
  assert.equal(step2.toTranslate, null);
  assert.deepEqual(step2.nextState, INITIAL_TURN_STATE);
});

test('extractStreamingSegment handles multi-sentence continuous monologue without duplication', () => {
  const step1 = extractStreamingSegment(
    'Wait for me outside the cafe after the rain stops.',
    INITIAL_TURN_STATE,
    false
  );
  assert.equal(step1.toTranslate, 'Wait for me outside the cafe after the rain stops.');

  const step2 = extractStreamingSegment(
    'Wait for me outside the cafe after the rain stops. We will',
    step1.nextState,
    false
  );
  assert.equal(step2.toTranslate, null);
  assert.equal(step2.interimPreview, 'We will');

  const step3 = extractStreamingSegment(
    'Wait for me outside the cafe after the rain stops. We will grab two coffees and walk home.',
    step2.nextState,
    true
  );
  assert.equal(step3.toTranslate, 'We will grab two coffees and walk home.');
  assert.deepEqual(step3.nextState, INITIAL_TURN_STATE);
});

test('extractStreamingSegment chunks long unpunctuated speech at 14+ words', () => {
  const longText =
    'one two three four five six seven eight nine ten eleven twelve thirteen fourteen';
  const res = extractStreamingSegment(longText, INITIAL_TURN_STATE, false);
  assert.equal(res.toTranslate, longText);
});

test('normalizeLanguageLabel maps ISO codes and English names to Persian', () => {
  assert.equal(normalizeLanguageLabel('en'), 'انگلیسی');
  assert.equal(normalizeLanguageLabel('ja'), 'ژاپنی');
  assert.equal(normalizeLanguageLabel('فرانسوی'), 'فرانسوی');
});
