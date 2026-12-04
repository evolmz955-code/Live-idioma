export interface TurnSegmentState {
  committedPrefix: string;
  committedSentenceCount: number;
}

export interface StreamingExtractionResult {
  toTranslate: string | null;
  interimPreview: string;
  nextState: TurnSegmentState;
}

export const INITIAL_TURN_STATE: TurnSegmentState = {
  committedPrefix: '',
  committedSentenceCount: 0,
};

const SENTENCE_TERMINATOR_RE = /[.!?؟。]\s*$/;
const SENTENCE_BOUNDARY_RE = /[^.!?؟。]+[.!?؟。]?/g;
const NOISE_ONLY_RE = /^[\s.,!?؟۔…\-–—\[\]()<>*"']+$/;

function stripAlreadyCommitted(fullText: string, state: TurnSegmentState): string {
  const trimmed = fullText.trim();
  if (!trimmed) return '';

  if (state.committedPrefix) {
    if (trimmed.startsWith(state.committedPrefix)) {
      return trimmed.slice(state.committedPrefix.length).trim();
    }
    const normTrimmed = trimmed.toLowerCase();
    const normPrefix = state.committedPrefix.toLowerCase();
    if (normTrimmed.startsWith(normPrefix)) {
      return trimmed.slice(state.committedPrefix.length).trim();
    }
  }

  if (state.committedSentenceCount > 0) {
    const parts = trimmed.match(SENTENCE_BOUNDARY_RE) ?? [];
    if (parts.length > state.committedSentenceCount) {
      return parts.slice(state.committedSentenceCount).join('').trim();
    }
    if (parts.length === state.committedSentenceCount && SENTENCE_TERMINATOR_RE.test(parts[parts.length - 1] ?? '')) {
      return '';
    }
  }

  return trimmed;
}

export function extractStreamingSegment(
  rawText: string,
  state: TurnSegmentState,
  isFinal: boolean
): StreamingExtractionResult {
  const cleaned = rawText.replace(/\s+/g, ' ').trim();
  if (!cleaned || NOISE_ONLY_RE.test(cleaned)) {
    return {
      toTranslate: null,
      interimPreview: '',
      nextState: isFinal ? INITIAL_TURN_STATE : state,
    };
  }

  const remaining = stripAlreadyCommitted(cleaned, state);
  if (!remaining || NOISE_ONLY_RE.test(remaining)) {
    return {
      toTranslate: null,
      interimPreview: '',
      nextState: isFinal ? INITIAL_TURN_STATE : state,
    };
  }

  const words = remaining.split(/\s+/).filter(Boolean);

  if (isFinal) {
    return {
      toTranslate: remaining,
      interimPreview: '',
      nextState: INITIAL_TURN_STATE,
    };
  }

  const hasSentenceEnd = SENTENCE_TERMINATOR_RE.test(remaining);
  const lastTerminatorMatch = remaining.match(/^(.*[.!?؟。])(?:\s+(.+))?$/);

  if (lastTerminatorMatch && lastTerminatorMatch[1]) {
    const completedPart = lastTerminatorMatch[1].trim();
    const trailingPart = (lastTerminatorMatch[2] || '').trim();
    const completedWords = completedPart.split(/\s+/).filter(Boolean);

    if (completedWords.length >= 3) {
      const consumedCount = (cleaned.match(SENTENCE_BOUNDARY_RE) ?? []).filter((p) =>
        SENTENCE_TERMINATOR_RE.test(p.trim())
      ).length;
      const newPrefix = trailingPart
        ? cleaned.slice(0, cleaned.length - trailingPart.length).trim()
        : cleaned;
      return {
        toTranslate: completedPart,
        interimPreview: trailingPart,
        nextState: {
          committedPrefix: newPrefix,
          committedSentenceCount: Math.max(state.committedSentenceCount + 1, consumedCount),
        },
      };
    }
  }

  if (!hasSentenceEnd && words.length >= 14) {
    return {
      toTranslate: remaining,
      interimPreview: '',
      nextState: {
        committedPrefix: cleaned,
        committedSentenceCount: state.committedSentenceCount + 1,
      },
    };
  }

  return {
    toTranslate: null,
    interimPreview: remaining,
    nextState: state,
  };
}

const LANG_CODE_TO_PERSIAN: Record<string, string> = {
  en: 'انگلیسی',
  english: 'انگلیسی',
  fa: 'فارسی',
  persian: 'فارسی',
  es: 'اسپانیایی',
  spanish: 'اسپانیایی',
  fr: 'فرانسوی',
  french: 'فرانسوی',
  ar: 'عربی',
  arabic: 'عربی',
  de: 'آلمانی',
  german: 'آلمانی',
  ja: 'ژاپنی',
  japanese: 'ژاپنی',
  ko: 'کره‌ای',
  korean: 'کره‌ای',
  tr: 'ترکی',
  turkish: 'ترکی',
  it: 'ایتالیایی',
  italian: 'ایتالیایی',
  pt: 'پرتغالی',
  portuguese: 'پرتغالی',
  ru: 'روسی',
  russian: 'روسی',
  zh: 'چینی',
  chinese: 'چینی',
};

export function normalizeLanguageLabel(rawLang?: string): string {
  const clean = (rawLang || '').trim();
  if (!clean) return 'خودکار';
  return LANG_CODE_TO_PERSIAN[clean.toLowerCase()] ?? clean;
}
