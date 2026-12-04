import { GoogleGenAI, Modality, ThinkingLevel, Type } from '@google/genai';
import dotenv from 'dotenv';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer, type RawData, WebSocket } from 'ws';
import {
  extractStreamingSegment,
  INITIAL_TURN_STATE,
  normalizeLanguageLabel,
  type TurnSegmentState,
} from './src/utils/liveStreamUtils.ts';
import { concatAudioChunks, splitTtsTextChunks } from './src/utils/ttsUtils.ts';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = 3000;
const isProduction = process.env.NODE_ENV === 'production';

function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is not configured in the server environment.');
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function getLiveGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is not configured in the server environment.');
  }
  return new GoogleGenAI({
    apiKey,
    apiVersion: 'v1beta',
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

interface BilingualPair {
  detectedLanguage: string;
  spanish: string;
  persian: string;
}

const textTranslationCache = new Map<string, BilingualPair>();
let geminiTextCooldownUntil = 0;

async function translateViaGoogleWeb(text: string): Promise<BilingualPair | null> {
  try {
    const [esRes, faRes] = await Promise.all([
      fetch(
        `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=es&dt=t&q=${encodeURIComponent(text)}`,
        { signal: AbortSignal.timeout(4500) }
      ),
      fetch(
        `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=fa&dt=t&q=${encodeURIComponent(text)}`,
        { signal: AbortSignal.timeout(4500) }
      ),
    ]);
    if (!esRes.ok || !faRes.ok) return null;
    const esJson = (await esRes.json()) as [Array<[string]> | undefined, unknown, string | undefined];
    const faJson = (await faRes.json()) as [Array<[string]> | undefined, unknown, string | undefined];
    const spanish = (esJson?.[0] ?? []).map((p) => p?.[0] || '').join('').trim();
    const persian = (faJson?.[0] ?? []).map((p) => p?.[0] || '').join('').trim();
    const detectedLanguage = normalizeLanguageLabel(esJson?.[2] || faJson?.[2]);
    if (!spanish || !persian) return null;
    return { detectedLanguage, spanish, persian };
  } catch {
    return null;
  }
}

async function translateBilingualText(text: string, previousContext = ''): Promise<BilingualPair | null> {
  const cleanText = text.trim();
  if (!cleanText) return null;

  const cacheKey = cleanText.toLowerCase();
  const cached = textTranslationCache.get(cacheKey);
  if (cached) return cached;

  const now = Date.now();
  if (now >= geminiTextCooldownUntil && process.env.GEMINI_API_KEY) {
    try {
      const ai = getGeminiClient();
      const schema = {
        type: Type.OBJECT,
        properties: {
          detectedLanguage: {
            type: Type.STRING,
            description: 'Spoken language name in Persian (e.g. انگلیسی, ژاپنی, فرانسوی, عربی, اسپانیایی).',
          },
          spanish: {
            type: Type.STRING,
            description: 'Accurate, natural Spanish (es-ES) translation.',
          },
          persian: {
            type: Type.STRING,
            description: 'Accurate, fluent Persian translation.',
          },
        },
        required: ['detectedLanguage', 'spanish', 'persian'],
      };

      const prompt = [
        `Translate this exact spoken sentence accurately into natural Spanish (es-ES) and fluent Persian: "${cleanText}"`,
        previousContext ? `Previous sentence for context only (do not repeat it): "${previousContext.slice(-80)}"` : '',
      ]
        .filter(Boolean)
        .join('\n');

      const response = await ai.models.generateContent({
        model: 'gemini-3.1-flash-lite',
        contents: prompt,
        config: {
          systemInstruction:
            'You are a fast, exact translator. Return valid JSON with detectedLanguage (Persian name), spanish (es-ES), and persian.',
          responseMimeType: 'application/json',
          responseSchema: schema,
          temperature: 0,
          thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
        },
      });

      const parsed = JSON.parse((response.text ?? '{}').trim()) as Partial<BilingualPair>;
      const spanish = (parsed.spanish || '').trim();
      const persian = (parsed.persian || '').trim();
      if (spanish && persian) {
        const result: BilingualPair = {
          detectedLanguage: normalizeLanguageLabel(parsed.detectedLanguage),
          spanish,
          persian,
        };
        if (textTranslationCache.size > 300) {
          const oldest = textTranslationCache.keys().next().value;
          if (oldest) textTranslationCache.delete(oldest);
        }
        textTranslationCache.set(cacheKey, result);
        return result;
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('429') || msg.includes('RESOURCE_EXHAUSTED')) {
        geminiTextCooldownUntil = Date.now() + 20_000;
      }
      console.warn('[/ws/live-translate] Gemini text translate fallback:', msg);
    }
  }

  const webFallback = await translateViaGoogleWeb(cleanText);
  if (webFallback) {
    if (textTranslationCache.size > 300) {
      const oldest = textTranslationCache.keys().next().value;
      if (oldest) textTranslationCache.delete(oldest);
    }
    textTranslationCache.set(cacheKey, webFallback);
  }
  return webFallback;
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '30mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, hasKey: Boolean(process.env.GEMINI_API_KEY) });
  });

  app.post('/api/live-caption', async (req, res) => {
    try {
      const { audioBase64, mimeType, previousTranscript, sourceHint } = req.body as {
        audioBase64?: string;
        mimeType?: string;
        previousTranscript?: string;
        sourceHint?: string;
      };

      if (!audioBase64 || typeof audioBase64 !== 'string') {
        res.status(400).json({ error: 'فایل صوتی ارسال نشده است.' });
        return;
      }

      const cleanBase64 = (audioBase64.includes(',') ? audioBase64.split(',')[1] : audioBase64).trim();
      if (!cleanBase64 || cleanBase64.length < 16) {
        res.json({ hasSpeech: false, heardText: '', detectedLanguage: 'بدون گفتار', spanish: '', persian: '' });
        return;
      }

      const baseMime =
        mimeType && typeof mimeType === 'string'
          ? mimeType.split(';')[0].trim().toLowerCase()
          : 'audio/wav';
      const safeMime = baseMime === 'audio/mpeg' ? 'audio/mp3' : baseMime || 'audio/wav';
      const ai = getGeminiClient();

      const liveSchema = {
        type: Type.OBJECT,
        properties: {
          hasSpeech: {
            type: Type.BOOLEAN,
            description: 'True if human speech is audible.',
          },
          heardText: {
            type: Type.STRING,
            description: 'Exact short transcript of the spoken words heard in the original language. Empty only if silence/noise/music.',
          },
          detectedLanguage: {
            type: Type.STRING,
            description: 'Spoken language name in Persian (e.g. انگلیسی, ژاپنی, فرانسوی, عربی, اسپانیایی, or بدون گفتار).',
          },
          spanish: {
            type: Type.STRING,
            description: 'Natural concise Spanish (es-ES) translation of heardText.',
          },
          persian: {
            type: Type.STRING,
            description: 'Natural concise Persian translation of heardText.',
          },
        },
        required: ['hasSpeech', 'heardText', 'detectedLanguage', 'spanish', 'persian'],
      };

      const cleanPrevious =
        typeof previousTranscript === 'string' ? previousTranscript.trim().slice(-60) : '';

      const prompt = [
        'Listen to this short live video audio clip in ANY spoken language.',
        '1. Transcribe every clearly audible spoken word verbatim into heardText (original language). Do NOT invent speech during pure silence or pure music.',
        '2. If there is only silence, pure music, or noise with zero speech, set hasSpeech=false, heardText="", detectedLanguage="بدون گفتار", spanish="", persian="".',
        '3. If ANY human speech is heard (even short phrases), translate heardText completely into concise natural Spanish (es-ES) and fluent Persian.',
        cleanPrevious
          ? `Previous line shown: "${cleanPrevious}". Keep translating all new words in this clip; only omit if the entire clip is identical to that previous line.`
          : '',
        sourceHint ? `Source: ${sourceHint}` : '',
      ]
        .filter(Boolean)
        .join('\n');

      const liveModels = ['gemini-3.1-flash-lite', 'gemini-4-hydrogen'] as const;
      let rawText = '';
      let lastErr: unknown;

      for (const model of liveModels) {
        try {
          const response = await ai.models.generateContent({
            model,
            contents: {
              parts: [
                {
                  inlineData: {
                    mimeType: safeMime,
                    data: cleanBase64,
                  },
                },
                { text: prompt },
              ],
            },
            config: {
              systemInstruction:
                'You are an ultra-fast, accurate real-time speech captioner. Transcribe heardText accurately first, then translate completely to Spanish (es-ES) and Persian. Only return hasSpeech:false when there is truly no speech.',
              responseMimeType: 'application/json',
              responseSchema: liveSchema,
              ...(model === 'gemini-3.1-flash-lite'
                ? { temperature: 0, thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL } }
                : { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }),
            },
          });
          rawText = (response.text ?? '{}').trim();
          if (rawText) break;
        } catch (modelErr) {
          lastErr = modelErr;
          const msg = modelErr instanceof Error ? modelErr.message : String(modelErr);
          console.warn(`[/api/live-caption] model ${model} failed:`, msg);
          if (msg.includes('429') || msg.includes('RESOURCE_EXHAUSTED')) {
            break;
          }
        }
      }

      if (!rawText && lastErr) {
        throw lastErr;
      }

      const parsed = JSON.parse(rawText || '{}') as {
        hasSpeech?: boolean;
        heardText?: string;
        detectedLanguage?: string;
        spanish?: string;
        persian?: string;
      };

      const heard = (parsed.heardText || '').trim();
      const detectedLang = (parsed.detectedLanguage || 'خودکار').trim();
      const spanish = (parsed.spanish || '').trim();
      const persian = (parsed.persian || '').trim();
      const hasSpeech = Boolean(parsed.hasSpeech) && !detectedLang.includes('بدون گفتار') && heard.length >= 1 && spanish.length > 0 && persian.length > 0;

      if (!hasSpeech) {
        res.json({ hasSpeech: false, heardText: '', detectedLanguage: 'بدون گفتار', spanish: '', persian: '' });
        return;
      }

      res.json({
        hasSpeech: true,
        heardText: heard,
        detectedLanguage: detectedLang,
        spanish,
        persian,
      });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'خطا در ترجمه زنده';
      console.error('[/api/live-caption]', message);
      if (message.includes('429') || message.includes('RESOURCE_EXHAUSTED')) {
        res.status(429).json({ error: 'سقف درخواست موقتاً پر شد' });
        return;
      }
      if (message.includes('API_KEY_INVALID') || message.includes('API key') || message.includes('not configured')) {
        res.status(401).json({ error: 'کلید سرور معتبر نیست' });
        return;
      }
      res.status(500).json({ error: 'خطا در پردازش صوت زنده' });
    }
  });

  app.post('/api/transcribe-translate', async (req, res) => {
    try {
      const { audioBase64, mimeType, sourceHint, previousSpanish } = req.body as {
        audioBase64?: string;
        mimeType?: string;
        sourceHint?: string;
        previousSpanish?: string;
      };

      if (!audioBase64 || typeof audioBase64 !== 'string') {
        res.status(400).json({ error: 'فایل صوتی یا ویدیویی ارسال نشده است.' });
        return;
      }

      const cleanBase64 = (audioBase64.includes(',') ? audioBase64.split(',')[1] : audioBase64).trim();
      if (!cleanBase64 || cleanBase64.length < 16) {
        res.status(400).json({ error: 'محتوای صوتی یا ویدیویی معتبر نیست.' });
        return;
      }

      const baseMime =
        mimeType && typeof mimeType === 'string'
          ? mimeType.split(';')[0].trim().toLowerCase()
          : 'audio/webm';
      const safeMime = baseMime === 'audio/mpeg' ? 'audio/mp3' : baseMime || 'audio/webm';
      const ai = getGeminiClient();

      const segmentSchema = {
        type: Type.OBJECT,
        properties: {
          detectedLanguage: {
            type: Type.STRING,
            description: 'Detected spoken language name in Persian.',
          },
          segments: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                timestamp: {
                  type: Type.STRING,
                  description: 'Segment timestamp in MM:SS format.',
                },
                heardText: {
                  type: Type.STRING,
                  description: 'Exact spoken words heard in the original language.',
                },
                spanish: {
                  type: Type.STRING,
                  description: 'Natural Spanish text translating heardText.',
                },
                persian: {
                  type: Type.STRING,
                  description: 'Fluent Persian translation of heardText.',
                },
              },
              required: ['timestamp', 'heardText', 'spanish', 'persian'],
            },
          },
        },
        required: ['detectedLanguage', 'segments'],
      };

      const cleanPrevious =
        typeof previousSpanish === 'string' ? previousSpanish.trim().slice(-200) : '';

      const bilingualPrompt = [
        'Listen carefully to the spoken audio in this video/audio clip (any language: English, Persian, Arabic, French, Japanese, German, Turkish, Spanish, Korean, etc.).',
        'CRITICAL ANTI-HALLUCINATION RULE: For every segment, first transcribe the ACTUAL clearly audible words in heardText (original language). Only invent NOTHING.',
        'If the clip contains only silence, quiet static, music without lyrics, sound effects, or unintelligible noise, return detectedLanguage as "بدون گفتار" and segments as []. NEVER invent greetings or filler.',
        '1. Detect the primary spoken language in Persian (e.g. "انگلیسی", "ژاپنی", "فرانسوی", "عربی", "اسپانیایی") or "بدون گفتار".',
        '2. Split clear speech into concise subtitle segments with sequential MM:SS timestamps.',
        '3. Transcribe original speech into heardText, then translate faithfully into natural Spanish (es-ES) and fluent Persian.',
        cleanPrevious
          ? `Continuity hint (previous line already shown — skip repeated prefix and only output NEW words): "${cleanPrevious}"`
          : '',
        sourceHint ? `Context hint: ${sourceHint}` : '',
      ]
        .filter(Boolean)
        .join('\n');

      let rawText = '';
      const multimodalModels = ['gemini-3.1-flash-lite', 'gemini-4-hydrogen'] as const;
      let lastErr: unknown;

      for (const model of multimodalModels) {
        try {
          const response = await ai.models.generateContent({
            model,
            contents: {
              parts: [
                {
                  inlineData: {
                    mimeType: safeMime,
                    data: cleanBase64,
                  },
                },
                { text: bilingualPrompt },
              ],
            },
            config: {
              systemInstruction:
                'You are a strict, low-latency real-time bilingual subtitle engine. Output valid JSON matching the schema. Transcribe heardText faithfully first, then translate. Return segments: [] whenever there is no clear human speech.',
              responseMimeType: 'application/json',
              responseSchema: segmentSchema,
              ...(model === 'gemini-3.1-flash-lite'
                ? { temperature: 0, thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL } }
                : { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }),
            },
          });
          rawText = (response.text ?? '{}').trim();
          if (rawText) break;
        } catch (modelErr) {
          lastErr = modelErr;
          console.warn(
            `[/api/transcribe-translate] model ${model} failed:`,
            modelErr instanceof Error ? modelErr.message : modelErr
          );
        }
      }

      if (!rawText && lastErr) {
        throw lastErr;
      }

      const parsed = JSON.parse(rawText || '{}') as {
        detectedLanguage?: string;
        segments?: Array<{ timestamp?: string; heardText?: string; spanish?: string; persian?: string }>;
      };

      const detectedLang = (parsed.detectedLanguage || 'نامشخص').trim();
      const isNoSpeech = detectedLang.includes('بدون گفتار');

      const segments = isNoSpeech
        ? []
        : (parsed.segments ?? [])
            .map((seg, index) => ({
              id: `seg-${Date.now()}-${index}`,
              timestamp: seg.timestamp || `00:${String(index * 4).padStart(2, '0')}`,
              heardText: (seg.heardText || '').trim(),
              spanish: (seg.spanish || '').trim(),
              persian: (seg.persian || '').trim(),
            }))
            .filter((seg) => seg.spanish && seg.persian && seg.heardText.length >= 1)
            .map(({ id, timestamp, spanish, persian }) => ({ id, timestamp, spanish, persian }));

      res.json({
        detectedLanguage: segments.length === 0 ? 'بدون گفتار' : detectedLang,
        segments,
      });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'خطا در پردازش صوت با هوش مصنوعی';
      console.error('[/api/transcribe-translate]', message);
      if (message.includes('503') || message.includes('UNAVAILABLE')) {
        res.status(503).json({
          error: 'سرور هوش مصنوعی موقتاً شلوغ است. لطفاً چند ثانیه دیگر دوباره امتحان کنید.',
        });
        return;
      }
      if (message.includes('429') || message.includes('RESOURCE_EXHAUSTED')) {
        res.status(429).json({
          error: 'سقف درخواست‌های هوش مصنوعی موقتاً پر شده است. لطفاً کمی بعد دوباره امتحان کنید.',
        });
        return;
      }
      if (message.includes('API_KEY_INVALID') || message.includes('API key') || message.includes('not configured')) {
        res.status(401).json({
          error: 'کلید GEMINI_API_KEY در تنظیمات سرور (Settings > Secrets) معتبر نیست یا تنظیم نشده است.',
        });
        return;
      }
      if (message.includes('403') || message.includes('PERMISSION_DENIED') || message.includes('ACCESS_TOKEN_SCOPE_INSUFFICIENT')) {
        res.status(403).json({
          error: 'دسترسی کلید سرور به سرویس Gemini مجاز نیست. لطفاً کلید را در Settings > Secrets بررسی کنید.',
        });
        return;
      }
      res.status(500).json({
        error: 'خطا در ترجمه صوتی. لطفاً کیفیت صدا را بررسی کرده و دوباره امتحان کنید.',
      });
    }
  });

  const ttsCache = new Map<string, { audioBase64: string; mimeType: string }>();

  app.post('/api/tts', async (req, res) => {
    try {
      const { text } = req.body as {
        text?: string;
      };

      const normalized = typeof text === 'string' ? text.trim() : '';
      if (!normalized) {
        res.status(400).json({ error: 'متنی برای روخوانی ارسال نشده است.' });
        return;
      }

      const cached = ttsCache.get(normalized);
      if (cached) {
        res.json(cached);
        return;
      }

      const chunks = splitTtsTextChunks(normalized, 180);
      if (chunks.length === 0) {
        res.status(400).json({ error: 'متن معتبر برای روخوانی وجود ندارد.' });
        return;
      }

      const chunkBuffers = await Promise.all(
        chunks.map(async (chunk) => {
          const url = `https://translate.google.com/translate_tts?ie=UTF-8&q=${encodeURIComponent(
            chunk
          )}&tl=es-ES&client=tw-ob`;
          const upstream = await fetch(url, {
            headers: {
              'User-Agent':
                'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
              Referer: 'https://translate.google.com/',
            },
            signal: AbortSignal.timeout(6000),
          });
          if (!upstream.ok) {
            throw new Error(`سرویس صوتی با کد ${upstream.status} پاسخ داد.`);
          }
          const arrayBuf = await upstream.arrayBuffer();
          return new Uint8Array(arrayBuf);
        })
      );

      const mergedBytes = chunkBuffers.length === 1 ? chunkBuffers[0] : concatAudioChunks(chunkBuffers);
      if (mergedBytes.byteLength === 0) {
        res.status(502).json({ error: 'خروجی صوتی از سرویس روخوانی دریافت نشد.' });
        return;
      }

      const payload = {
        audioBase64: Buffer.from(mergedBytes).toString('base64'),
        mimeType: 'audio/mpeg',
      };

      if (ttsCache.size > 150) {
        const oldestKey = ttsCache.keys().next().value;
        if (oldestKey) ttsCache.delete(oldestKey);
      }
      ttsCache.set(normalized, payload);

      res.json(payload);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'خطا در تبدیل متن به گفتار';
      console.error('[/api/tts]', message);
      res.status(502).json({ error: 'دریافت صدای اسپانیایی انجام نشد. لطفاً دوباره امتحان کنید.' });
    }
  });

  app.post('/api/word-meaning', async (req, res) => {
    try {
      const { word, sentence, isSpanish } = req.body as {
        word?: string;
        sentence?: string;
        isSpanish?: boolean;
      };

      const cleanWord = typeof word === 'string' ? word.trim().slice(0, 80) : '';
      if (!cleanWord) {
        res.status(400).json({ error: 'کلمه‌ای برای ترجمه انتخاب نشده است.' });
        return;
      }

      const cleanSentence = typeof sentence === 'string' ? sentence.trim().slice(0, 400) : '';
      const ai = getGeminiClient();

      const wordSchema = {
        type: Type.OBJECT,
        properties: {
          word: { type: Type.STRING, description: 'The target word.' },
          partOfSpeech: { type: Type.STRING, description: 'Part of speech in Persian.' },
          meaningPersian: { type: Type.STRING, description: 'Clear Persian meaning(s) of the word.' },
          spanishEquivalent: { type: Type.STRING, description: 'Spanish base form or equivalent word.' },
          contextNote: { type: Type.STRING, description: 'Brief 1-sentence explanation in Persian within the given context.' },
        },
        required: ['word', 'partOfSpeech', 'meaningPersian', 'spanishEquivalent', 'contextNote'],
      };

      const prompt = [
        `Explain the word "${cleanWord}" (${isSpanish === false ? 'Persian word in a bilingual Spanish-Persian transcript' : 'Spanish word'}) for a Persian-speaking learner.`,
        cleanSentence ? `Context sentence: "${cleanSentence}"` : '',
        'Return concise, accurate Persian explanations:',
        '- partOfSpeech: grammatical role in Persian (e.g., اسم مذکر، فعل، صفت).',
        '- meaningPersian: direct Persian translation and primary meaning(s).',
        '- spanishEquivalent: the Spanish lemma/word itself (for pronunciation).',
        '- contextNote: one short, helpful Persian note explaining how it is used in this sentence.',
      ]
        .filter(Boolean)
        .join('\n');

      let rawText = '';
      const fastModels = ['gemini-3.1-flash-lite', 'gemini-4-hydrogen'] as const;
      let lastErr: unknown;

      for (const model of fastModels) {
        try {
          const response = await ai.models.generateContent({
            model,
            contents: prompt,
            config: {
              systemInstruction: 'You are a concise, accurate bilingual Spanish-Persian dictionary assistant. Always output valid JSON.',
              responseMimeType: 'application/json',
              responseSchema: wordSchema,
              ...(model === 'gemini-3.1-flash-lite'
                ? { temperature: 0, thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL } }
                : { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }),
            },
          });
          rawText = (response.text ?? '{}').trim();
          if (rawText) break;
        } catch (modelErr) {
          lastErr = modelErr;
        }
      }

      if (!rawText && lastErr) {
        throw lastErr;
      }

      const parsed = JSON.parse(rawText || '{}') as {
        word?: string;
        partOfSpeech?: string;
        meaningPersian?: string;
        spanishEquivalent?: string;
        contextNote?: string;
      };

      res.json({
        word: (parsed.word || cleanWord).trim(),
        partOfSpeech: (parsed.partOfSpeech || 'واژه').trim(),
        meaningPersian: (parsed.meaningPersian || 'معنی یافت نشد').trim(),
        spanishEquivalent: (parsed.spanishEquivalent || (isSpanish !== false ? cleanWord : '')).trim(),
        contextNote: (parsed.contextNote || '').trim(),
      });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'خطا در دریافت معنی کلمه';
      console.error('[/api/word-meaning]', message);
      if (message.includes('API_KEY_INVALID') || message.includes('API key') || message.includes('not configured')) {
        res.status(401).json({
          error: 'کلید GEMINI_API_KEY در تنظیمات سرور معتبر نیست یا تنظیم نشده است.',
        });
        return;
      }
      res.status(500).json({ error: 'دریافت معنی کلمه با خطا مواجه شد.' });
    }
  });

  if (!isProduction) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
        ws: false,
      },
      appType: 'spa',
    });
    app.get('/@vite/client', async (_req, res, next) => {
      try {
        const result = await vite.transformRequest('/@vite/client');
        if (!result) {
          next();
          return;
        }
        const safeClientCode = result.code.replace(
          /const transport = normalizeModuleRunnerTransport\(\(\(\) => \{[\s\S]*?\}\)\(\)\);/,
          'const transport = normalizeModuleRunnerTransport({ async connect() {}, async disconnect() {}, send() {} });'
        );
        res.setHeader('Cache-Control', 'no-cache');
        res.setHeader('Vary', 'Origin');
        res.type('text/javascript').send(safeClientCode);
      } catch (err) {
        next(err);
      }
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('/{*splat}', (_req, res) => {
      const indexFile = path.join(distPath, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send('Build output not found. Run npm run build first.');
      }
    });
  }

  const server = app.listen(PORT, '0.0.0.0', () => {
    console.log(`live idioma server listening on http://0.0.0.0:${PORT}`);
  });

  const wss = new WebSocketServer({ server, path: '/ws/live-translate' });

  wss.on('connection', async (clientWs: WebSocket) => {
    let clientClosed = false;
    let isPaused = false;
    let turnState: TurnSegmentState = INITIAL_TURN_STATE;
    let lastTranslatedText = '';
    let clearEpoch = 0;
    let seqOut = 0;
    let translationQueue = Promise.resolve();
    let liveSession: Awaited<ReturnType<GoogleGenAI['live']['connect']>> | null = null;
    let reconnecting = false;

    const sendClient = (payload: Record<string, unknown>) => {
      if (!clientClosed && clientWs.readyState === WebSocket.OPEN) {
        clientWs.send(JSON.stringify(payload));
      }
    };

    const handleTranscriptChunk = (rawText: string, isFinal: boolean) => {
      if (isPaused || clientClosed) return;
      const extracted = extractStreamingSegment(rawText, turnState, isFinal);
      turnState = extracted.nextState;

      if (extracted.interimPreview) {
        sendClient({ type: 'interim', text: extracted.interimPreview });
      }

      const targetText = extracted.toTranslate;
      if (targetText && targetText.toLowerCase() !== lastTranslatedText.toLowerCase()) {
        const prevCtx = lastTranslatedText;
        const queuedEpoch = clearEpoch;
        lastTranslatedText = targetText;
        translationQueue = translationQueue.then(async () => {
          if (clientClosed || isPaused || queuedEpoch !== clearEpoch) return;
          const translated = await translateBilingualText(targetText, prevCtx);
          if (translated && !clientClosed && !isPaused && queuedEpoch === clearEpoch) {
            sendClient({
              type: 'caption',
              seq: ++seqOut,
              detectedLanguage: translated.detectedLanguage,
              spanish: translated.spanish,
              persian: translated.persian,
              heardText: targetText,
            });
          }
        });
      }
    };

    const connectUpstream = async () => {
      if (clientClosed || reconnecting) return;
      reconnecting = true;
      try {
        const aiLive = getLiveGeminiClient();
        const session = await aiLive.live.connect({
          model: 'gemini-3.5-transcribe-live',
          config: {
            responseModalities: [Modality.TEXT],
            inputAudioTranscription: {
              languageCodes: [],
            },
          },
          callbacks: {
            onmessage: (message) => {
              const content = message.serverContent;
              if (content?.interimInputTranscription?.text) {
                handleTranscriptChunk(content.interimInputTranscription.text, false);
              }
              if (content?.inputTranscription?.text) {
                handleTranscriptChunk(content.inputTranscription.text, true);
              }
            },
            onerror: (err) => {
              console.warn('[/ws/live-translate] upstream error:', err?.message || err);
            },
            onclose: () => {
              liveSession = null;
              if (!clientClosed) {
                setTimeout(() => {
                  void connectUpstream();
                }, 450);
              }
            },
          },
        });
        if (clientClosed) {
          session.close();
          return;
        }
        liveSession = session;
        sendClient({ type: 'ready' });
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'اتصال به موتور گفتار زنده برقرار نشد';
        console.error('[/ws/live-translate] connectUpstream failed:', msg);
        sendClient({ type: 'error', message: msg });
      } finally {
        reconnecting = false;
      }
    };

    void connectUpstream();

    clientWs.on('message', (raw: RawData, isBinary: boolean) => {
      if (clientClosed) return;
      if (isBinary) {
        if (isPaused || !liveSession) return;
        const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw as ArrayBuffer);
        if (buf.byteLength === 0) return;
        try {
          liveSession.sendRealtimeInput({
            audio: {
              data: buf.toString('base64'),
              mimeType: 'audio/pcm;rate=16000',
            },
          });
        } catch {
          // Session may be reconnecting
        }
        return;
      }

      try {
        const msg = JSON.parse(raw.toString()) as {
          type?: string;
          data?: string;
          paused?: boolean;
        };
        if (msg.type === 'ping') {
          sendClient({ type: 'pong' });
        } else if (msg.type === 'pause') {
          isPaused = Boolean(msg.paused);
          if (isPaused) {
            turnState = INITIAL_TURN_STATE;
          }
        } else if (msg.type === 'clear') {
          clearEpoch++;
          turnState = INITIAL_TURN_STATE;
          lastTranslatedText = '';
        } else if (msg.type === 'audio' && msg.data && !isPaused && liveSession) {
          liveSession.sendRealtimeInput({
            audio: {
              data: msg.data,
              mimeType: 'audio/pcm;rate=16000',
            },
          });
        }
      } catch {
        // Ignore malformed control frames
      }
    });

    clientWs.on('close', () => {
      clientClosed = true;
      try {
        liveSession?.close();
      } catch {
        // Ignore close error
      }
      liveSession = null;
    });
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
