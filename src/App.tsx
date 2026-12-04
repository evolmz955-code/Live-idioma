/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useEffect, useState } from 'react';
import { AndroidApkBuilderView } from './components/AndroidApkBuilderView';
import { HeaderBar } from './components/HeaderBar';
import { LiveCaptureStudio } from './components/LiveCaptureStudio';
import { SavedArchiveView } from './components/SavedArchiveView';
import { ScrollingReelsStage } from './components/ScrollingReelsStage';
import { INITIAL_SAVED_ARCHIVE } from './data/sampleReels';
import { useAudioTTS } from './hooks/useAudioTTS';
import type { AppTab, SavedTranscript, SourcePlatform, TranscriptSegment } from './types/translator';
import { DEFAULT_OVERLAY_PREFS, type OverlayPreferences } from './utils/overlayStyleUtils';
import { createSavedEntry } from './utils/transcriptUtils';

const STORAGE_KEY = 'floatinglingua_saved_transcripts_v1';
const PREFS_STORAGE_KEY = 'floatinglingua_prefs_v1';

export default function App() {
  const [activeTab, setActiveTab] = useState<AppTab>('overlay');
  const [savedItems, setSavedItems] = useState<SavedTranscript[]>(() => {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as SavedTranscript[];
        if (Array.isArray(parsed) && parsed.length > 0) {
          return parsed;
        }
      }
    } catch {
      // Fallback to initial seed items
    }
    return INITIAL_SAVED_ARCHIVE;
  });

  const [overlayPrefs, setOverlayPrefs] = useState<OverlayPreferences>(() => {
    try {
      const raw = localStorage.getItem(PREFS_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<OverlayPreferences>;
        return { ...DEFAULT_OVERLAY_PREFS, ...parsed };
      }
    } catch {
      // Fallback to defaults
    }
    return DEFAULT_OVERLAY_PREFS;
  });

  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [isOnline, setIsOnline] = useState(
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );

  const tts = useAudioTTS(overlayPrefs.speechRate);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(savedItems));
    } catch {
      // Ignore storage quota errors cleanly
    }
  }, [savedItems]);

  useEffect(() => {
    try {
      localStorage.setItem(PREFS_STORAGE_KEY, JSON.stringify(overlayPrefs));
    } catch {
      // Ignore storage quota errors cleanly
    }
  }, [overlayPrefs]);

  useEffect(() => {
    const onOnline = () => setIsOnline(true);
    const onOffline = () => setIsOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  const showToast = (msg: string) => {
    setToastMessage(msg);
    window.setTimeout(() => {
      setToastMessage((prev) => (prev === msg ? null : prev));
    }, 2400);
  };

  useEffect(() => {
    if (tts.error) {
      showToast(tts.error);
    }
  }, [tts.error]);

  const handleUpdatePrefs = (patch: Partial<OverlayPreferences>) => {
    setOverlayPrefs((prev) => ({ ...prev, ...patch }));
  };

  const handleSaveTranscript = (params: {
    title: string;
    sourceApp: SourcePlatform;
    detectedLanguage: string;
    segments: TranscriptSegment[];
  }) => {
    const entry = createSavedEntry(params);
    setSavedItems((prev) => [entry, ...prev]);
    showToast(`«${entry.title}» در آرشیو برنامه ذخیره شد`);
  };

  const handleDeleteSaved = (id: string) => {
    setSavedItems((prev) => prev.filter((item) => item.id !== id));
    showToast('مورد انتخاب‌شده از آرشیو حذف شد');
  };

  return (
    <div className="min-h-screen bg-[#090B10] text-slate-100">
      <HeaderBar
        activeTab={activeTab}
        onTabChange={setActiveTab}
        savedCount={savedItems.length}
      />

      <main>
        {activeTab === 'overlay' && (
          <ScrollingReelsStage
            prefs={overlayPrefs}
            onUpdatePrefs={handleUpdatePrefs}
            onSaveTranscript={handleSaveTranscript}
            onCopyNotification={showToast}
            ttsLoadingKey={tts.loadingKey}
            ttsActiveKey={tts.activeKey}
            ttsError={tts.error}
            onSpeak={tts.speak}
            recentSaved={savedItems}
            onGoToCapture={() => setActiveTab('capture')}
            onGoToAndroid={() => setActiveTab('android')}
          />
        )}

        {activeTab === 'capture' && (
          <LiveCaptureStudio
            speechRate={overlayPrefs.speechRate}
            onChangeSpeechRate={(rate) => handleUpdatePrefs({ speechRate: rate })}
            onSaveTranscript={handleSaveTranscript}
            onCopyNotification={showToast}
            ttsLoadingKey={tts.loadingKey}
            ttsActiveKey={tts.activeKey}
            onSpeak={tts.speak}
          />
        )}

        {activeTab === 'archive' && (
          <SavedArchiveView
            items={savedItems}
            speechRate={overlayPrefs.speechRate}
            onChangeSpeechRate={(rate) => handleUpdatePrefs({ speechRate: rate })}
            onDelete={handleDeleteSaved}
            onCopyNotification={showToast}
            ttsLoadingKey={tts.loadingKey}
            ttsActiveKey={tts.activeKey}
            ttsPausedKey={tts.pausedKey}
            onSpeak={tts.speak}
            onTogglePauseTts={tts.togglePause}
          />
        )}

        {activeTab === 'android' && (
          <AndroidApkBuilderView onCopyNotification={showToast} />
        )}
      </main>

      {!isOnline && (
        <div
          role="status"
          className="fixed bottom-20 left-4 z-50 rounded-xl bg-amber-500 px-3.5 py-2 text-xs font-semibold text-slate-950 shadow-lg md:bottom-4"
        >
          حالت آفلاین — آرشیو ذخیره‌شده همچنان در دسترس است
        </div>
      )}

      {toastMessage && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-20 right-4 z-50 rounded-xl border border-sky-400/30 bg-[#131924] px-4 py-2.5 text-xs font-medium text-sky-200 shadow-2xl md:bottom-5"
        >
          {toastMessage}
        </div>
      )}
    </div>
  );
}
