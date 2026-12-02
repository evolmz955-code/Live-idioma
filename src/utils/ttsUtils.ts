/**
 * Pure utilities for fast chunked Spanish TTS synthesis.
 */

export function splitTtsTextChunks(text: string, maxLength = 180): string[] {
  const normalized = text.replace(/\s+/g, ' ').trim();
  if (!normalized) return [];

  const limit = Math.max(20, Math.floor(maxLength));
  if (normalized.length <= limit) {
    return [normalized];
  }

  const sentences = normalized.split(/(?<=[.!?;:…])\s+/);
  const chunks: string[] = [];
  let current = '';

  const pushCurrent = () => {
    const trimmed = current.trim();
    if (trimmed) {
      chunks.push(trimmed);
    }
    current = '';
  };

  for (const sentence of sentences) {
    const part = sentence.trim();
    if (!part) continue;

    if (part.length <= limit) {
      if (!current) {
        current = part;
      } else if (current.length + 1 + part.length <= limit) {
        current = `${current} ${part}`;
      } else {
        pushCurrent();
        current = part;
      }
      continue;
    }

    // Sentence itself exceeds limit: split on word boundaries
    pushCurrent();
    const words = part.split(/\s+/);
    for (const word of words) {
      if (word.length > limit) {
        pushCurrent();
        for (let i = 0; i < word.length; i += limit) {
          chunks.push(word.slice(i, i + limit));
        }
        continue;
      }
      if (!current) {
        current = word;
      } else if (current.length + 1 + word.length <= limit) {
        current = `${current} ${word}`;
      } else {
        pushCurrent();
        current = word;
      }
    }
    pushCurrent();
  }

  pushCurrent();
  return chunks;
}

/**
 * Strips an optional ID3v2 header at the start of an MP3 chunk so concatenated
 * chunks form a clean continuous MPEG audio stream.
 */
export function stripId3v2Header(bytes: Uint8Array): Uint8Array {
  if (bytes.length < 10) return bytes;
  // "ID3" magic bytes
  if (bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) {
    const size =
      ((bytes[6] & 0x7f) << 21) |
      ((bytes[7] & 0x7f) << 14) |
      ((bytes[8] & 0x7f) << 7) |
      (bytes[9] & 0x7f);
    const offset = 10 + size;
    if (offset < bytes.length) {
      return bytes.subarray(offset);
    }
  }
  return bytes;
}

export function concatAudioChunks(chunks: Uint8Array[]): Uint8Array {
  const cleaned = chunks.map((chunk, index) => (index === 0 ? chunk : stripId3v2Header(chunk)));
  const totalLength = cleaned.reduce((sum, arr) => sum + arr.length, 0);
  const out = new Uint8Array(totalLength);
  let offset = 0;
  for (const arr of cleaned) {
    out.set(arr, offset);
    offset += arr.length;
  }
  return out;
}
