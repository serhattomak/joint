import { useEffect, useRef } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';

export type GifFormat = 'gif' | 'webm';

// Rust renames job_id → jobId in the payload (serde rename); percent is 0–100.
export interface GifProgressEvent {
  jobId: string;
  percent: number;
  phase?: string;
}

export interface GifOptions {
  format: GifFormat;
  from: number;
  to: number;
  width: number;
  fps: number;
}

export interface GifResult {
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
// Mirrors startSilence/startMerge: never throws, maps the reject into the return.
export async function startGif(
  inputPath: string,
  outputPath: string,
  opts: GifOptions,
  jobId = crypto.randomUUID(),
): Promise<GifResult> {
  try {
    await invoke('make_gif', {
      payload: {
        input_path: inputPath,
        output_path: outputPath,
        job_id: jobId,
        format: opts.format,
        from: String(opts.from),
        to: String(opts.to),
        width: opts.width,
        fps: opts.fps,
      },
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
            : 'GIF/WebM üretimi başarısız.',
    };
  }
}

// Single 'gif-progress' subscription; unlistens on unmount.
export function useGifProgress(onEvent: (e: GifProgressEvent) => void): void {
  const ref = useRef(onEvent);
  ref.current = onEvent;
  useEffect(() => {
    let live = true;
    let unlisten: (() => void) | null = null;
    void listen<GifProgressEvent>('gif-progress', (event) => {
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
