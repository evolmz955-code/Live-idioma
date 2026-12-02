import type {
  ClipboardMode,
  SavedTranscript,
  SourcePlatform,
  TranscriptSegment,
} from '../types/translator';

export interface ParsedBilingualResult {
  detectedLanguage: string;
  segments: TranscriptSegment[];
}

export function parseBilingualTranscriptResponse(rawText: string): ParsedBilingualResult {
  const trimmed = rawText.trim();
  if (!trimmed) {
    return { detectedLanguage: 'نامشخص', segments: [] };
  }

  const jsonMatch = trimmed.match(/\{[\s\S]*\}/);
  if (jsonMatch) {
    try {
      const parsed = JSON.parse(jsonMatch[0]) as {
        detectedLanguage?: string;
        segments?: Array<{
          id?: string;
          timestamp?: string;
          spanish?: string;
          persian?: string;
        }>;
      };
      const segments: TranscriptSegment[] = (parsed.segments ?? [])
        .map((item, idx) => ({
          id: item.id || `seg-${idx + 1}`,
          timestamp: (item.timestamp || `00:${String(idx * 4).padStart(2, '0')}`).trim(),
          spanish: (item.spanish || '').trim(),
          persian: (item.persian || '').trim(),
        }))
        .filter((item) => item.spanish.length > 0 || item.persian.length > 0);

      return {
        detectedLanguage: (parsed.detectedLanguage || 'نامشخص').trim(),
        segments,
      };
    } catch {
      // Fall through to line parser
    }
  }

  const lines = trimmed
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);

  const segments: TranscriptSegment[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const parts = line.split('|').map((p) => p.trim());
    if (parts.length >= 2) {
      segments.push({
        id: `seg-${i + 1}`,
        timestamp: `00:${String(i * 4).padStart(2, '0')}`,
        spanish: parts[0],
        persian: parts[1],
      });
    }
  }

  return {
    detectedLanguage: 'نامشخص',
    segments,
  };
}

export function formatSegmentsForClipboard(
  segments: TranscriptSegment[],
  mode: ClipboardMode = 'bilingual'
): string {
  if (segments.length === 0) return '';

  return segments
    .map((seg) => {
      if (mode === 'spanish') {
        return seg.spanish;
      }
      if (mode === 'persian') {
        return seg.persian;
      }
      return `[${seg.timestamp}]\nES: ${seg.spanish}\nFA: ${seg.persian}`;
    })
    .filter(Boolean)
    .join('\n\n');
}

export function filterSavedTranscripts(
  items: SavedTranscript[],
  query: string,
  sourceFilter: SourcePlatform | 'All'
): SavedTranscript[] {
  const normalizedQuery = query.trim().toLowerCase();

  return items.filter((item) => {
    if (sourceFilter !== 'All' && item.sourceApp !== sourceFilter) {
      return false;
    }

    if (!normalizedQuery) {
      return true;
    }

    const inHeader =
      item.title.toLowerCase().includes(normalizedQuery) ||
      item.detectedLanguage.toLowerCase().includes(normalizedQuery) ||
      item.sourceApp.toLowerCase().includes(normalizedQuery);

    if (inHeader) return true;

    return item.segments.some(
      (seg) =>
        seg.spanish.toLowerCase().includes(normalizedQuery) ||
        seg.persian.toLowerCase().includes(normalizedQuery)
    );
  });
}

export function createSavedEntry(params: {
  title: string;
  sourceApp: SourcePlatform;
  detectedLanguage: string;
  segments: TranscriptSegment[];
  id?: string;
  createdAt?: string;
}): SavedTranscript {
  return {
    id: params.id ?? `saved-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    title: params.title.trim() || 'ویدیوی بدون عنوان',
    sourceApp: params.sourceApp,
    detectedLanguage: params.detectedLanguage || 'نامشخص',
    createdAt: params.createdAt ?? new Date().toISOString(),
    segments: params.segments.map((s, idx) => ({
      ...s,
      id: s.id || `seg-${idx + 1}`,
    })),
  };
}

export function buildArchiveExportText(items: SavedTranscript[]): string {
  if (items.length === 0) {
    return 'آرشیو live idioma خالی است.';
  }

  return items
    .map((item, index) => {
      const header = `${index + 1}. ${item.title} (${item.sourceApp} - ${item.detectedLanguage})`;
      const body = formatSegmentsForClipboard(item.segments, 'bilingual');
      return `${header}\n${'─'.repeat(32)}\n${body}`;
    })
    .join('\n\n');
}
