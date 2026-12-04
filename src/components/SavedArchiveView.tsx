import React, { useMemo, useRef, useState } from 'react';
import { BookOpen, Copy, Download, Pause, Play, Search, Trash2, Volume2, X } from 'lucide-react';
import type { SavedTranscript, SourcePlatform } from '../types/translator';
import { copyTextToClipboard } from '../utils/clipboardUtils';
import {
  buildArchiveExportText,
  filterSavedTranscripts,
  formatSegmentsForClipboard,
} from '../utils/transcriptUtils';
import {
  buildWordLookupCacheKey,
  lookupOfflineWordMeaning,
  tokenizeClickableText,
  type WordMeaningResult,
} from '../utils/wordLookupUtils';

interface SavedArchiveViewProps {
  items: SavedTranscript[];
  speechRate: number;
  onChangeSpeechRate: (rate: number) => void;
  onDelete: (id: string) => void;
  onCopyNotification: (message: string) => void;
  ttsLoadingKey: string | null;
  ttsActiveKey: string | null;
  ttsPausedKey?: string | null;
  onSpeak: (text: string, key: string) => void;
  onTogglePauseTts?: (key?: string) => void;
}

const FILTER_OPTIONS: Array<{ value: SourcePlatform | 'All'; label: string }> = [
  { value: 'All', label: 'همه' },
  { value: 'Instagram', label: 'Instagram' },
  { value: 'YouTube', label: 'YouTube' },
  { value: 'Mic', label: 'میکروفون' },
  { value: 'Upload', label: 'آپلود' },
];

