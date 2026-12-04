import React, { useEffect, useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  Copy,
  Layers,
  Pause,
  Play,
  SlidersHorizontal,
  Volume2,
} from 'lucide-react';
import { SAMPLE_REELS } from '../data/sampleReels';
import type { SavedTranscript, SourcePlatform, TranscriptSegment } from '../types/translator';
import {
  clampOverlayDimensions,
  clampSpeechRate,
  DEFAULT_OVERLAY_PREFS,
  OVERLAY_COLOR_PRESETS,
  type OverlayPreferences,
} from '../utils/overlayStyleUtils';
import { copyTextToClipboard } from '../utils/clipboardUtils';
import { formatSegmentsForClipboard } from '../utils/transcriptUtils';
import { FloatingOverlayWindow } from './FloatingOverlayWindow';

interface ScrollingReelsStageProps {
  prefs: OverlayPreferences;
  onUpdatePrefs: (patch: Partial<OverlayPreferences>) => void;
  onSaveTranscript: (params: {
    title: string;
    sourceApp: SourcePlatform;
    detectedLanguage: string;
    segments: TranscriptSegment[];
  }) => void;
  onCopyNotification: (message: string) => void;
  ttsLoadingKey: string | null;
  ttsActiveKey: string | null;
  ttsError: string | null;
  onSpeak: (text: string, key: string) => void;
  recentSaved: SavedTranscript[];
  onGoToCapture: () => void;
  onGoToAndroid: () => void;
}

const SPEED_PRESETS = [
  { label: 'آهسته (0.65x)', value: 0.65 },
  { label: 'طبیعی آرام (0.85x)', value: 0.85 },
  { label: 'عادی (1.0x)', value: 1.0 },
  { label: 'سریع (1.25x)', value: 1.25 },
];

