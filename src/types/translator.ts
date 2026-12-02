export type AppTab = 'overlay' | 'capture' | 'archive' | 'android';

export type SourcePlatform = 'Instagram' | 'YouTube' | 'Mic' | 'Upload' | 'Other';

export type ClipboardMode = 'bilingual' | 'spanish' | 'persian';

export interface TranscriptSegment {
  id: string;
  timestamp: string;
  spanish: string;
  persian: string;
}

export interface SavedTranscript {
  id: string;
  title: string;
  sourceApp: SourcePlatform;
  detectedLanguage: string;
  createdAt: string;
  segments: TranscriptSegment[];
}

export interface ReelSample {
  id: string;
  platform: 'Instagram' | 'YouTube';
  creatorHandle: string;
  title: string;
  spokenLanguage: string;
  imageUrl: string;
  accentLabel: string;
  segments: TranscriptSegment[];
}