export const SavedArchiveView: React.FC<SavedArchiveViewProps> = ({
  items,
  speechRate,
  onChangeSpeechRate,
  onDelete,
  onCopyNotification,
  ttsLoadingKey,
  ttsActiveKey,
  ttsPausedKey = null,
  onSpeak,
  onTogglePauseTts,
}) => {
  const [query, setQuery] = useState('');
  const [sourceFilter, setSourceFilter] = useState<SourcePlatform | 'All'>('All');
  const [selectedWordInfo, setSelectedWordInfo] = useState<{
    word: string;
    sentence: string;
    isSpanish: boolean;
    loading: boolean;
    error: string | null;
    result: WordMeaningResult | null;
  } | null>(null);

  const wordCacheRef = useRef<Map<string, WordMeaningResult>>(new Map());
  const lookupRequestIdRef = useRef(0);

  const filteredItems = useMemo(
    () => filterSavedTranscripts(items, query, sourceFilter),
    [items, query, sourceFilter]
  );

  const handleExportTxt = () => {
    const content = buildArchiveExportText(filteredItems);
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'live-idioma-saved-transcripts.txt';
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1500);
  };

  const handleCopyItem = async (item: SavedTranscript) => {
    const text = formatSegmentsForClipboard(item.segments, 'bilingual');
    const ok = await copyTextToClipboard(`${item.title}\n\n${text}`);
    onCopyNotification(ok ? `متن «${item.title}» کپی شد` : 'دسترسی به کلیپ‌بورد مسدود شد');
  };

  const handleWordClick = async (word: string, sentence: string, isSpanish: boolean) => {
    const cleanWord = word.trim();
    if (!cleanWord) return;

    const requestId = ++lookupRequestIdRef.current;

    const cacheKey = buildWordLookupCacheKey(cleanWord, isSpanish, sentence);
    const cached = wordCacheRef.current.get(cacheKey);
    if (cached) {
      setSelectedWordInfo({
        word: cleanWord,
        sentence,
        isSpanish,
        loading: false,
        error: null,
        result: cached,
      });
      return;
    }

    setSelectedWordInfo({
      word: cleanWord,
      sentence,
      isSpanish,
      loading: true,
      error: null,
      result: null,
    });

    try {
      const response = await fetch('/api/word-meaning', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ word: cleanWord, sentence, isSpanish }),
      });

      const data = (await response.json()) as Partial<WordMeaningResult> & { error?: string };
      if (lookupRequestIdRef.current !== requestId) return;

      if (response.ok && data.meaningPersian) {
        const result: WordMeaningResult = {
          word: data.word || cleanWord,
          partOfSpeech: data.partOfSpeech || 'واژه',
          meaningPersian: data.meaningPersian,
          spanishEquivalent: data.spanishEquivalent || (isSpanish ? cleanWord : undefined),
          contextNote: data.contextNote || '',
          source: 'ai',
        };
        wordCacheRef.current.set(cacheKey, result);
        setSelectedWordInfo({
          word: cleanWord,
          sentence,
          isSpanish,
          loading: false,
          error: null,
          result,
        });
        return;
      }

      const offlineFallback = lookupOfflineWordMeaning(cleanWord);
      if (offlineFallback) {
        wordCacheRef.current.set(cacheKey, offlineFallback);
        setSelectedWordInfo({
          word: cleanWord,
          sentence,
          isSpanish,
          loading: false,
          error: null,
          result: offlineFallback,
        });
        return;
      }

      setSelectedWordInfo({
        word: cleanWord,
        sentence,
        isSpanish,
        loading: false,
        error: data.error || 'امکان دریافت معنی این کلمه در حال حاضر وجود ندارد.',
        result: null,
      });
    } catch {
      if (lookupRequestIdRef.current !== requestId) return;
      const offlineFallback = lookupOfflineWordMeaning(cleanWord);
      if (offlineFallback) {
        wordCacheRef.current.set(cacheKey, offlineFallback);
        setSelectedWordInfo({
          word: cleanWord,
          sentence,
          isSpanish,
          loading: false,
          error: null,
          result: offlineFallback,
        });
        return;
      }
      setSelectedWordInfo({
        word: cleanWord,
        sentence,
        isSpanish,
        loading: false,
        error: 'ارتباط با سرور برای دریافت معنی کلمه برقرار نشد.',
        result: null,
      });
    }
  };

  const renderClickableLine = (text: string, isSpanish: boolean, activeWord?: string) => {
    const tokens = tokenizeClickableText(text);
    return tokens.map((tok, idx) => {
      if (!tok.isWord) {
        return <React.Fragment key={idx}>{tok.text}</React.Fragment>;
      }
      const isSelected =
        activeWord && tok.cleanWord.toLowerCase() === activeWord.toLowerCase();
      return (
        <button
          key={idx}
          type="button"
          onClick={() => handleWordClick(tok.cleanWord, text, isSpanish)}
          className={`inline rounded px-0.5 transition-colors hover:bg-sky-500/20 hover:text-sky-200 focus:outline-none ${
            isSelected ? 'bg-sky-500/30 text-sky-200 underline decoration-sky-400 underline-offset-4' : ''
          }`}
        >
          {tok.text}
        </button>
      );
    });
  };

  const speakWordTarget =
    selectedWordInfo?.result?.spanishEquivalent ||
    (selectedWordInfo?.isSpanish ? selectedWordInfo.word : '');

  return (
    <section className="mx-auto max-w-5xl px-4 py-6 pb-24 sm:px-6 lg:py-8 lg:pb-12">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-50">آرشیو متن‌های ذخیره‌شده</h1>
          <p className="mt-1 text-sm text-slate-300">
            تمام زیرنویس‌های اسپانیایی و ترجمه‌های فارسی ذخیره‌شده در حافظه برنامه نگه‌داری می‌شوند. روی هر کلمه کلیک کنید تا معنی و تلفظ آن را ببینید.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <label className="flex min-h-[44px] items-center gap-2 rounded-xl border border-white/15 bg-[#131924] px-3 py-2 text-xs text-slate-200">
            <span>سرعت روخوانی:</span>
            <select
              aria-label="سرعت روخوانی در آرشیو"
              value={speechRate}
              onChange={(e) => onChangeSpeechRate(Number(e.target.value))}
              className="bg-transparent font-mono-code text-sky-300 focus:outline-none"
            >
              <option value={0.65} className="bg-slate-900">0.65x</option>
              <option value={0.85} className="bg-slate-900">0.85x</option>
              <option value={1.0} className="bg-slate-900">1.00x</option>
              <option value={1.25} className="bg-slate-900">1.25x</option>
            </select>
          </label>

          <button
            type="button"
            onClick={handleExportTxt}
            disabled={filteredItems.length === 0}
            className="flex min-h-[44px] items-center gap-2 rounded-xl border border-white/15 bg-[#131924] px-4 py-2 text-xs font-semibold text-slate-100 transition-colors hover:bg-slate-800 disabled:opacity-40"
          >
            <Download className="h-4 w-4 text-sky-400" aria-hidden="true" />
            <span>خروجی فایل متنی (.txt)</span>
          </button>
        </div>
      </div>

      {/* Word Meaning Card */}
      {selectedWordInfo && (
        <div
          data-testid="word-meaning-card"
          role="region"
          aria-live="polite"
          className="mt-5 rounded-2xl border border-sky-400/35 bg-[#111927] p-4 shadow-xl"
        >
          <div className="flex items-start justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <BookOpen className="h-4 w-4 text-sky-400" aria-hidden="true" />
              <span className="text-base font-bold text-slate-50">{selectedWordInfo.word}</span>
              {selectedWordInfo.result?.partOfSpeech && (
                <span className="rounded-lg bg-sky-500/15 px-2 py-0.5 text-[11px] font-medium text-sky-300">
                  {selectedWordInfo.result.partOfSpeech}
                </span>
              )}
              {selectedWordInfo.result?.source === 'offline' && (
                <span className="rounded-lg bg-white/5 px-2 py-0.5 text-[10px] text-slate-400">
                  واژه‌نامه داخلی
                </span>
              )}
            </div>

            <div className="flex items-center gap-1.5">
              {speakWordTarget && (
                <button
                  type="button"
                  onClick={() => onSpeak(speakWordTarget, `word-${speakWordTarget}`)}
                  className={`flex min-h-[34px] items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-medium transition-colors ${
                    ttsActiveKey === `word-${speakWordTarget}`
                      ? 'bg-sky-500 text-slate-950'
                      : 'bg-sky-500/15 text-sky-300 hover:bg-sky-500/25'
                  }`}
                >
                  <Volume2 className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{ttsLoadingKey === `word-${speakWordTarget}` ? '...' : 'تلفظ ES'}</span>
                </button>
              )}

              <button
                type="button"
                onClick={() => setSelectedWordInfo(null)}
                aria-label="بستن معنی کلمه"
                className="flex h-8 w-8 items-center justify-center rounded-lg text-slate-400 hover:bg-white/10 hover:text-slate-100"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
          </div>

          {selectedWordInfo.loading ? (
            <p className="mt-2.5 text-sm text-sky-300">در حال بررسی معنی کلمه...</p>
          ) : selectedWordInfo.error ? (
            <p className="mt-2.5 text-sm text-rose-300">{selectedWordInfo.error}</p>
          ) : selectedWordInfo.result ? (
            <div className="mt-2.5 space-y-1.5">
              <p className="text-sm font-semibold text-sky-200">
                معنی: <span className="text-slate-100">{selectedWordInfo.result.meaningPersian}</span>
              </p>
              {selectedWordInfo.result.spanishEquivalent && !selectedWordInfo.isSpanish && (
                <p className="text-xs text-slate-300">
                  معادل اسپانیایی:{' '}
                  <span dir="ltr" className="font-latin font-semibold text-sky-300">
                    {selectedWordInfo.result.spanishEquivalent}
                  </span>
                </p>
              )}
              {selectedWordInfo.result.contextNote && (
                <p className="text-xs leading-6 text-slate-300">{selectedWordInfo.result.contextNote}</p>
              )}
            </div>
          ) : null}
        </div>
      )}

      {/* Search & Filter Toolbar */}
      <div className="mt-6 flex flex-col gap-3 rounded-2xl border border-white/10 bg-[#131924] p-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="relative flex-1">
          <Search
            className="pointer-events-none absolute top-1/2 right-3.5 h-4 w-4 -translate-y-1/2 text-slate-400"
            aria-hidden="true"
          />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            aria-label="جستجو در متن‌های ذخیره‌شده"
            placeholder="جستجو در جملات اسپانیایی، فارسی یا عنوان..."
            className="min-h-[44px] w-full rounded-xl border border-white/10 bg-[#090B10] pr-10 pl-3.5 text-sm text-slate-100 focus:border-sky-400 focus:outline-none"
          />
        </div>

        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="فیلتر منبع">
          {FILTER_OPTIONS.map((opt) => (
            <button
              key={opt.value}
              type="button"
              onClick={() => setSourceFilter(opt.value)}
              className={`min-h-[40px] rounded-xl px-3 py-1.5 text-xs font-medium transition-colors ${
                sourceFilter === opt.value
                  ? 'bg-sky-500 text-slate-950'
                  : 'bg-[#090B10] text-slate-300 hover:bg-slate-800 hover:text-white'
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      {/* Archive List */}
      <div className="mt-6 space-y-4">
        {filteredItems.length === 0 ? (
          <div className="rounded-2xl border border-white/10 bg-[#131924] px-6 py-12 text-center text-sm text-slate-400">
            موردی با این فیلتر پیدا نشد. از پنجره شناور یا بخش ضبط زنده، متن‌های جدید را ذخیره کنید.
          </div>
        ) : (
          filteredItems.map((item) => {
            const combinedSpanish = item.segments.map((s) => s.spanish).join(' ');
            const esKey = `arch-es-${item.id}`;

            return (
              <article
                key={item.id}
                data-testid="saved-transcript-card"
                className="rounded-2xl border border-white/10 bg-[#131924] p-5"
              >
                <div className="flex flex-wrap items-start justify-between gap-3 border-b border-white/10 pb-3.5">
                  <div>
                    <h2 className="text-base font-bold text-slate-50">{item.title}</h2>
                    <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-400">
                      <span>{item.sourceApp}</span>
                      <span aria-hidden="true">·</span>
                      <span>زبان مبدا: {item.detectedLanguage}</span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono-code tabular-nums">
                        {new Date(item.createdAt).toLocaleDateString('fa-IR')}
                      </span>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => onSpeak(combinedSpanish, esKey)}
                      aria-label={`خواندن اسپانیایی ${item.title}`}
                      className={`flex min-h-[38px] items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-medium ${
                        ttsActiveKey === esKey
                          ? 'bg-sky-500 text-slate-950'
                          : 'bg-white/5 text-sky-300 hover:bg-white/10'
                      }`}
                    >
                      <Volume2 className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>{ttsLoadingKey === esKey ? '...' : 'خواندن ES'}</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => onTogglePauseTts?.(esKey)}
                      disabled={ttsActiveKey !== esKey}
                      aria-label={
                        ttsPausedKey === esKey
                          ? `ادامه خواندن ${item.title}`
                          : `پاز خواندن ${item.title}`
                      }
                      className={`flex min-h-[38px] items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-medium transition-colors ${
                        ttsPausedKey === esKey
                          ? 'bg-amber-500 text-slate-950'
                          : ttsActiveKey === esKey
                          ? 'bg-amber-500/15 text-amber-300 hover:bg-amber-500/25'
                          : 'cursor-not-allowed bg-white/5 text-slate-500 opacity-50'
                      }`}
                    >
                      {ttsPausedKey === esKey ? (
                        <Play className="h-3.5 w-3.5" aria-hidden="true" />
                      ) : (
                        <Pause className="h-3.5 w-3.5" aria-hidden="true" />
                      )}
                      <span>{ttsPausedKey === esKey ? 'ادامه' : 'پاز'}</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => handleCopyItem(item)}
                      aria-label={`کپی ${item.title}`}
                      className="flex min-h-[38px] items-center gap-1.5 rounded-xl bg-white/5 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-white/10"
                    >
                      <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>کپی</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => onDelete(item.id)}
                      aria-label={`حذف ${item.title}`}
                      className="flex min-h-[38px] items-center gap-1.5 rounded-xl bg-rose-500/10 px-3 py-1.5 text-xs font-medium text-rose-300 hover:bg-rose-500/20"
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>حذف</span>
                    </button>
                  </div>
                </div>

                <div className="mt-4 space-y-3">
                  {item.segments.map((seg) => (
                    <div key={seg.id} className="rounded-xl border border-white/5 bg-[#090B10]/70 p-3.5">
                      <p dir="ltr" className="font-latin text-left text-sm leading-7 font-medium text-slate-100">
                        {renderClickableLine(seg.spanish, true, selectedWordInfo?.word)}
                      </p>
                      <p dir="rtl" className="mt-1.5 text-right text-sm leading-7 text-sky-200">
                        {renderClickableLine(seg.persian, false, selectedWordInfo?.word)}
                      </p>
                    </div>
                  ))}
                </div>
              </article>
            );
          })
        )}
      </div>
    </section>
  );
};
