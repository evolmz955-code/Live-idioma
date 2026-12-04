import React, { useEffect, useRef, useState } from 'react';
import {
  Bookmark,
  Check,
  Copy,
  FileAudio,
  Loader2,
  Mic,
  MonitorSpeaker,
  Pause,
  Play,
  Square,
  Volume2,
} from 'lucide-react';
import type { SourcePlatform, TranscriptSegment } from '../types/translator';
import { copyTextToClipboard } from '../utils/clipboardUtils';
import { formatSegmentsForClipboard } from '../utils/transcriptUtils';

interface LiveCaptureStudioProps {
  speechRate: number;
  onChangeSpeechRate: (rate: number) => void;
  onSaveTranscript: (params: {
    title: string;
    sourceApp: SourcePlatform;
    detectedLanguage: string;
    segments: TranscriptSegment[];
  }) => void;
  onCopyNotification: (message: string) => void;
  ttsLoadingKey: string | null;
  ttsActiveKey: string | null;
  onSpeak: (text: string, key: string) => void;
}

export const LiveCaptureStudio: React.FC<LiveCaptureStudioProps> = ({
  speechRate,
  onChangeSpeechRate,
  onSaveTranscript,
  onCopyNotification,
  ttsLoadingKey,
  ttsActiveKey,
  onSpeak,
}) => {
  const [title, setTitle] = useState('ویدیوی ضبط‌شده جدید');
  const [sourceApp, setSourceApp] = useState<SourcePlatform>('Instagram');
  const [isRecording, setIsRecording] = useState(false);
  const [isTranslationPaused, setIsTranslationPaused] = useState(false);
  const [recordingMode, setRecordingMode] = useState<'mic' | 'tab' | null>(null);
  const [isProcessing, setIsProcessing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [detectedLanguage, setDetectedLanguage] = useState<string>('در انتظار صوت');
  const [segments, setSegments] = useState<TranscriptSegment[]>([]);
  const [selectedSegmentIds, setSelectedSegmentIds] = useState<string[]>([]);
  const [savedFlag, setSavedFlag] = useState(false);

  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const processRequestIdRef = useRef(0);

  const selectedSegments = segments.filter((s) => selectedSegmentIds.includes(s.id));

  const toggleSelectSegment = (segId: string) => {
    setSelectedSegmentIds((prev) =>
      prev.includes(segId) ? prev.filter((id) => id !== segId) : [...prev, segId]
    );
  };

  useEffect(() => {
    return () => {
      if (recorderRef.current && recorderRef.current.state !== 'inactive') {
        recorderRef.current.onstop = null;
        recorderRef.current.stop();
      }
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => t.stop());
        streamRef.current = null;
      }
    };
  }, []);

  const blobToBase64 = (blob: Blob): Promise<string> =>
    new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => resolve(String(reader.result || ''));
      reader.onerror = reject;
      reader.readAsDataURL(blob);
    });

  const processAudioBlob = async (blob: Blob, hint: string) => {
    if (blob.size === 0) {
      setError('فایل صوتی خالی است. لطفاً کمی طولانی‌تر ضبط کنید.');
      return;
    }
    const requestId = ++processRequestIdRef.current;
    setIsProcessing(true);
    setError(null);
    setSavedFlag(false);
    try {
      const base64 = await blobToBase64(blob);
      const res = await fetch('/api/transcribe-translate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          audioBase64: base64,
          mimeType: blob.type || 'audio/webm',
          sourceHint: hint,
        }),
      });

      const data = (await res.json()) as {
        detectedLanguage?: string;
        segments?: TranscriptSegment[];
        error?: string;
      };

      if (processRequestIdRef.current !== requestId) return;

      if (!res.ok) {
        throw new Error(data.error || 'خطا در ترجمه و تبدیل گفتار');
      }

      setDetectedLanguage(data.detectedLanguage || 'نامشخص');
      setSegments(data.segments ?? []);
      setSelectedSegmentIds([]);
      if (!data.segments || data.segments.length === 0) {
        setError('گفتار واضحی در این بخش صوتی تشخیص داده نشد. دوباره امتحان کنید.');
      }
    } catch (err: unknown) {
      if (processRequestIdRef.current !== requestId) return;
      setError(err instanceof Error ? err.message : 'خطا در برقراری ارتباط با سرور ترجمه');
    } finally {
      if (processRequestIdRef.current === requestId) {
        setIsProcessing(false);
      }
    }
  };

  const stopRecording = () => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => {
        t.onended = null;
        t.stop();
      });
      streamRef.current = null;
    }
    if (recorderRef.current && recorderRef.current.state !== 'inactive') {
      try {
        if (recorderRef.current.state === 'paused') {
          recorderRef.current.requestData();
        }
      } catch {
        // Ignore if browser does not require flush
      }
      recorderRef.current.stop();
    }
    setIsRecording(false);
    setIsTranslationPaused(false);
    setRecordingMode(null);
  };

  const toggleTranslationPause = () => {
    const nextPaused = !isTranslationPaused;
    setIsTranslationPaused(nextPaused);
    if (recorderRef.current) {
      if (nextPaused && recorderRef.current.state === 'recording') {
        recorderRef.current.pause();
      } else if (!nextPaused && recorderRef.current.state === 'paused') {
        recorderRef.current.resume();
      }
    }
  };

  const startMicCapture = async () => {
    setError(null);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
      chunksRef.current = [];
      const recorder = new MediaRecorder(stream);
      recorderRef.current = recorder;

      stream.getAudioTracks().forEach((track) => {
        track.onended = () => stopRecording();
      });

      recorder.ondataavailable = (e) => {
        if (e.data.size > 0) chunksRef.current.push(e.data);
      };
      recorder.onstop = async () => {
        setIsRecording(false);
        setIsTranslationPaused(false);
        setRecordingMode(null);
        const blob = new Blob(chunksRef.current, { type: recorder.mimeType || 'audio/webm' });
        await processAudioBlob(blob, `Recorded from ${sourceApp} via microphone`);
      };

      recorder.start();
      setIsRecording(true);
      setRecordingMode('mic');
    } catch {
      setError('دسترسی به میکروفون داده نشد یا مرورگر اجازه ضبط را نداد.');
    }
  };

  const startTabAudioCapture = async () => {
    setError(null);
    try {
      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: true,
        audio: true,
      });
      const audioTracks = stream.getAudioTracks();
      if (audioTracks.length === 0) {
        stream.getTracks().forEach((t) => t.stop());
        setError('در پنجره اشتراک‌گذاری، گزینه «Share tab audio» را فعال کنید تا صدای ویدیو ضبط شود.');
        return;
      }

      const audioOnlyStream = new MediaStream(audioTracks);
      streamRef.current = stream;
      chunksRef.current = [];
      const recorder = new MediaRecorder(audioOnlyStream);
      recorderRef.current = recorder;

      audioTracks.forEach((track) => {
        track.onended = () => stopRecording();
      });

      recorder.ondataavailable = (e) => {
        if (e.data.size > 0) chunksRef.current.push(e.data);
      };
      recorder.onstop = async () => {
        if (streamRef.current) {
          streamRef.current.getTracks().forEach((t) => {
            t.onended = null;
            t.stop();
          });
          streamRef.current = null;
        }
        setIsRecording(false);
        setIsTranslationPaused(false);
        setRecordingMode(null);
        const blob = new Blob(chunksRef.current, { type: recorder.mimeType || 'audio/webm' });
        await processAudioBlob(blob, 'Captured from browser tab audio');
      };

      recorder.start();
      setIsRecording(true);
      setRecordingMode('tab');
    } catch {
      setError('ضبط صدای تب یا صفحه نمایش لغو شد یا در این دستگاه پشتیبانی نمی‌شود.');
    }
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (file.size > 18 * 1024 * 1024) {
      setError('حجم فایل باید کمتر از ۱۸ مگابایت باشد.');
      return;
    }
    setTitle(file.name.replace(/\.[^/.]+$/, ''));
    setSourceApp('Upload');
    await processAudioBlob(file, `Uploaded media file: ${file.name}`);
  };

  const handleCopyAll = async () => {
    const formatted = formatSegmentsForClipboard(segments, 'bilingual');
    if (!formatted) return;
    const ok = await copyTextToClipboard(formatted);
    onCopyNotification(ok ? 'متن دوزبانه در کلیپ‌بورد کپی شد' : 'دسترسی به کلیپ‌بورد مسدود شد');
  };

  const handleSave = () => {
    if (segments.length === 0) return;
    onSaveTranscript({
      title,
      sourceApp,
      detectedLanguage,
      segments,
    });
    setSavedFlag(true);
    window.setTimeout(() => setSavedFlag(false), 2000);
  };

  return (
    <section className="mx-auto max-w-5xl px-4 py-6 pb-24 sm:px-6 lg:py-8 lg:pb-12">
      <div className="mb-6">
        <h1 className="text-2xl font-bold text-slate-50">ضبط زنده و ترجمه واقعی ویدیو و صدا</h1>
        <p className="mt-2 text-sm text-slate-300">
          صدای ویدیوی اینستاگرام، یوتیوب یا فایل ویدیویی خود را ضبط یا آپلود کنید تا هوش مصنوعی زبان آن را تشخیص دهد و
          همزمان به اسپانیایی و فارسی بنویسد.
        </p>
      </div>

      {/* Capture Controls */}
      <div className="rounded-2xl border border-white/10 bg-[#131924] p-5">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor="capture-title" className="mb-1.5 block text-xs font-medium text-slate-300">
              عنوان یادداشت برای ذخیره
            </label>
            <input
              id="capture-title"
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              className="min-h-[44px] w-full rounded-xl border border-white/10 bg-[#090B10] px-3.5 text-sm text-slate-100 focus:border-sky-400 focus:outline-none"
              placeholder="مثلاً: ریلز آموزش آشپزی"
            />
          </div>

          <div>
            <label htmlFor="capture-source" className="mb-1.5 block text-xs font-medium text-slate-300">
              منبع ویدیو
            </label>
            <select
              id="capture-source"
              value={sourceApp}
              onChange={(e) => setSourceApp(e.target.value as SourcePlatform)}
              className="min-h-[44px] w-full rounded-xl border border-white/10 bg-[#090B10] px-3.5 text-sm text-slate-100 focus:border-sky-400 focus:outline-none"
            >
              <option value="Instagram">Instagram Reels</option>
              <option value="YouTube">YouTube / Shorts</option>
              <option value="Mic">میکروفون / محیط</option>
              <option value="Upload">فایل آپلودی</option>
            </select>
          </div>
        </div>

        <div className="mt-5 grid grid-cols-1 gap-3 sm:grid-cols-3">
          {!isRecording ? (
            <>
              <button
                type="button"
                onClick={startMicCapture}
                disabled={isProcessing}
                className="flex min-h-[48px] items-center justify-center gap-2 rounded-xl bg-sky-500 px-4 py-3 text-sm font-semibold text-slate-950 transition-colors hover:bg-sky-400 disabled:opacity-50"
              >
                <Mic className="h-4 w-4" aria-hidden="true" />
                <span>ضبط با میکروفون</span>
              </button>

              <button
                type="button"
                onClick={startTabAudioCapture}
                disabled={isProcessing}
                className="flex min-h-[48px] items-center justify-center gap-2 rounded-xl border border-white/15 bg-white/5 px-4 py-3 text-sm font-medium text-slate-100 transition-colors hover:bg-white/10 disabled:opacity-50"
              >
                <MonitorSpeaker className="h-4 w-4 text-sky-400" aria-hidden="true" />
                <span>ضبط صدای تب یوتیوب</span>
              </button>

              <label
                className={`flex min-h-[48px] items-center justify-center gap-2 rounded-xl border border-white/15 bg-white/5 px-4 py-3 text-sm font-medium text-slate-100 transition-colors ${
                  isProcessing ? 'pointer-events-none opacity-50' : 'cursor-pointer hover:bg-white/10'
                }`}
              >
                <FileAudio className="h-4 w-4 text-amber-400" aria-hidden="true" />
                <span>آپلود ویدیو یا صوت</span>
                <input
                  type="file"
                  accept="audio/*,video/*"
                  disabled={isProcessing}
                  onChange={handleFileUpload}
                  className="sr-only"
                />
              </label>
            </>
          ) : (
            <>
              <button
                type="button"
                onClick={toggleTranslationPause}
                className={`flex min-h-[48px] items-center justify-center gap-2 rounded-xl px-5 py-3 text-sm font-semibold transition-colors ${
                  isTranslationPaused
                    ? 'bg-emerald-500 text-slate-950 hover:bg-emerald-400'
                    : 'bg-amber-400 text-slate-950 hover:bg-amber-300'
                }`}
              >
                {isTranslationPaused ? (
                  <Play className="h-4 w-4 fill-current" aria-hidden="true" />
                ) : (
                  <Pause className="h-4 w-4 fill-current" aria-hidden="true" />
                )}
                <span>{isTranslationPaused ? 'ادامه ترجمه' : 'توقف موقت (Pause)'}</span>
              </button>

              <button
                type="button"
                onClick={stopRecording}
                className="flex min-h-[48px] items-center justify-center gap-2 rounded-xl bg-rose-500 px-5 py-3 text-sm font-semibold text-white transition-colors hover:bg-rose-400 sm:col-span-2"
              >
                <Square className="h-4 w-4 fill-current" aria-hidden="true" />
                <span>
                  پایان ضبط ({recordingMode === 'tab' ? 'صدای تب' : 'میکروفون'}) و ترجمه به اسپانیایی + فارسی
                </span>
              </button>
            </>
          )}
        </div>

        {error && (
          <p role="alert" className="mt-4 rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-xs text-rose-200">
            {error}
          </p>
        )}
      </div>

      {/* Output Floating-Style Results Card */}
      <div className="mt-6 rounded-2xl border border-white/15 bg-[#090B10]/90 p-5 shadow-2xl backdrop-blur-xl">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/10 pb-3.5">
          <div className="text-sm font-semibold text-slate-100">
            خروجی دوزبانه · <span className="text-sky-400">زبان تشخیص‌داده‌شده: {detectedLanguage}</span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-2 rounded-xl border border-white/10 bg-white/5 px-3 py-1.5 text-xs text-slate-200">
              <span>سرعت صدا:</span>
              <select
                aria-label="سرعت روخوانی در ضبط زنده"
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

            {segments.length > 0 && (
              <>
                <button
                  type="button"
                  onClick={handleCopyAll}
                  className="flex min-h-[40px] items-center gap-1.5 rounded-xl bg-white/10 px-3 py-2 text-xs font-medium text-slate-100 hover:bg-white/15"
                >
                  <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>کپی همه</span>
                </button>
                <button
                  type="button"
                  onClick={handleSave}
                  className={`flex min-h-[40px] items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold ${
                    savedFlag ? 'bg-emerald-500 text-slate-950' : 'bg-sky-500 text-slate-950 hover:bg-sky-400'
                  }`}
                >
                  {savedFlag ? <Check className="h-3.5 w-3.5" /> : <Bookmark className="h-3.5 w-3.5" />}
                  <span>{savedFlag ? 'ذخیره شد' : 'ذخیره در آرشیو'}</span>
                </button>
              </>
            )}
          </div>
        </div>

        {isProcessing ? (
          <div className="flex flex-col items-center justify-center py-14 text-center">
            <Loader2 className="h-8 w-8 animate-spin text-sky-400" aria-hidden="true" />
            <p className="mt-3 text-sm font-medium text-slate-200">
              در حال تحلیل گفتار، تبدیل به اسپانیایی و ترجمه به فارسی...
            </p>
          </div>
        ) : segments.length === 0 ? (
          <div className="py-12 text-center text-sm text-slate-400">
            هنوز صوتی پردازش نشده است. یکی از دکمه‌های بالا را برای ضبط یا آپلود ویدیو انتخاب کنید.
          </div>
        ) : (
          <div className="mt-4 space-y-3">
            {selectedSegments.length > 0 && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-sky-400/35 bg-sky-500/10 px-3.5 py-2.5 text-xs">
                <span className="font-semibold text-sky-200">
                  {selectedSegments.length} جمله انتخاب شده
                </span>
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() =>
                      onSpeak(selectedSegments.map((s) => s.spanish).join(' '), 'cap-selected-es')
                    }
                    className="rounded-lg bg-sky-500 px-2.5 py-1 text-xs font-semibold text-slate-950 hover:bg-sky-400"
                  >
                    {ttsLoadingKey === 'cap-selected-es' ? '...' : 'خواندن ES'}
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      const ok = await copyTextToClipboard(
                        formatSegmentsForClipboard(selectedSegments, 'bilingual')
                      );
                      onCopyNotification(
                        ok ? `${selectedSegments.length} جمله کپی شد` : 'دسترسی به کلیپ‌بورد مسدود شد'
                      );
                    }}
                    className="rounded-lg bg-white/10 px-2.5 py-1 text-xs text-slate-100 hover:bg-white/20"
                  >
                    کپی انتخاب‌شده‌ها
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      onSaveTranscript({
                        title: `${title} (برگزیده)`,
                        sourceApp,
                        detectedLanguage,
                        segments: selectedSegments,
                      })
                    }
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

            {segments.map((seg, idx) => {
              const isSelected = selectedSegmentIds.includes(seg.id);
              return (
                <div
                  key={seg.id}
                  className={`rounded-xl border p-4 transition-colors ${
                    isSelected ? 'border-sky-400 bg-sky-500/15' : 'border-white/10 bg-white/[0.04]'
                  }`}
                >
                  <div className="mb-2 flex items-center justify-between text-xs text-slate-400 select-none">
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
                        onClick={() => onSpeak(seg.spanish, `cap-es-${seg.id}`)}
                        className={`flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs ${
                          ttsActiveKey === `cap-es-${seg.id}`
                            ? 'bg-sky-500 text-slate-950'
                            : 'bg-white/10 text-sky-300 hover:bg-white/20'
                        }`}
                      >
                        <Volume2 className="h-3.5 w-3.5" />
                        <span>{ttsLoadingKey === `cap-es-${seg.id}` ? '...' : 'خواندن ES'}</span>
                      </button>
                      <button
                        type="button"
                        onClick={async () => {
                          const ok = await copyTextToClipboard(`${seg.spanish}\n${seg.persian}`);
                          onCopyNotification(ok ? `جمله ${idx + 1} کپی شد` : 'دسترسی به کلیپ‌بورد مسدود شد');
                        }}
                        className="rounded-lg bg-white/10 px-2.5 py-1 text-xs text-slate-200 hover:bg-white/20"
                      >
                        کپی
                      </button>
                    </div>
                  </div>
                  <p dir="ltr" className="font-latin text-left text-sm font-medium text-slate-50 select-text cursor-text">
                    {seg.spanish}
                  </p>
                  <p dir="rtl" className="mt-1.5 text-right text-sm text-sky-200 select-text cursor-text">
                    {seg.persian}
                  </p>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
};
