import { GoogleGenAI, Type } from '@google/genai';
import dotenv from 'dotenv';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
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

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '25mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, hasKey: Boolean(process.env.GEMINI_API_KEY) });
  });

  app.post('/api/transcribe-translate', async (req, res) => {
    try {
      const { audioBase64, mimeType, sourceHint } = req.body as {
        audioBase64?: string;
        mimeType?: string;
        sourceHint?: string;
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
                spanish: {
                  type: Type.STRING,
                  description: 'Natural Spanish text for this segment.',
                },
                persian: {
                  type: Type.STRING,
                  description: 'Fluent Persian translation for this segment.',
                },
              },
              required: ['timestamp', 'spanish', 'persian'],
            },
          },
        },
        required: ['detectedLanguage', 'segments'],
      };

      const bilingualPrompt = [
        'Listen carefully to the spoken audio in this video/audio clip (it may be in any language: English, Persian, Arabic, French, Japanese, German, Turkish, Spanish, Korean, etc.).',
        '1. Detect the primary spoken language and write its name in Persian (for example: "انگلیسی", "ژاپنی", "فرانسوی", "عربی", "اسپانیایی").',
        '2. Split the speech into natural, concise subtitle segments with sequential timestamps (MM:SS).',
        '3. For EVERY segment, transcribe/translate the spoken meaning into natural, accurate Spanish ("spanish") AND translate it accurately into fluent Persian ("persian").',
        sourceHint ? `Context hint: ${sourceHint}` : '',
      ]
        .filter(Boolean)
        .join('\n');

      let rawText = '';
      const multimodalModels = ['gemini-3.1-flash-lite', 'gemini-4-hydrogen', 'gemini-2.5-flash'] as const;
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
                'You are a real-time bilingual subtitle engine for an Android floating translator overlay. Always output valid JSON matching the schema. Every spoken phrase must be rendered in both natural Spanish and fluent Persian.',
              responseMimeType: 'application/json',
              responseSchema: segmentSchema,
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
        segments?: Array<{ timestamp?: string; spanish?: string; persian?: string }>;
      };

      const segments = (parsed.segments ?? [])
        .map((seg, index) => ({
          id: `seg-${Date.now()}-${index}`,
          timestamp: seg.timestamp || `00:${String(index * 4).padStart(2, '0')}`,
          spanish: (seg.spanish || '').trim(),
          persian: (seg.persian || '').trim(),
        }))
        .filter((seg) => seg.spanish || seg.persian);

      res.json({
        detectedLanguage: parsed.detectedLanguage || 'نامشخص',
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

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`live idioma server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
