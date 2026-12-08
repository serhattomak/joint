import { useEffect, useRef } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';

// Rust renames job_id → jobId in the payload (serde rename); percent is 0–100.
export interface MergeProgressEvent {
  jobId: string;
  percent: number;
  phase?: string;
}

export interface MergeResult {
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
// Mirrors startConvert: never throws, maps the reject into the return.
export async function startMerge(
  inputPaths: string[],
  outputPath: string,
  jobId = crypto.randomUUID(),
): Promise<MergeResult> {
  try {
    await invoke('merge_media', {
      payload: { input_paths: inputPaths, output_path: outputPath, job_id: jobId },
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
            : 'Birleştirme başarısız.',
    };
  }
}

// Single 'merge-progress' subscription; unlistens on unmount.
export function useMergeProgress(onEvent: (e: MergeProgressEvent) => void): void {
  const ref = useRef(onEvent);
  ref.current = onEvent;
  useEffect(() => {
    let live = true;
    let unlisten: (() => void) | null = null;
    void listen<MergeProgressEvent>('merge-progress', (event) => {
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
