import React, { useState } from 'react';
import { Check, Copy, Download, FileCode2, Layers, ShieldCheck } from 'lucide-react';
import JSZip from 'jszip';
import { ANDROID_PROJECT_FILES } from '../data/androidProjectFiles';
import { copyTextToClipboard } from '../utils/clipboardUtils';

interface AndroidApkBuilderViewProps {
  onCopyNotification: (message: string) => void;
}

export const AndroidApkBuilderView: React.FC<AndroidApkBuilderViewProps> = ({
  onCopyNotification,
}) => {
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [downloading, setDownloading] = useState(false);
  const [copiedFile, setCopiedFile] = useState(false);

  const activeFile = ANDROID_PROJECT_FILES[selectedIndex];

  const handleCopyFile = async () => {
    const ok = await copyTextToClipboard(activeFile.content);
    if (ok) {
      setCopiedFile(true);
      onCopyNotification(`کد فایل ${activeFile.label} کپی شد`);
      window.setTimeout(() => setCopiedFile(false), 1800);
    } else {
      onCopyNotification('دسترسی به کلیپ‌بورد مسدود شد');
    }
  };

  const handleDownloadZip = async () => {
    setDownloading(true);
    try {
      const zip = new JSZip();
      for (const file of ANDROID_PROJECT_FILES) {
        zip.file(file.path, file.content);
      }
      zip.file(
        'README.md',
        [
          '# live idioma Android (Foreground Service + WindowManager)',
          '',
          '## روش اول: ساخت APK در Android Studio',
          '1. پوشه استخراج‌شده را در Android Studio (Ladybug یا جدیدتر) باز کنید.',
          '2. کلید GEMINI_API_KEY خود را در فایل app/build.gradle.kts جایگزین کنید.',
          '3. از منوی Build گزینه Build Bundle(s) / APK(s) -> Build APK(s) را بزنید.',
          '4. فایل app-debug.apk را روی گوشی نصب کرده و مجوز Display Over Other Apps و ضبط صدا را بدهید.',
          '',
          '## روش دوم: ساخت خودکار APK بدون نصب Android Studio (GitHub Actions)',
          '1. این پوشه را در یک مخزن جدید GitHub آپلود کنید.',
          '2. به تب Actions بروید؛ ورک‌فلو .github/workflows/build-apk.yml به‌صورت خودکار فایل app-debug.apk را می‌سازد و برای دانلود آماده می‌کند.',
        ].join('\n')
      );

      const blob = await zip.generateAsync({ type: 'blob' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'live-idioma-Android-Kotlin.zip';
      a.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1500);
      onCopyNotification('پروژه کامل اندروید استودیو دانلود شد');
    } finally {
      setDownloading(false);
    }
  };

  return (
    <section className="mx-auto max-w-7xl px-4 py-6 pb-24 sm:px-6 lg:py-8 lg:pb-12">
      {/* Top Architecture Summary */}
      <div className="rounded-2xl border border-white/10 bg-[#131924] p-6">
        <div className="flex flex-col justify-between gap-4 lg:flex-row lg:items-center">
          <div>
            <h1 className="text-2xl font-bold text-slate-50">
              سرویس پس‌زمینه (Foreground Service) + پنجره شناور WindowManager برای APK اندروید
            </h1>
            <p className="mt-2 max-w-3xl text-sm leading-7 text-slate-300">
              در مرورگر به صورت مستقیم نمی‌توان فایل باینری APK خروجی گرفت؛ بنابراین تمام کدهای بومی Kotlin برای{' '}
              <span className="font-mono-code text-sky-300">FloatingTranslatorService</span>، مجوز{' '}
              <span className="font-mono-code text-sky-300">TYPE_APPLICATION_OVERLAY</span>، ضبط صدای داخلی
              اینستاگرام و یوتیوب (<span className="font-mono-code text-sky-300">MediaProjection</span>) و روخوانی
              اسپانیایی آماده شده است تا یک‌جا دانلود و در Android Studio یا GitHub Actions به APK تبدیل کنید.
            </p>
          </div>

          <button
            type="button"
            onClick={handleDownloadZip}
            disabled={downloading}
            className="flex min-h-[48px] shrink-0 items-center justify-center gap-2 rounded-xl bg-sky-500 px-5 py-3 text-sm font-semibold text-slate-950 transition-colors hover:bg-sky-400 disabled:opacity-50"
          >
            <Download className="h-4 w-4" aria-hidden="true" />
            <span>{downloading ? 'در حال آماده‌سازی...' : 'دانلود پروژه اندروید (ZIP)'}</span>
          </button>
        </div>

        {/* 3 Key Architectural Pillars */}
        <div className="mt-6 grid grid-cols-1 gap-4 md:grid-cols-3">
          <div className="rounded-xl border border-white/10 bg-[#090B10]/70 p-4">
            <div className="flex items-center gap-2 text-sm font-semibold text-sky-300">
              <Layers className="h-4 w-4" aria-hidden="true" />
              <span>۱. WindowManager روی همه اپ‌ها</span>
            </div>
            <p className="mt-2 text-xs leading-6 text-slate-300">
              استفاده از <span className="font-mono-code">TYPE_APPLICATION_OVERLAY</span> و{' '}
              <span className="font-mono-code">FLAG_NOT_FOCUSABLE</span> باعث می‌شود کاربر همزمان در اینستاگرام یا
              یوتیوب اسکرول کند و پنجره شناور را با لمس جابه‌جا یا به حباب جمع کند.
            </p>
          </div>

          <div className="rounded-xl border border-white/10 bg-[#090B10]/70 p-4">
            <div className="flex items-center gap-2 text-sm font-semibold text-amber-300">
              <ShieldCheck className="h-4 w-4" aria-hidden="true" />
              <span>۲. Foreground Service ضد بسته شدن</span>
            </div>
            <p className="mt-2 text-xs leading-6 text-slate-300">
              سرویس با نوع <span className="font-mono-code">mediaProjection</span> و نوتیفیکیشن دائمی اجرا می‌شود تا
              سیستم‌عامل اندروید هنگام جابه‌جایی بین اپلیکیشن‌ها آن را متوقف نکند.
            </p>
          </div>

          <div className="rounded-xl border border-white/10 bg-[#090B10]/70 p-4">
            <div className="flex items-center gap-2 text-sm font-semibold text-emerald-300">
              <FileCode2 className="h-4 w-4" aria-hidden="true" />
              <span>۳. صدا به اسپانیایی و فارسی + TTS</span>
            </div>
            <p className="mt-2 text-xs leading-6 text-slate-300">
              با <span className="font-mono-code">AudioPlaybackCaptureConfiguration</span> صدای داخلی ویدیو در
              قطعات ۱.۵ ثانیه‌ای به Gemini ارسال و همزمان کپی، ذخیره و روخوانی می‌شود.
            </p>
          </div>
        </div>
      </div>

      {/* Interactive Kotlin & XML Source Inspector */}
      <div className="mt-6 grid grid-cols-1 gap-6 lg:grid-cols-12">
        <div className="space-y-2 lg:col-span-4">
          <h2 className="mb-3 text-sm font-semibold text-slate-200">فایل‌های پروژه اندروید (Kotlin / XML)</h2>
          {ANDROID_PROJECT_FILES.map((file, idx) => {
            const isSelected = idx === selectedIndex;
            return (
              <button
                key={file.path}
                type="button"
                aria-label={file.label}
                onClick={() => setSelectedIndex(idx)}
                className={`w-full rounded-xl border p-3.5 text-right transition-colors ${
                  isSelected
                    ? 'border-sky-400/50 bg-[#131924] text-slate-50'
                    : 'border-white/10 bg-[#131924]/50 text-slate-300 hover:bg-[#131924]'
                }`}
              >
                <p dir="ltr" className="font-mono-code truncate text-left text-xs font-semibold text-sky-300">
                  {file.label}
                </p>
                <p className="mt-1 text-xs leading-5 text-slate-400">{file.description}</p>
              </button>
            );
          })}
        </div>

        <div className="flex flex-col overflow-hidden rounded-2xl border border-white/10 bg-[#0D1117] lg:col-span-8">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/10 bg-[#131924] px-4 py-3">
            <span dir="ltr" className="font-mono-code truncate text-xs text-slate-200">
              {activeFile.path}
            </span>
            <button
              type="button"
              onClick={handleCopyFile}
              className="flex min-h-[36px] items-center gap-1.5 rounded-lg bg-white/10 px-3 py-1.5 text-xs font-medium text-slate-100 hover:bg-white/20"
            >
              {copiedFile ? (
                <Check className="h-3.5 w-3.5 text-emerald-400" aria-hidden="true" />
              ) : (
                <Copy className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              <span>{copiedFile ? 'کپی شد' : 'کپی کد'}</span>
            </button>
          </div>

          <pre
            dir="ltr"
            className="custom-scrollbar max-h-[560px] overflow-auto p-4 text-left font-mono-code text-xs leading-6 text-slate-200"
          >
            <code>{activeFile.content}</code>
          </pre>
        </div>
      </div>
    </section>
  );
};
