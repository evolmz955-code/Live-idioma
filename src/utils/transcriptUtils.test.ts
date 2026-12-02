import assert from 'node:assert/strict';
import test from 'node:test';
import type { SavedTranscript, TranscriptSegment } from '../types/translator';
import {
  buildArchiveExportText,
  createSavedEntry,
  filterSavedTranscripts,
  formatSegmentsForClipboard,
  parseBilingualTranscriptResponse,
} from './transcriptUtils';

test('parseBilingualTranscriptResponse parses valid JSON response cleanly', () => {
  const raw = JSON.stringify({
    detectedLanguage: 'انگلیسی',
    segments: [
      {
        timestamp: '00:00',
        spanish: 'Hola amigos, hoy probamos comida callejera.',
        persian: 'سلام دوستان، امروز غذای خیابانی امتحان می‌کنیم.',
      },
      {
        timestamp: '00:05',
        spanish: 'El aroma es increíble.',
        persian: 'عطرش فوق‌العاده است.',
      },
    ],
  });

  const result = parseBilingualTranscriptResponse(raw);
  assert.equal(result.detectedLanguage, 'انگلیسی');
  assert.equal(result.segments.length, 2);
  assert.equal(result.segments[0].spanish, 'Hola amigos, hoy probamos comida callejera.');
  assert.equal(result.segments[1].timestamp, '00:05');
});

test('parseBilingualTranscriptResponse falls back cleanly on pipe-separated lines', () => {
  const raw = 'Buenos días a todos | صبح بخیر به همه\nVamos a empezar | بیایید شروع کنیم';
  const result = parseBilingualTranscriptResponse(raw);
  assert.equal(result.segments.length, 2);
  assert.equal(result.segments[0].spanish, 'Buenos días a todos');
  assert.equal(result.segments[0].persian, 'صبح بخیر به همه');
});

test('formatSegmentsForClipboard supports bilingual, spanish, and persian modes', () => {
  const segments: TranscriptSegment[] = [
    {
      id: '1',
      timestamp: '00:02',
      spanish: 'Esto cambia todo.',
      persian: 'این همه‌چیز را تغییر می‌دهد.',
    },
  ];

  assert.equal(formatSegmentsForClipboard(segments, 'spanish'), 'Esto cambia todo.');
  assert.equal(formatSegmentsForClipboard(segments, 'persian'), 'این همه‌چیز را تغییر می‌دهد.');
  const bilingual = formatSegmentsForClipboard(segments, 'bilingual');
  assert.match(bilingual, /\[00:02\]/);
  assert.match(bilingual, /ES: Esto cambia todo\./);
  assert.match(bilingual, /FA: این همه‌چیز را تغییر می‌دهد\./);
});

test('filterSavedTranscripts filters by query across Spanish, Persian, and source platform', () => {
  const items: SavedTranscript[] = [
    createSavedEntry({
      id: 'a',
      title: 'مصاحبه پادکست تکنولوژی',
      sourceApp: 'YouTube',
      detectedLanguage: 'انگلیسی',
      createdAt: '2026-12-01T10:00:00Z',
      segments: [
        {
          id: 's1',
          timestamp: '00:00',
          spanish: 'La inteligencia artificial avanza rápido.',
          persian: 'هوش مصنوعی به سرعت پیشرفت می‌کند.',
        },
      ],
    }),
    createSavedEntry({
      id: 'b',
      title: 'ریلز کافه پاریس',
      sourceApp: 'Instagram',
      detectedLanguage: 'فرانسوی',
      createdAt: '2026-12-01T11:00:00Z',
      segments: [
        {
          id: 's2',
          timestamp: '00:00',
          spanish: 'Un café con leche por favor.',
          persian: 'لطفاً یک قهوه با شیر بدهید.',
        },
      ],
    }),
  ];

  assert.equal(filterSavedTranscripts(items, '', 'All').length, 2);
  assert.equal(filterSavedTranscripts(items, '', 'Instagram').length, 1);
  assert.equal(filterSavedTranscripts(items, 'inteligencia', 'All')[0].id, 'a');
  assert.equal(filterSavedTranscripts(items, 'قهوه', 'All')[0].id, 'b');
  assert.equal(filterSavedTranscripts(items, 'قهوه', 'YouTube').length, 0);
});

test('buildArchiveExportText formats archive items cleanly', () => {
  const items: SavedTranscript[] = [
    createSavedEntry({
      id: 'x',
      title: 'کلیپ نمونه',
      sourceApp: 'Instagram',
      detectedLanguage: 'ژاپنی',
      createdAt: '2026-12-01T12:00:00Z',
      segments: [
        {
          id: '1',
          timestamp: '00:00',
          spanish: 'Bienvenidos al mercado.',
          persian: 'به بازار خوش آمدید.',
        },
      ],
    }),
  ];

  const text = buildArchiveExportText(items);
  assert.match(text, /کلیپ نمونه/);
  assert.match(text, /Bienvenidos al mercado\./);
  assert.match(text, /به بازار خوش آمدید\./);
});
