import React, { useMemo, useState } from 'react';
import { Copy, Download, Search, Trash2, Volume2 } from 'lucide-react';
import type { SavedTranscript, SourcePlatform } from '../types/translator';
import { copyTextToClipboard } from '../utils/clipboardUtils';
import {
  buildArchiveExportText,
  filterSavedTranscripts,
  formatSegmentsForClipboard,
} from '../utils/transcriptUtils';

interface SavedArchiveViewProps {
  items: SavedTranscript[];
  speechRate: number;
  onChangeSpeechRate: (rate: number) => void;
  onDelete: (id: string) => void;
  onCopyNotification: (message: string) => void;
  ttsLoadingKey: string | null;
  ttsActiveKey: string | null;
  onSpeak: (text: string, key: string) => void;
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
  onSpeak,
}) => {
  const [query, setQuery] = useState('');
  const [sourceFilter, setSourceFilter] = useState<SourcePlatform | 'All'>('All');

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
    URL.revokeObjectURL(url);
  };

  const handleCopyItem = async (item: SavedTranscript) => {
    const text = formatSegmentsForClipboard(item.segments, 'bilingual');
    const ok = await copyTextToClipboard(`${item.title}\n\n${text}`);
    onCopyNotification(ok ? `متن «${item.title}» کپی شد` : 'دسترسی به کلیپ‌بورد مسدود شد');
  };

  return (
    <section className="mx-auto max-w-5xl px-4 py-6 pb-24 sm:px-6 lg:py-8 lg:pb-12">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-50">آرشیو متن‌های ذخیره‌شده</h1>
          <p className="mt-1 text-sm text-slate-300">
            تمام زیرنویس‌های اسپانیایی و ترجمه‌های فارسی ذخیره‌شده در حافظه برنامه نگه‌داری می‌شوند.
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
                      <p dir="ltr" className="font-latin text-left text-sm font-medium text-slate-100 select-text cursor-text">
                        {seg.spanish}
                      </p>
                      <p dir="rtl" className="mt-1.5 text-right text-sm leading-relaxed text-sky-200 select-text cursor-text">
                        {seg.persian}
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
