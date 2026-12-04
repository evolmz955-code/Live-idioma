import { useCallback, useEffect, useRef, useState } from 'react';
import { clampSpeechRate } from '../utils/overlayStyleUtils';

export interface TtsState {
  activeKey: string | null;
  pausedKey: string | null;
  loadingKey: string | null;
  error: string | null;
}

interface CachedAudioClip {
  objectUrl: string;
}

function base64ToObjectUrl(base64: string, mimeType: string): string {
  const binaryString = atob(base64);
  const len = binaryString.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binaryString.charCodeAt(i);
  }
  const blob = new Blob([bytes], { type: mimeType });
  return URL.createObjectURL(blob);
}

export function useAudioTTS(speechRate: number = 0.85) {
  const [state, setState] = useState<TtsState>({
    activeKey: null,
    pausedKey: null,
    loadingKey: null,
    error: null,
  });

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);
  const cacheRef = useRef<Map<string, CachedAudioClip>>(new Map());
  const rateRef = useRef<number>(clampSpeechRate(speechRate));
  const activeKeyRef = useRef<string | null>(null);
  const pausedKeyRef = useRef<string | null>(null);

  useEffect(() => {
    const safeRate = clampSpeechRate(speechRate);
    rateRef.current = safeRate;
    if (audioRef.current) {
      audioRef.current.playbackRate = safeRate;
      audioRef.current.preservesPitch = true;
    }
  }, [speechRate]);

  const stop = useCallback(() => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
    if (audioRef.current) {
      const prev = audioRef.current;
      audioRef.current = null;
      prev.onloadedmetadata = null;
      prev.onended = null;
      prev.onerror = null;
      prev.pause();
      prev.src = '';
    }
    activeKeyRef.current = null;
    pausedKeyRef.current = null;
    setState({ activeKey: null, pausedKey: null, loadingKey: null, error: null });
  }, []);

  const togglePause = useCallback((targetKey?: string) => {
    const active = activeKeyRef.current;
    const audio = audioRef.current;
    if (!active || !audio || (targetKey && active !== targetKey)) return;

    if (pausedKeyRef.current === active) {
      pausedKeyRef.current = null;
      setState((prev) => ({ ...prev, pausedKey: null }));
      void audio.play().catch(() => {});
    } else {
      audio.pause();
      pausedKeyRef.current = active;
      setState((prev) => ({ ...prev, pausedKey: active }));
    }
  }, []);

  useEffect(() => {
    const cache = cacheRef.current;
    return () => {
      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
      }
      if (audioRef.current) {
        const prev = audioRef.current;
        audioRef.current = null;
        prev.onloadedmetadata = null;
        prev.onended = null;
        prev.onerror = null;
        prev.pause();
        prev.src = '';
      }
      for (const clip of cache.values()) {
        URL.revokeObjectURL(clip.objectUrl);
      }
      cache.clear();
    };
  }, []);

  const speak = useCallback(
    async (text: string, key: string) => {
      const normalized = text.trim();
      if (!normalized) return;

      if (activeKeyRef.current === key) {
        if (pausedKeyRef.current === key) {
          togglePause(key);
        } else {
          stop();
        }
        return;
      }

      stop();
      setState({ activeKey: null, pausedKey: null, loadingKey: key, error: null });

      const controller = new AbortController();
      abortControllerRef.current = controller;
      const timeoutId = window.setTimeout(() => controller.abort(), 9000);

      try {
        let clip = cacheRef.current.get(normalized);

        if (!clip) {
          const res = await fetch('/api/tts', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ text: normalized }),
            signal: controller.signal,
          });

          if (!res.ok) {
            const payload = (await res.json().catch(() => ({}))) as { error?: string };
            throw new Error(payload.error || 'خطا در سرویس روخوانی اسپانیایی');
          }

          const data = (await res.json()) as { audioBase64?: string; mimeType?: string };
          if (!data.audioBase64) {
            throw new Error('داده صوتی دریافت نشد.');
          }

          const objectUrl = base64ToObjectUrl(data.audioBase64, data.mimeType || 'audio/mpeg');
          clip = { objectUrl };

          if (cacheRef.current.size > 100) {
            const firstKey = cacheRef.current.keys().next().value;
            if (firstKey) {
              const old = cacheRef.current.get(firstKey);
              if (old) URL.revokeObjectURL(old.objectUrl);
              cacheRef.current.delete(firstKey);
            }
          }
          cacheRef.current.set(normalized, clip);
        }

        window.clearTimeout(timeoutId);
        if (controller.signal.aborted) return;

        const audio = new Audio(clip.objectUrl);
        audio.preload = 'auto';
        audio.playbackRate = rateRef.current;
        audio.preservesPitch = true;
        audioRef.current = audio;

        audio.onloadedmetadata = () => {
          if (audioRef.current !== audio) return;
          audio.playbackRate = rateRef.current;
          audio.preservesPitch = true;
        };
        audio.onended = () => {
          if (audioRef.current !== audio) return;
          activeKeyRef.current = null;
          pausedKeyRef.current = null;
          setState({ activeKey: null, pausedKey: null, loadingKey: null, error: null });
        };
        audio.onerror = () => {
          if (audioRef.current !== audio) return;
          activeKeyRef.current = null;
          pausedKeyRef.current = null;
          setState({ activeKey: null, pausedKey: null, loadingKey: null, error: 'خطا در پخش صدا' });
        };

        activeKeyRef.current = key;
        pausedKeyRef.current = null;
        setState({ activeKey: key, pausedKey: null, loadingKey: null, error: null });
        await audio.play();
      } catch (err: unknown) {
        window.clearTimeout(timeoutId);
        if (err instanceof DOMException && err.name === 'AbortError') {
          setState((prev) =>
            prev.loadingKey === key
              ? { activeKey: null, pausedKey: null, loadingKey: null, error: null }
              : prev
          );
          return;
        }
        const msg = err instanceof Error ? err.message : 'خطا در سرویس روخوانی اسپانیایی';
        activeKeyRef.current = null;
        pausedKeyRef.current = null;
        setState({ activeKey: null, pausedKey: null, loadingKey: null, error: msg });
      }
    },
    [stop, togglePause]
  );

  return {
    ...state,
    speak,
    togglePause,
    stop,
  };
}
