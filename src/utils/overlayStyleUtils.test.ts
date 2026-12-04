import assert from 'node:assert/strict';
import test from 'node:test';
import {
  clampOverlayDimensions,
  clampSpeechRate,
  hexToRgba,
  isLightColor,
} from './overlayStyleUtils';

test('hexToRgba converts hex colors and clamps opacity bounds cleanly', () => {
  assert.equal(hexToRgba('#090B10', 80), 'rgba(9, 11, 16, 0.8)');
  assert.equal(hexToRgba('#0F172A', 10), 'rgba(15, 23, 42, 0.2)');
  assert.equal(hexToRgba('#FFFFFF', 120), 'rgba(255, 255, 255, 0.98)');
});

test('isLightColor detects light vs dark window backgrounds for contrast', () => {
  assert.equal(isLightColor('#090B10'), false);
  assert.equal(isLightColor('#062019'), false);
  assert.equal(isLightColor('#4C1D95'), false);
  assert.equal(isLightColor('#F1F5F9'), true);
  assert.equal(isLightColor('#FEF3C7'), true);
});

test('clampOverlayDimensions restricts width and height within floating container limits', () => {
  assert.deepEqual(clampOverlayDimensions(120, 90), { width: 220, height: 185 });
  assert.deepEqual(clampOverlayDimensions(500, 700), { width: 348, height: 440 });
  assert.deepEqual(clampOverlayDimensions(300, 280), { width: 300, height: 280 });
});

test('clampSpeechRate keeps speed between 0.5x and 1.5x', () => {
  assert.equal(clampSpeechRate(0.2), 0.5);
  assert.equal(clampSpeechRate(2.0), 1.5);
  assert.equal(clampSpeechRate(0.85), 0.85);
});
