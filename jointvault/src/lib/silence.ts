import { useEffect, useRef } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';

export type SilencePreset = 'strict' | 'normal' | 'loose';

// Rust renames job_id → jobId in the payload (serde rename); percent is 0–100.
export interface SilenceProgressEvent {
  jobId: string;
  percent: number;
  phase?: string;
}

export interface SilenceResult {
  jobId: string;
  ok: boolean;
  cancelled: boolean;
  error?: string;
}

const CANCELLED_MARKER = 'IPTAL';

function isCancelled(error: unknown): boolean {
  if (typeof error === 'string') return error.trim() === CANCELLED_MARKER;
  if (error instanceof Error) return error.message.trim() === CANCELLED_MARKER;
  return false;
}

// Frontend owns jobId (crypto.randomUUID), Rust echoes it in progress events.
// Mirrors startMerge/startConvert: never throws, maps the reject into the return.
export async function startSilence(
  inputPath: string,
  outputPath: string,
  preset: SilencePreset,
  preview: boolean,
  jobId = crypto.randomUUID(),
): Promise<SilenceResult> {
  try {
    await invoke('trim_silence', {
      payload: { input_path: inputPath, output_path: outputPath, job_id: jobId, preset, preview },
    });
    return { jobId, ok: true, cancelled: false };
  } catch (e) {
    const cancelled = isCancelled(e);
    return {
      jobId,
      ok: false,
      cancelled,
      error: cancelled
        ? undefined
        : typeof e === 'string'
          ? e
          : e instanceof Error
            ? e.message
            : 'Sessizlik kırpma başarısız.',
    };
  }
}

// Single 'silence-progress' subscription; unlistens on unmount.
export function useSilenceProgress(onEvent: (e: SilenceProgressEvent) => void): void {
  const ref = useRef(onEvent);
  ref.current = onEvent;
  useEffect(() => {
    let live = true;
    let unlisten: (() => void) | null = null;
    void listen<SilenceProgressEvent>('silence-progress', (event) => {
      ref.current(event.payload);
    }).then((u) => {
      if (live) unlisten = u;
      else u();
    });
    return () => {
      live = false;
      unlisten?.();
    };
  }, []);
}
