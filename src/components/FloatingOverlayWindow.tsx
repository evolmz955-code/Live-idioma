import React, { useEffect, useRef, useState } from 'react';
import {
  Bookmark,
  Check,
  Copy,
  GripHorizontal,
  Minimize2,
  Pause,
  Play,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Volume2,
  X,
} from 'lucide-react';
import type { ClipboardMode, TranscriptSegment } from '../types/translator';
import {
  clampOverlayDimensions,
  clampSpeechRate,
  hexToRgba,
  isLightColor,
  OVERLAY_COLOR_PRESETS,
  type OverlayPreferences,
} from '../utils/overlayStyleUtils';
import { formatSegmentsForClipboard } from '../utils/transcriptUtils';

interface FloatingOverlayWindowProps {
  segments: TranscriptSegment[];
  activeSegmentIndex: number;
  detectedLanguage: string;
  prefs: OverlayPreferences;
  onUpdatePrefs: (patch: Partial<OverlayPreferences>) => void;
  autoScroll: boolean;
  isPaused: boolean;
  onTogglePause: () => void;
  ttsLoadingKey: string | null;
  ttsActiveKey: string | null;
  onSpeak: (text: string, key: string) => void;
  onSaveSession: () => void;
  onCopyText: (text: string, label: string) => void;
  isCollapsed: boolean;
  onToggleCollapse: (collapsed: boolean) => void;
  justSaved?: boolean;
  copiedLabel?: string | null;
  selectedSegmentIds?: string[];
  onToggleSelectSegment?: (segmentId: string) => void;
  clearedBeforeIndex?: number;
  onClearTexts?: () => void;
}

