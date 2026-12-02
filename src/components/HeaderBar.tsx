import React, { useState } from 'react';
import { Bookmark, Download, Layers, Mic, Smartphone } from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall';
import type { AppTab } from '../types/translator';

interface HeaderBarProps {
  activeTab: AppTab;
  onTabChange: (tab: AppTab) => void;
  savedCount: number;
}

const NAV_ITEMS: Array<{ id: AppTab; label: string; shortLabel: string; icon: React.ComponentType<{ className?: string }> }> = [
  { id: 'overlay', label: 'پنجره شناور', shortLabel: 'شناور', icon: Layers },
  { id: 'capture', label: 'ضبط و ترجمه', shortLabel: 'ضبط زنده', icon: Mic },
  { id: 'archive', label: 'ذخیره‌شده‌ها', shortLabel: 'آرشیو', icon: Bookmark },
  { id: 'android', label: 'سورس APK', shortLabel: 'اندروید', icon: Smartphone },
];

export const HeaderBar: React.FC<HeaderBarProps> = ({ activeTab, onTabChange, savedCount }) => {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showInstallHelp, setShowInstallHelp] = useState(false);

  const handlePrimaryAction = async () => {
    if (isInstallable) {
      await install();
      return;
    }
    if (isIOS) {
      setShowInstallHelp(true);
      return;
    }
    onTabChange('android');
  };

  return (
    <>
      <header className="sticky top-0 z-30 border-b border-white/10 bg-[#090B10]/90 backdrop-blur-md">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-8 px-4 py-2 sm:px-6 md:py-3">
          {/* Zone 1: Single-line Brand Wordmark */}
          <button
            type="button"
            dir="ltr"
            onClick={() => onTabChange('overlay')}
            className="font-latin shrink-0 whitespace-nowrap text-lg font-bold tracking-tight text-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-400"
          >
            live idioma
          </button>

          {/* Zone 2: 4 single-line Navigation Links (Desktop) */}
          <nav aria-label="ناوبری اصلی" className="hidden items-center gap-6 md:flex">
            {NAV_ITEMS.map((item) => {
              const isActive = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => onTabChange(item.id)}
                  className={`relative shrink-0 whitespace-nowrap py-1.5 text-sm font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-sky-400 ${
                    isActive ? 'text-sky-400' : 'text-slate-300 hover:text-white'
                  }`}
                >
                  {item.label}
                  {item.id === 'archive' ? ` (${savedCount})` : ''}
                  {isActive && (
                    <span className="absolute inset-x-0 -bottom-[13px] h-0.5 bg-sky-400" aria-hidden="true" />
                  )}
                </button>
              );
            })}
          </nav>

          {/* Zone 3: Single Primary Action */}
          <div className="shrink-0">
            {!isInstalled ? (
              <button
                type="button"
                onClick={handlePrimaryAction}
                className="flex min-h-[40px] shrink-0 items-center gap-2 whitespace-nowrap rounded-xl bg-sky-500 px-4 py-2 text-xs font-semibold text-slate-950 transition-colors hover:bg-sky-400 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-300 sm:text-sm"
              >
                <Download className="h-4 w-4" aria-hidden="true" />
                <span>{isInstallable ? 'نصب اپلیکیشن' : 'نصب روی گوشی'}</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => onTabChange('capture')}
                className="flex min-h-[40px] shrink-0 items-center gap-2 whitespace-nowrap rounded-xl bg-sky-500 px-4 py-2 text-xs font-semibold text-slate-950 transition-colors hover:bg-sky-400 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-300 sm:text-sm"
              >
                <Mic className="h-4 w-4" aria-hidden="true" />
                <span>ترجمه زنده</span>
              </button>
            )}
          </div>
        </div>
      </header>

      {/* Mobile Bottom Thumb-Zone Navigation (<= 15% viewport height, >= 44px hitboxes) */}
      <nav
        aria-label="منوی پایین موبایل"
        className="fixed inset-x-0 bottom-0 z-40 border-t border-white/10 bg-[#090B10]/95 backdrop-blur-md md:hidden"
      >
        <div className="grid h-14 grid-cols-4 items-center">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const isActive = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onTabChange(item.id)}
                className={`flex min-h-[44px] flex-col items-center justify-center gap-1 text-[11px] font-medium transition-colors ${
                  isActive ? 'text-sky-400' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <Icon className="h-5 w-5" aria-hidden="true" />
                <span className="whitespace-nowrap">
                  {item.shortLabel}
                  {item.id === 'archive' ? ` (${savedCount})` : ''}
                </span>
              </button>
            );
          })}
        </div>
      </nav>

      {/* iOS Safari Install Guide Modal */}
      {showInstallHelp && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-labelledby="ios-install-title"
        >
          <div className="w-full max-w-sm rounded-2xl border border-white/10 bg-[#131924] p-6 shadow-2xl">
            <h2 id="ios-install-title" className="text-base font-bold text-slate-50">
              نصب روی گوشی
            </h2>
            <p className="mt-3 text-sm leading-relaxed text-slate-300">
              برای نصب نسخه وب‌اپ روی صفحه اصلی گوشی، دکمه اشتراک‌گذاری (Share) مرورگر را بزنید و گزینه{' '}
              <strong className="text-sky-400">Add to Home Screen</strong> را انتخاب کنید. برای نصب نسخه بومی با
              پنجره شناور روی اینستاگرام، تب <strong className="text-sky-400">سورس APK</strong> را باز کنید.
            </p>
            <button
              type="button"
              onClick={() => setShowInstallHelp(false)}
              className="mt-5 min-h-[44px] w-full rounded-xl bg-sky-500 px-4 py-2.5 text-sm font-semibold text-slate-950 hover:bg-sky-400"
            >
              متوجه شدم
            </button>
          </div>
        </div>
      )}
    </>
  );
};