export const ScrollingReelsStage: React.FC<ScrollingReelsStageProps> = ({
  prefs,
  onUpdatePrefs,
  onSaveTranscript,
  onCopyNotification,
  ttsLoadingKey,
  ttsActiveKey,
  ttsError,
  onSpeak,
  recentSaved,
  onGoToCapture,
  onGoToAndroid,
}) => {
  const [reelIndex, setReelIndex] = useState(0);
  const [isPlaying, setIsPlaying] = useState(true);
  const [activeSegmentIndex, setActiveSegmentIndex] = useState(1);
  const [autoScroll, setAutoScroll] = useState(true);
  const [isCollapsed, setIsCollapsed] = useState(false);
  const [justSaved, setJustSaved] = useState(false);
  const [copiedLabel, setCopiedLabel] = useState<string | null>(null);
  const [selectedSegmentIds, setSelectedSegmentIds] = useState<string[]>([]);
  const [clearedBeforeIndex, setClearedBeforeIndex] = useState(0);

  const activeReel = SAMPLE_REELS[reelIndex];
  const selectedSegments = activeReel.segments.filter((s) => selectedSegmentIds.includes(s.id));

  const toggleSelectSegment = (segId: string) => {
    setSelectedSegmentIds((prev) =>
      prev.includes(segId) ? prev.filter((id) => id !== segId) : [...prev, segId]
    );
  };

  useEffect(() => {
    if (!isPlaying) return;
    const timer = window.setInterval(() => {
      setActiveSegmentIndex((prev) => {
        if (prev + 1 < activeReel.segments.length) {
          return prev + 1;
        }
        setClearedBeforeIndex(0);
        return 0;
      });
    }, 3800);
    return () => window.clearInterval(timer);
  }, [isPlaying, activeReel.segments.length]);

  const switchReel = (nextIdx: number) => {
    const normalized = (nextIdx + SAMPLE_REELS.length) % SAMPLE_REELS.length;
    setReelIndex(normalized);
    setActiveSegmentIndex(0);
    setClearedBeforeIndex(0);
    setJustSaved(false);
    setSelectedSegmentIds([]);
  };

  const handleCopy = async (text: string, label: string) => {
    const ok = await copyTextToClipboard(text);
    if (ok) {
      setCopiedLabel(label);
      onCopyNotification(`${label} در کلیپ‌بورد کپی شد`);
      window.setTimeout(() => setCopiedLabel(null), 1800);
    } else {
      onCopyNotification('دسترسی به کلیپ‌بورد مسدود شد');
    }
  };

  const handleSaveCurrentReel = () => {
    const segmentsToSave =
      selectedSegments.length > 0 ? selectedSegments : activeReel.segments.slice(0, activeSegmentIndex + 1);
    onSaveTranscript({
      title: activeReel.title,
      sourceApp: activeReel.platform,
      detectedLanguage: activeReel.spokenLanguage,
      segments: segmentsToSave,
    });
    setJustSaved(true);
    window.setTimeout(() => setJustSaved(false), 2000);
  };

  return (
    <section className="mx-auto max-w-7xl px-4 py-6 pb-24 sm:px-6 lg:py-8 lg:pb-12">
      <div className="grid grid-cols-1 items-stretch gap-8 lg:grid-cols-12">
        {/* Left/Primary Visual Stage: Interactive Phone Reels Feed + WindowManager Floating Overlay */}
        <div className="flex flex-col items-center lg:col-span-5">
          <div className="relative h-[640px] w-full max-w-[360px] overflow-hidden rounded-[32px] border border-white/15 bg-slate-950 shadow-2xl">
            <img
              src={activeReel.imageUrl}
              alt={activeReel.title}
              referrerPolicy="no-referrer"
              className="h-full w-full object-cover"
            />
            <div
              className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/85 via-black/25 to-black/60"
              aria-hidden="true"
            />

            {/* Top Video Platform Strip */}
            <div className="absolute inset-x-0 top-0 z-10 flex items-center justify-between px-4 pt-4 text-xs text-white">
              <div className="flex items-center gap-2 font-medium">
                <span>{activeReel.platform}</span>
                <span aria-hidden="true" className="text-white/50">·</span>
                <span dir="ltr" className="font-latin text-slate-200">{activeReel.creatorHandle}</span>
              </div>
              <span className="font-mono-code text-[11px] text-slate-200 tabular-nums">
                {activeReel.accentLabel}
              </span>
            </div>

            {/* Draggable & Resizable Floating Translator Window */}
            <FloatingOverlayWindow
              segments={activeReel.segments}
              activeSegmentIndex={activeSegmentIndex}
              detectedLanguage={activeReel.spokenLanguage}
              prefs={prefs}
              onUpdatePrefs={onUpdatePrefs}
              autoScroll={autoScroll}
              isPaused={!isPlaying}
              onTogglePause={() => setIsPlaying((p) => !p)}
              ttsLoadingKey={ttsLoadingKey}
              ttsActiveKey={ttsActiveKey}
              onSpeak={onSpeak}
              onSaveSession={handleSaveCurrentReel}
              onCopyText={handleCopy}
              isCollapsed={isCollapsed}
              onToggleCollapse={setIsCollapsed}
              justSaved={justSaved}
              copiedLabel={copiedLabel}
              selectedSegmentIds={selectedSegmentIds}
              onToggleSelectSegment={toggleSelectSegment}
              clearedBeforeIndex={clearedBeforeIndex}
              onClearTexts={() => setClearedBeforeIndex(activeSegmentIndex + 1)}
            />

            {/* Bottom Video Scroller Controls */}
            <div className="absolute inset-x-0 bottom-0 z-10 flex items-end justify-between gap-3 p-4">
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-semibold text-white">{activeReel.title}</p>
                <p className="mt-0.5 text-xs text-slate-300">
                  گفتار اصلی: {activeReel.spokenLanguage} · تبدیل خودکار به اسپانیایی و فارسی
                </p>
              </div>

              <div className="flex shrink-0 items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setIsPlaying((p) => !p)}
                  aria-label={isPlaying ? 'توقف اسکرول زیرنویس' : 'پخش اسکرول زیرنویس'}
                  className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl bg-white/15 text-white backdrop-blur-md transition-colors hover:bg-white/25"
                >
                  {isPlaying ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
                </button>
                <button
                  type="button"
                  onClick={() => switchReel(reelIndex - 1)}
                  aria-label="ویدیوی قبلی"
                  className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl bg-white/15 text-white backdrop-blur-md transition-colors hover:bg-white/25"
                >
                  <ChevronUp className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  onClick={() => switchReel(reelIndex + 1)}
                  aria-label="ویدیوی بعدی"
                  className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl bg-sky-500 text-slate-950 transition-colors hover:bg-sky-400"
                >
                  <ChevronDown className="h-4 w-4" />
                </button>
              </div>
            </div>
          </div>

          {/* Reel Selector Strip */}
          <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
            {SAMPLE_REELS.map((reel, idx) => (
              <button
                key={reel.id}
                type="button"
                onClick={() => switchReel(idx)}
                className={`min-h-[40px] rounded-xl px-3.5 py-2 text-xs font-medium transition-colors ${
                  idx === reelIndex
                    ? 'bg-sky-500 text-slate-950'
                    : 'bg-[#131924] text-slate-300 hover:bg-slate-800 hover:text-white'
                }`}
              >
                {reel.platform} · {reel.spokenLanguage}
              </button>
            ))}
          </div>
        </div>

        {/* Right Column: Floating Service Controls (Voice Speed + Size + Color + Opacity) & Live Transcript */}
        <div className="flex flex-col justify-between gap-6 lg:col-span-7">
          <div className="space-y-6">
            <div>
              <h1 className="text-balance text-2xl font-bold leading-snug text-slate-50 sm:text-3xl">
                مترجم شناور ویدیو به اسپانیایی و فارسی برای اینستاگرام و یوتیوب
              </h1>
              <p className="mt-3 max-w-2xl text-sm leading-7 text-slate-300 sm:text-base">
                پنجره شناور روی ویدیوها باز می‌ماند و هر زبانی را همزمان به متن اسپانیایی (با تلفظ لهجه اسپانیا) و ترجمه
                فارسی تبدیل می‌کند. اندازه، رنگ و شفافیت پنجره و سرعت روخوانی را می‌توانید به دلخواه تنظیم کنید.
              </p>

              <div className="mt-5 flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  onClick={onGoToCapture}
                  className="min-h-[44px] rounded-xl bg-sky-500 px-5 py-2.5 text-sm font-semibold text-slate-950 transition-colors hover:bg-sky-400"
                >
                  تست روی صدای واقعی یا فایل ویدیو
                </button>
                <button
                  type="button"
                  onClick={onGoToAndroid}
                  className="min-h-[44px] rounded-xl border border-white/15 bg-[#131924] px-5 py-2.5 text-sm font-medium text-slate-100 transition-colors hover:bg-slate-800"
                >
                  دریافت سورس Foreground Service اندروید
                </button>
              </div>
            </div>

            {/* Voice Speed & WindowManager Appearance Controls */}
            <div className="rounded-2xl border border-white/10 bg-[#131924] p-5">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/10 pb-3.5">
                <div className="flex items-center gap-2 text-sm font-semibold text-slate-100">
                  <SlidersHorizontal className="h-4 w-4 text-sky-400" aria-hidden="true" />
                  <span>تنظیمات صدا، اندازه، رنگ و شفافیت پنجره</span>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => onUpdatePrefs(DEFAULT_OVERLAY_PREFS)}
                    className="min-h-[36px] rounded-lg border border-white/10 bg-white/5 px-3 py-1.5 text-xs text-slate-300 hover:bg-white/10"
                  >
                    بازنشانی
                  </button>
                  <button
                    type="button"
                    onClick={() => setIsCollapsed((c) => !c)}
                    className="min-h-[36px] rounded-lg border border-white/10 bg-white/5 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-white/10"
                  >
                    {isCollapsed ? 'باز کردن پنل شناور' : 'جمع‌کردن به حباب'}
                  </button>
                </div>
              </div>

              <div className="mt-4 grid grid-cols-1 gap-5 sm:grid-cols-2">
                {/* Reading Speed + Spain Accent Control */}
                <div className="rounded-xl border border-white/10 bg-black/20 p-3.5">
                  <div className="mb-2 flex items-center justify-between text-xs text-slate-200">
                    <label htmlFor="speed-range" className="font-medium">
                      سرعت صدای اسپانیایی (تک‌صدای طبیعی لهجه اسپانیا es-ES)
                    </label>
                    <span className="font-mono-code tabular-nums text-sky-300">
                      {prefs.speechRate.toFixed(2)}x
                    </span>
                  </div>
                  <input
                    id="speed-range"
                    type="range"
                    min={0.5}
                    max={1.5}
                    step={0.05}
                    value={prefs.speechRate}
                    onChange={(e) => onUpdatePrefs({ speechRate: clampSpeechRate(Number(e.target.value)) })}
                    className="w-full accent-sky-400"
                  />
                  <div className="mt-2.5 flex flex-wrap gap-1.5">
                    {SPEED_PRESETS.map((preset) => (
                      <button
                        key={preset.value}
                        type="button"
                        onClick={() => onUpdatePrefs({ speechRate: preset.value })}
                        className={`rounded-lg px-2 py-1 text-[11px] font-medium transition-colors ${
                          Math.abs(prefs.speechRate - preset.value) < 0.03
                            ? 'bg-sky-500 text-slate-950'
                            : 'bg-white/5 text-slate-300 hover:bg-white/10'
                        }`}
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Opacity + Auto-scroll */}
                <div className="space-y-3 rounded-xl border border-white/10 bg-black/20 p-3.5">
                  <div>
                    <div className="mb-2 flex items-center justify-between text-xs text-slate-200">
                      <label htmlFor="opacity-range" className="font-medium">
                        شفافیت پنجره شناور
                      </label>
                      <span className="font-mono-code tabular-nums text-sky-300">{prefs.opacity}%</span>
                    </div>
                    <input
                      id="opacity-range"
                      type="range"
                      min={25}
                      max={98}
                      value={prefs.opacity}
                      onChange={(e) => onUpdatePrefs({ opacity: Number(e.target.value) })}
                      className="w-full accent-sky-400"
                    />
                  </div>

                  <div className="flex items-center justify-between pt-1">
                    <span className="text-xs font-medium text-slate-200">اسکرول خودکار زیرنویس</span>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={autoScroll}
                      onClick={() => setAutoScroll((v) => !v)}
                      className={`min-h-[32px] rounded-lg px-3 py-1 text-xs font-semibold transition-colors ${
                        autoScroll ? 'bg-sky-500 text-slate-950' : 'bg-slate-800 text-slate-300'
                      }`}
                    >
                      {autoScroll ? 'فعال' : 'غیرفعال'}
                    </button>
                  </div>
                </div>

                {/* Window Dimensions (Width & Height + Presets) */}
                <div className="rounded-xl border border-white/10 bg-black/20 p-3.5">
                  <div className="mb-2 flex items-center justify-between text-xs text-slate-200">
                    <span className="font-medium">اندازه پنجره (یا کشیدن گوشه پایین-چپ)</span>
                    <span className="font-mono-code tabular-nums text-sky-300">
                      {prefs.width}×{prefs.height}
                    </span>
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label htmlFor="width-range" className="mb-1 block text-[11px] text-slate-400">
                        عرض
                      </label>
                      <input
                        id="width-range"
                        type="range"
                        min={220}
                        max={348}
                        value={prefs.width}
                        onChange={(e) =>
                          onUpdatePrefs(clampOverlayDimensions(Number(e.target.value), prefs.height))
                        }
                        className="w-full accent-sky-400"
                      />
                    </div>
                    <div>
                      <label htmlFor="height-range" className="mb-1 block text-[11px] text-slate-400">
                        ارتفاع
                      </label>
                      <input
                        id="height-range"
                        type="range"
                        min={185}
                        max={440}
                        value={prefs.height}
                        onChange={(e) =>
                          onUpdatePrefs(clampOverlayDimensions(prefs.width, Number(e.target.value)))
                        }
                        className="w-full accent-sky-400"
                      />
                    </div>
                  </div>
                </div>

                {/* Window Color Swatches + Custom Picker */}
                <div className="rounded-xl border border-white/10 bg-black/20 p-3.5">
                  <div className="mb-2.5 flex items-center justify-between text-xs text-slate-200">
                    <span className="font-medium">رنگ پس‌زمینه پنجره</span>
                    <span dir="ltr" className="font-mono-code text-[11px] text-slate-400">
                      {prefs.bgColor.toUpperCase()}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {OVERLAY_COLOR_PRESETS.map((preset) => {
                      const active = prefs.bgColor.toLowerCase() === preset.hex.toLowerCase();
                      return (
                        <button
                          key={preset.hex}
                          type="button"
                          onClick={() => onUpdatePrefs({ bgColor: preset.hex })}
                          title={preset.name}
                          aria-label={`انتخاب رنگ ${preset.name}`}
                          className={`flex min-h-[34px] items-center gap-1.5 rounded-lg border px-2 py-1 text-[11px] transition-colors ${
                            active
                              ? 'border-sky-400 bg-sky-500/15 text-sky-200'
                              : 'border-white/10 bg-white/5 text-slate-300 hover:bg-white/10'
                          }`}
                        >
                          <span
                            className="h-3.5 w-3.5 rounded-full border border-white/30"
                            style={{ backgroundColor: preset.hex }}
                            aria-hidden="true"
                          />
                          <span>{preset.name}</span>
                        </button>
                      );
                    })}
                    <label className="flex min-h-[34px] cursor-pointer items-center gap-1.5 rounded-lg border border-white/10 bg-white/5 px-2.5 py-1 text-[11px] text-slate-200 hover:bg-white/10">
                      <input
                        type="color"
                        aria-label="رنگ دلخواه"
                        value={prefs.bgColor}
                        onChange={(e) => onUpdatePrefs({ bgColor: e.target.value })}
                        className="h-4 w-4 cursor-pointer rounded border-0 bg-transparent p-0"
                      />
                      <span>دلخواه</span>
                    </label>
                  </div>
                </div>
              </div>
            </div>

            {/* Full Script & Bilingual Tools */}
            <div className="rounded-2xl border border-white/10 bg-[#131924] p-5">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/10 pb-3.5">
                <div className="flex items-center gap-2 text-sm font-semibold text-slate-100">
                  <Layers className="h-4 w-4 text-sky-400" aria-hidden="true" />
                  <span>متن کامل ویدیوی فعال ({activeReel.spokenLanguage} به اسپانیایی و فارسی)</span>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      handleCopy(
                        formatSegmentsForClipboard(activeReel.segments, 'spanish'),
                        'متن کامل اسپانیایی'
                      )
                    }
                    className="flex min-h-[36px] items-center gap-1.5 rounded-lg bg-white/5 px-3 py-1.5 text-xs text-slate-200 hover:bg-white/10"
                  >
                    <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>کپی اسپانیایی</span>
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      handleCopy(
                        formatSegmentsForClipboard(activeReel.segments, 'persian'),
                        'ترجمه کامل فارسی'
                      )
                    }
                    className="flex min-h-[36px] items-center gap-1.5 rounded-lg bg-white/5 px-3 py-1.5 text-xs text-slate-200 hover:bg-white/10"
                  >
                    <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>کپی فارسی</span>
                  </button>
                </div>
              </div>

              {ttsError && (
                <p role="alert" className="mt-3 rounded-lg bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
                  {ttsError}
                </p>
              )}

              {selectedSegments.length > 0 && (
                <div
                  data-testid="script-selection-toolbar"
                  className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-sky-400/35 bg-sky-500/10 px-3.5 py-2.5 text-xs"
                >
                  <span className="font-semibold text-sky-200">
                    {selectedSegments.length} جمله انتخاب شده
                  </span>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() =>
                        onSpeak(
                          selectedSegments.map((s) => s.spanish).join(' '),
                          'selected-list-es'
                        )
                      }
                      className="rounded-lg bg-sky-500 px-2.5 py-1 text-xs font-semibold text-slate-950 hover:bg-sky-400"
                    >
                      {ttsLoadingKey === 'selected-list-es' ? '...' : 'خواندن ES'}
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        handleCopy(
                          formatSegmentsForClipboard(selectedSegments, 'bilingual'),
                          `${selectedSegments.length} جمله انتخاب‌شده`
                        )
                      }
                      className="rounded-lg bg-white/10 px-2.5 py-1 text-xs text-slate-100 hover:bg-white/20"
                    >
                      کپی انتخاب‌شده‌ها
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        onSaveTranscript({
                          title: `${activeReel.title} (برگزیده)`,
                          sourceApp: activeReel.platform,
                          detectedLanguage: activeReel.spokenLanguage,
                          segments: selectedSegments,
                        });
                      }}
                      className="rounded-lg bg-emerald-500/20 px-2.5 py-1 text-xs font-medium text-emerald-200 hover:bg-emerald-500/30"
                    >
                      ذخیره انتخاب‌شده‌ها
                    </button>
                    <button
                      type="button"
                      onClick={() => setSelectedSegmentIds([])}
                      className="rounded-lg bg-white/5 px-2.5 py-1 text-xs text-slate-300 hover:bg-white/10"
                    >
                      لغو انتخاب
                    </button>
                  </div>
                </div>
              )}

              <div className="mt-4 space-y-3">
                {activeReel.segments.map((seg, idx) => {
                  const isActive = idx === activeSegmentIndex;
                  const isSelected = selectedSegmentIds.includes(seg.id);
                  return (
                    <div
                      key={seg.id}
                      data-testid={`script-segment-${idx}`}
                      className={`rounded-xl border p-3.5 transition-colors ${
                        isSelected
                          ? 'border-sky-400 bg-sky-500/15'
                          : isActive
                          ? 'border-sky-400/40 bg-sky-500/[0.07]'
                          : 'border-white/5 bg-black/20 hover:border-white/15'
                      }`}
                    >
                      <div className="mb-1.5 flex items-center justify-between text-xs text-slate-400 select-none">
                        <label className="flex cursor-pointer items-center gap-2">
                          <input
                            type="checkbox"
                            checked={isSelected}
                            onChange={() => toggleSelectSegment(seg.id)}
                            aria-label={`انتخاب جمله ${idx + 1}`}
                            className="h-4 w-4 cursor-pointer rounded accent-sky-500"
                          />
                          <span className="font-mono-code tabular-nums">{seg.timestamp}</span>
                        </label>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              setClearedBeforeIndex(0);
                              setActiveSegmentIndex(idx);
                            }}
                            className="rounded bg-white/5 px-2 py-0.5 text-[11px] text-slate-300 hover:bg-white/10"
                          >
                            نمایش در کادر
                          </button>
                          <button
                            type="button"
                            onClick={() => onSpeak(seg.spanish, `list-es-${seg.id}`)}
                            className={`flex items-center gap-1 rounded px-2 py-0.5 transition-colors ${
                              ttsActiveKey === `list-es-${seg.id}`
                                ? 'bg-sky-500 text-slate-950'
                                : 'text-sky-300 hover:text-sky-200'
                            }`}
                          >
                            <Volume2 className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>{ttsLoadingKey === `list-es-${seg.id}` ? '...' : 'خواندن ES (اسپانیا)'}</span>
                          </button>
                        </div>
                      </div>
                      <p dir="ltr" className="font-latin text-left text-sm font-medium text-slate-100 select-text cursor-text">
                        {seg.spanish}
                      </p>
                      <p dir="rtl" className="mt-1 text-right text-sm text-slate-300 select-text cursor-text">
                        {seg.persian}
                      </p>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>

          {recentSaved.length > 0 && (
            <div className="flex items-center justify-between rounded-xl border border-white/10 bg-[#131924]/70 px-4 py-3 text-xs text-slate-300">
              <span>
                آخرین مورد ذخیره‌شده: <strong className="text-slate-100">{recentSaved[0].title}</strong>
              </span>
              <span className="font-mono-code tabular-nums text-sky-300">
                {recentSaved.length} مورد در آرشیو
              </span>
            </div>
          )}
        </div>
      </div>
    </section>
  );
};