export const FloatingOverlayWindow: React.FC<FloatingOverlayWindowProps> = ({
  segments,
  activeSegmentIndex,
  detectedLanguage,
  prefs,
  onUpdatePrefs,
  autoScroll,
  isPaused,
  onTogglePause,
  ttsLoadingKey,
  ttsActiveKey,
  onSpeak,
  onSaveSession,
  onCopyText,
  isCollapsed,
  onToggleCollapse,
  justSaved = false,
  copiedLabel = null,
  selectedSegmentIds = [],
  onToggleSelectSegment,
  clearedBeforeIndex = 0,
  onClearTexts,
}) => {
  const [position, setPosition] = useState({ x: 14, y: 66 });
  const [isDragging, setIsDragging] = useState(false);
  const [isResizing, setIsResizing] = useState(false);
  const [showInlineSettings, setShowInlineSettings] = useState(false);
  const [hidden, setHidden] = useState(false);
  const [selectedSnippet, setSelectedSnippet] = useState('');

  const dragStartRef = useRef<{ startX: number; startY: number; origX: number; origY: number } | null>(null);
  const didDragRef = useRef(false);
  const resizeStartRef = useRef<{
    startX: number;
    startY: number;
    origW: number;
    origH: number;
    origX: number;
  } | null>(null);
  const overlayRef = useRef<HTMLDivElement | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const activeItemRef = useRef<HTMLDivElement | null>(null);

  const getStageWidth = () => overlayRef.current?.parentElement?.clientWidth || 360;

  useEffect(() => {
    const activeSelection = window.getSelection()?.toString().trim();
    if (autoScroll && !activeSelection && activeItemRef.current && scrollContainerRef.current) {
      activeItemRef.current.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }, [activeSegmentIndex, autoScroll, segments.length]);

  useEffect(() => {
    const handleSelectionChange = () => {
      const container = scrollContainerRef.current;
      const sel = window.getSelection();
      if (!container || !sel || sel.isCollapsed) {
        setSelectedSnippet('');
        return;
      }
      const text = sel.toString().trim();
      if (!text) {
        setSelectedSnippet('');
        return;
      }
      const anchorInOverlay = sel.anchorNode ? container.contains(sel.anchorNode) : false;
      const focusInOverlay = sel.focusNode ? container.contains(sel.focusNode) : false;
      if (anchorInOverlay || focusInOverlay) {
        setSelectedSnippet(text);
      } else {
        setSelectedSnippet('');
      }
    };
    document.addEventListener('selectionchange', handleSelectionChange);
    return () => document.removeEventListener('selectionchange', handleSelectionChange);
  }, []);

  const handlePointerDown = (e: React.PointerEvent<HTMLElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    setIsDragging(true);
    didDragRef.current = false;
    dragStartRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      origX: position.x,
      origY: position.y,
    };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLElement>) => {
    if (!isDragging || !dragStartRef.current) return;
    const dx = e.clientX - dragStartRef.current.startX;
    const dy = e.clientY - dragStartRef.current.startY;
    if (Math.abs(dx) > 5 || Math.abs(dy) > 5) {
      didDragRef.current = true;
    }
    const stageWidth = getStageWidth();
    const effectiveW = isCollapsed ? 64 : Math.min(prefs.width, stageWidth - 12);
    const maxX = Math.max(6, stageWidth - effectiveW - 6);
    const maxY = Math.max(12, 580 - (isCollapsed ? 64 : prefs.height));
    setPosition({
      x: Math.max(6, Math.min(maxX, dragStartRef.current.origX + dx)),
      y: Math.max(12, Math.min(maxY, dragStartRef.current.origY + dy)),
    });
  };

  const handlePointerUp = () => {
    setIsDragging(false);
    dragStartRef.current = null;
  };

  const handleResizePointerDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    setIsResizing(true);
    resizeStartRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      origW: prefs.width,
      origH: prefs.height,
      origX: position.x,
    };
  };

  const handleResizePointerMove = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (!isResizing || !resizeStartRef.current) return;
    // Bottom-left handle: pulling left grows width while shifting x left to keep right edge anchored
    const dx = resizeStartRef.current.startX - e.clientX;
    const dy = e.clientY - resizeStartRef.current.startY;
    const stageWidth = getStageWidth();
    const clamped = clampOverlayDimensions(
      resizeStartRef.current.origW + dx,
      resizeStartRef.current.origH + dy
    );
    const boundedWidth = Math.min(clamped.width, stageWidth - 12);
    const widthDelta = boundedWidth - resizeStartRef.current.origW;
    const nextX = Math.max(6, Math.min(stageWidth - 6 - boundedWidth, resizeStartRef.current.origX - widthDelta));
    setPosition((prev) => ({ ...prev, x: nextX }));
    onUpdatePrefs({ width: boundedWidth, height: clamped.height });
  };

  const rightResizeStartRef = useRef<{
    startX: number;
    origW: number;
    origX: number;
  } | null>(null);

  const handleRightResizePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    setIsResizing(true);
    rightResizeStartRef.current = {
      startX: e.clientX,
      origW: prefs.width,
      origX: position.x,
    };
  };

  const handleRightResizePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isResizing || !rightResizeStartRef.current) return;
    const stageWidth = getStageWidth();
    const dx = e.clientX - rightResizeStartRef.current.startX;
    const maxWFromPos = Math.max(220, stageWidth - 6 - rightResizeStartRef.current.origX);
    const clamped = clampOverlayDimensions(
      Math.min(maxWFromPos, rightResizeStartRef.current.origW + dx),
      prefs.height
    );
    onUpdatePrefs({ width: clamped.width });
  };

  const handleRightResizePointerUp = () => {
    setIsResizing(false);
    rightResizeStartRef.current = null;
  };

  const handleResizePointerUp = () => {
    setIsResizing(false);
    resizeStartRef.current = null;
  };

  const visibleSegments = segments.slice(
    Math.min(clearedBeforeIndex, Math.max(0, activeSegmentIndex + 1)),
    Math.max(1, activeSegmentIndex + 1)
  );

  const handleCopyAll = (mode: ClipboardMode) => {
    const formatted = formatSegmentsForClipboard(visibleSegments, mode);
    if (formatted) {
      onCopyText(
        formatted,
        mode === 'bilingual' ? 'کل متن دوزبانه' : mode === 'spanish' ? 'متن اسپانیایی' : 'ترجمه فارسی'
      );
    }
  };

  const latestSegment = visibleSegments[visibleSegments.length - 1];
  const lightSurface = isLightColor(prefs.bgColor);
  const bgRgba = hexToRgba(prefs.bgColor, prefs.opacity);

  if (hidden) {
    return (
      <button
        type="button"
        onClick={() => setHidden(false)}
        style={{ top: `${position.y}px`, left: `${position.x}px` }}
        className="absolute z-20 flex min-h-[44px] items-center gap-2 rounded-2xl border border-sky-400/40 bg-slate-950/85 px-3 py-2 text-xs font-medium text-sky-300 shadow-lg backdrop-blur-xl transition-transform hover:scale-105"
      >
        <Sparkles className="h-4 w-4" aria-hidden="true" />
        <span>نمایش پنجره شناور</span>
      </button>
    );
  }

  if (isCollapsed) {
    return (
      <div
        style={{ top: `${position.y}px`, left: `${Math.max(12, position.x)}px` }}
        className="absolute z-20 flex items-center gap-2"
      >
        <button
          type="button"
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onClick={() => {
            if (didDragRef.current) {
              didDragRef.current = false;
              return;
            }
            onToggleCollapse(false);
          }}
          aria-label="باز کردن پنجره شناور مترجم"
          style={{ backgroundColor: bgRgba }}
          className={`flex h-14 w-14 cursor-grab items-center justify-center rounded-2xl border shadow-2xl backdrop-blur-xl transition-transform active:scale-95 active:cursor-grabbing ${
            lightSurface ? 'border-slate-900/20 text-slate-900' : 'border-sky-400/50 text-sky-400'
          }`}
        >
          <span className="font-latin text-[11px] font-bold tracking-tight">
            {isPaused ? 'PAUSE' : 'live'}
          </span>
        </button>
      </div>
    );
  }

  const borderClass = lightSurface ? 'border-slate-900/15' : 'border-white/15';
  const dividerClass = lightSurface ? 'border-slate-900/10' : 'border-white/10';
  const primaryTextClass = lightSurface ? 'text-slate-900' : 'text-slate-50';
  const secondaryTextClass = lightSurface ? 'text-sky-800' : 'text-sky-200';
  const mutedTextClass = lightSurface ? 'text-slate-600' : 'text-slate-400';
  const chipBgClass = lightSurface
    ? 'bg-slate-900/10 text-slate-800 hover:bg-slate-900/20'
    : 'bg-white/10 text-slate-200 hover:bg-white/20';

  return (
    <div
      ref={overlayRef}
      data-testid="floating-overlay-window"
      style={{
        top: `${Math.max(12, Math.min(position.y, 580 - prefs.height))}px`,
        left: `${Math.max(6, Math.min(position.x, getStageWidth() - 6 - Math.min(prefs.width, getStageWidth() - 12)))}px`,
        width: `${prefs.width}px`,
        maxWidth: 'calc(100% - 12px)',
        height: `${prefs.height}px`,
        backgroundColor: bgRgba,
      }}
      className={`absolute z-20 flex flex-col rounded-2xl border shadow-2xl backdrop-blur-xl transition-shadow ${borderClass}`}
    >
      {/* Right-edge horizontal drag handle */}
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="تغییر عرض پنجره شناور"
        onPointerDown={handleRightResizePointerDown}
        onPointerMove={handleRightResizePointerMove}
        onPointerUp={handleRightResizePointerUp}
        className="absolute inset-y-10 right-0 z-30 w-2.5 touch-none cursor-ew-resize"
      />
      {/* WindowManager Drag Handle & Top Actions */}
      <div className={`flex shrink-0 items-center justify-between border-b px-3 py-1.5 ${dividerClass}`}>
        <div
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          className={`flex min-w-0 flex-1 touch-none cursor-grab items-center gap-1.5 text-xs select-none active:cursor-grabbing ${
            lightSurface ? 'text-slate-700' : 'text-slate-300'
          }`}
        >
          <GripHorizontal className="h-4 w-4 shrink-0 opacity-70" aria-hidden="true" />
          <span
            className={`shrink-0 font-semibold ${
              isPaused
                ? 'text-amber-400'
                : lightSurface
                ? 'text-sky-700'
                : 'text-sky-300'
            }`}
          >
            {isPaused ? 'متوقف' : 'live idioma'}
          </span>
          <span aria-hidden="true" className="opacity-40">·</span>
          <span className="truncate">{detectedLanguage}</span>
        </div>

        <div className="flex shrink-0 items-center gap-0.5">
          {onClearTexts && (
            <button
              type="button"
              data-testid="btn-clear-overlay-text"
              onClick={onClearTexts}
              aria-label="حذف متن‌های کادر"
              title="حذف متن‌های پنجره"
              className={`flex min-h-[34px] min-w-[34px] items-center justify-center rounded-lg transition-colors ${
                lightSurface
                  ? 'text-slate-700 hover:bg-slate-900/10'
                  : 'text-slate-300 hover:bg-white/10'
              }`}
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          )}
          <button
            type="button"
            onClick={() => setShowInlineSettings((s) => !s)}
            aria-label="تنظیمات ظاهری و سرعت پنجره"
            aria-expanded={showInlineSettings}
            title="تنظیمات رنگ، شفافیت، اندازه و سرعت"
            className={`flex min-h-[34px] min-w-[34px] items-center justify-center rounded-lg transition-colors ${
              showInlineSettings
                ? 'bg-sky-500 text-slate-950'
                : lightSurface
                ? 'text-slate-700 hover:bg-slate-900/10'
                : 'text-slate-300 hover:bg-white/10'
            }`}
          >
            <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={() => onToggleCollapse(true)}
            aria-label="تبدیل به حباب شناور"
            title="تبدیل به حباب شناور"
            className={`flex min-h-[34px] min-w-[34px] items-center justify-center rounded-lg transition-colors ${
              lightSurface ? 'text-slate-700 hover:bg-slate-900/10' : 'text-slate-300 hover:bg-white/10'
            }`}
          >
            <Minimize2 className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={() => setHidden(true)}
            aria-label="بستن موقت پنجره شناور"
            title="بستن موقت"
            className="flex min-h-[34px] min-w-[34px] items-center justify-center rounded-lg text-rose-400 transition-colors hover:bg-rose-500/20"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      </div>

      {/* Optional Inline Customization Drawer (Speed, Opacity, Color, Size) */}
      {showInlineSettings && (
        <div
          data-testid="inline-overlay-settings"
          className={`shrink-0 space-y-2.5 border-b px-3 py-2.5 text-[11px] ${dividerClass} ${
            lightSurface ? 'bg-white/60 text-slate-900' : 'bg-black/45 text-slate-200'
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <label htmlFor="inline-speed-range">سرعت روخوانی ({prefs.speechRate.toFixed(2)}x)</label>
            <input
              id="inline-speed-range"
              type="range"
              min={0.5}
              max={1.5}
              step={0.05}
              value={prefs.speechRate}
              onChange={(e) => onUpdatePrefs({ speechRate: clampSpeechRate(Number(e.target.value)) })}
              className="w-28 accent-sky-400"
            />
          </div>

          <div className="flex items-center justify-between gap-2">
            <label htmlFor="inline-opacity-range">شفافیت ({prefs.opacity}%)</label>
            <input
              id="inline-opacity-range"
              type="range"
              min={25}
              max={98}
              value={prefs.opacity}
              onChange={(e) => onUpdatePrefs({ opacity: Number(e.target.value) })}
              className="w-28 accent-sky-400"
            />
          </div>

          <div className="flex items-center justify-between gap-2">
            <span>رنگ پنجره</span>
            <div className="flex flex-wrap items-center justify-end gap-1.5">
              {OVERLAY_COLOR_PRESETS.map((preset) => (
                <button
                  key={preset.hex}
                  type="button"
                  aria-label={`رنگ ${preset.name}`}
                  onClick={() => onUpdatePrefs({ bgColor: preset.hex })}
                  style={{ backgroundColor: preset.hex }}
                  className={`h-5 w-5 rounded-full border ${
                    prefs.bgColor.toLowerCase() === preset.hex.toLowerCase()
                      ? 'border-sky-400 ring-2 ring-sky-400/50'
                      : 'border-white/30'
                  }`}
                />
              ))}
              <input
                type="color"
                aria-label="انتخاب رنگ دلخواه پنجره"
                value={prefs.bgColor}
                onChange={(e) => onUpdatePrefs({ bgColor: e.target.value })}
                className="h-5 w-6 cursor-pointer rounded border border-white/20 bg-transparent p-0"
              />
            </div>
          </div>

          <div className="flex items-center justify-between gap-2">
            <span>اندازه پنجره</span>
            <div className="flex items-center gap-1">
              {[
                { label: 'کوچک', w: 252, h: 215 },
                { label: 'متوسط', w: 312, h: 280 },
                { label: 'بزرگ', w: 338, h: 360 },
              ].map((sz) => (
                <button
                  key={sz.label}
                  type="button"
                  onClick={() => onUpdatePrefs({ width: sz.w, height: sz.h })}
                  className={`rounded-md px-2 py-0.5 text-[11px] font-medium ${
                    Math.abs(prefs.width - sz.w) < 16 ? 'bg-sky-500 text-slate-950' : chipBgClass
                  }`}
                >
                  {sz.label}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Auto-Scrolling Simultaneous Spanish + Persian Subtitle Feed */}
      <div
        ref={scrollContainerRef}
        onPointerDown={(e) => e.stopPropagation()}
        className="custom-scrollbar min-h-0 flex-1 space-y-2.5 overflow-y-auto px-3 py-2.5 select-text cursor-text"
      >
        {visibleSegments.length === 0 ? (
          <div
            data-testid="overlay-cleared-placeholder"
            className={`flex h-full min-h-[80px] items-center justify-center rounded-xl border border-dashed px-3 py-4 text-center text-xs ${dividerClass} ${mutedTextClass}`}
          >
            متن‌های پنجره پاک شد • در انتظار جمله جدید...
          </div>
        ) : (
          visibleSegments.map((seg, idx) => {
          const isCurrent = idx === visibleSegments.length - 1;
          const esKey = `overlay-es-${seg.id}`;
          const isChecked = selectedSegmentIds.includes(seg.id);

          return (
            <div
              key={seg.id}
              ref={isCurrent ? activeItemRef : null}
              className={`rounded-xl border px-3 py-2 transition-colors ${
                isChecked
                  ? lightSurface
                    ? 'border-sky-600 bg-sky-500/15'
                    : 'border-sky-400 bg-sky-500/15'
                  : isCurrent
                  ? lightSurface
                    ? 'border-sky-600/40 bg-slate-900/[0.06]'
                    : 'border-sky-400/35 bg-white/[0.06]'
                  : lightSurface
                  ? 'border-slate-900/10 bg-slate-900/[0.02] opacity-85'
                  : 'border-white/5 bg-white/[0.02] opacity-85'
              }`}
            >
              <div className={`mb-1 flex items-center justify-between text-[11px] select-none ${mutedTextClass}`}>
                <div className="flex items-center gap-1.5">
                  {onToggleSelectSegment && (
                    <input
                      type="checkbox"
                      checked={isChecked}
                      onChange={() => onToggleSelectSegment(seg.id)}
                      aria-label={`انتخاب جمله ${idx + 1}`}
                      className="h-3.5 w-3.5 cursor-pointer rounded accent-sky-500"
                    />
                  )}
                  <span className="font-mono-code tabular-nums">{seg.timestamp}</span>
                </div>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => onSpeak(seg.spanish, esKey)}
                    aria-label={`خواندن اسپانیایی جمله ${idx + 1}`}
                    className={`rounded-md px-2 py-0.5 text-[10px] font-medium transition-colors ${
                      ttsActiveKey === esKey
                        ? 'bg-sky-500 text-slate-950'
                        : lightSurface
                        ? 'bg-sky-600/15 text-sky-800 hover:bg-sky-600/25'
                        : 'bg-white/10 text-sky-300 hover:bg-white/20'
                    }`}
                  >
                    {ttsLoadingKey === esKey ? '...' : 'خواندن ES'}
                  </button>
                  <button
                    type="button"
                    onClick={() => onCopyText(`${seg.spanish}\n${seg.persian}`, `جمله ${idx + 1}`)}
                    aria-label={`کپی جمله ${idx + 1}`}
                    className={`rounded-md px-1.5 py-0.5 text-[10px] ${chipBgClass}`}
                  >
                    کپی
                  </button>
                </div>
              </div>

              <p
                dir="ltr"
                className={`font-latin text-left text-[13px] font-medium leading-relaxed select-text cursor-text ${primaryTextClass}`}
              >
                {seg.spanish}
              </p>
              <p
                dir="rtl"
                className={`mt-1 text-right text-[13px] leading-relaxed select-text cursor-text ${secondaryTextClass}`}
              >
                {seg.persian}
              </p>
            </div>
          );
          })
        )}
      </div>

      {/* Quick Actions When Text Is Highlighted Inside Overlay */}
      {selectedSnippet && (
        <div
          data-testid="overlay-selection-bar"
          className={`flex shrink-0 items-center justify-between gap-2 border-t px-3 py-1.5 text-[11px] select-none ${dividerClass} ${
            lightSurface ? 'bg-sky-500/15 text-slate-900' : 'bg-sky-500/15 text-sky-100'
          }`}
        >
          <span className="truncate font-medium">متن انتخاب‌شده</span>
          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => onSpeak(selectedSnippet, 'selection-es')}
              className="rounded-md bg-sky-500 px-2 py-0.5 text-[10px] font-semibold text-slate-950 hover:bg-sky-400"
            >
              {ttsLoadingKey === 'selection-es' ? '...' : 'خواندن ES'}
            </button>
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                onCopyText(selectedSnippet, 'متن انتخاب‌شده');
                window.getSelection()?.removeAllRanges();
                setSelectedSnippet('');
              }}
              className="rounded-md bg-white/15 px-2 py-0.5 text-[10px] font-medium hover:bg-white/25"
            >
              کپی انتخاب
            </button>
          </div>
        </div>
      )}

      {/* Bottom Floating Action Bar + Corner Resize Grip */}
      <div className={`relative shrink-0 border-t px-2.5 py-2 ${dividerClass}`}>
        <div className="grid grid-cols-4 gap-1.5 pl-6">
          <button
            type="button"
            onClick={onTogglePause}
            aria-label={isPaused ? 'ادامه ترجمه' : 'توقف ترجمه'}
            className={`flex min-h-[34px] items-center justify-center gap-1 whitespace-nowrap rounded-lg px-1.5 py-1 text-[11px] font-semibold transition-colors ${
              isPaused
                ? 'bg-amber-400 text-slate-950 hover:bg-amber-300'
                : lightSurface
                ? 'bg-slate-900/10 text-slate-800 hover:bg-slate-900/20'
                : 'bg-white/10 text-amber-300 hover:bg-white/20'
            }`}
          >
            {isPaused ? (
              <Play className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            ) : (
              <Pause className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            )}
            <span>{isPaused ? 'ادامه' : 'توقف'}</span>
          </button>

          <button
            type="button"
            onClick={() => latestSegment && onSpeak(latestSegment.spanish, 'bar-es')}
            className={`flex min-h-[34px] items-center justify-center gap-1 whitespace-nowrap rounded-lg px-1.5 py-1 text-[11px] font-medium transition-colors ${
              ttsActiveKey === 'bar-es'
                ? 'bg-sky-500 text-slate-950'
                : lightSurface
                ? 'bg-sky-600/15 text-sky-800 hover:bg-sky-600/25'
                : 'bg-white/10 text-sky-300 hover:bg-white/20'
            }`}
          >
            <Volume2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>{ttsLoadingKey === 'bar-es' ? '...' : 'تلفظ ES'}</span>
          </button>

          <button
            type="button"
            onClick={() => handleCopyAll('bilingual')}
            className={`flex min-h-[34px] items-center justify-center gap-1 whitespace-nowrap rounded-lg px-1.5 py-1 text-[11px] font-medium transition-colors ${chipBgClass}`}
          >
            {copiedLabel ? (
              <Check className="h-3.5 w-3.5 shrink-0 text-emerald-400" aria-hidden="true" />
            ) : (
              <Copy className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            )}
            <span>{copiedLabel ? 'کپی شد' : 'کپی همه'}</span>
          </button>

          <button
            type="button"
            onClick={onSaveSession}
            className={`flex min-h-[34px] items-center justify-center gap-1 whitespace-nowrap rounded-lg px-1.5 py-1 text-[11px] font-semibold transition-colors ${
              justSaved
                ? 'bg-emerald-500 text-slate-950'
                : 'bg-sky-500 text-slate-950 hover:bg-sky-400'
            }`}
          >
            {justSaved ? (
              <Check className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            ) : (
              <Bookmark className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            )}
            <span>{justSaved ? 'ذخیره شد' : 'ذخیره'}</span>
          </button>
        </div>

        {/* Drag-to-resize corner handle (bottom-left, touch-safe) */}
        <button
          type="button"
          onPointerDown={handleResizePointerDown}
          onPointerMove={handleResizePointerMove}
          onPointerUp={handleResizePointerUp}
          aria-label="تغییر اندازه پنجره شناور"
          title="بکشید تا عرض و ارتفاع پنجره تغییر کند"
          className={`absolute bottom-0.5 left-0.5 flex h-8 w-8 touch-none cursor-nesw-resize items-end justify-start rounded p-1.5 select-none ${
            lightSurface ? 'text-slate-600 hover:text-slate-900' : 'text-slate-400 hover:text-sky-300'
          }`}
        >
          <svg className="h-3.5 w-3.5" viewBox="0 0 12 12" fill="none" aria-hidden="true">
            <path d="M2 10L10 2M2 6L6 2" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
          </svg>
        </button>
      </div>
    </div>
  );
};
