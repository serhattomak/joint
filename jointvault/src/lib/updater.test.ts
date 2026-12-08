import { describe, expect, it, vi } from 'vitest';
import type { DownloadEvent, Update } from '@tauri-apps/plugin-updater';
import { relaunch } from '@tauri-apps/plugin-process';
import { downloadPercent, formatBytes, installUpdate, restartApp } from './updater';

vi.mock('@tauri-apps/plugin-updater', () => ({ check: vi.fn() }));
vi.mock('@tauri-apps/plugin-process', () => ({ relaunch: vi.fn(async () => undefined) }));

const relaunchMock = vi.mocked(relaunch);

function fakeUpdate(
  run: (onEvent: (event: DownloadEvent) => void) => Promise<void>,
): Update {
  return { downloadAndInstall: vi.fn(run) } as unknown as Update;
}

describe('formatBytes', () => {
  it('bayt, KB ve MB değerlerini Türkçe ondalıkla yazar', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(1023)).toBe('1023 B');
    expect(formatBytes(1024)).toBe('1 KB');
    expect(formatBytes(1536)).toBe('1,5 KB');
    expect(formatBytes(10 * 1024 * 1024)).toBe('10 MB');
  });

  it('geçersiz veya negatif değeri sıfır sayar', () => {
    expect(formatBytes(Number.NaN)).toBe('0 B');
    expect(formatBytes(-5)).toBe('0 B');
  });
});

describe('downloadPercent', () => {
  it('bilinmeyen toplamda yüzde üretmez', () => {
    expect(downloadPercent(10, null)).toBeNull();
    expect(downloadPercent(10, 0)).toBeNull();
  });

  it('yüzdeyi yuvarlar ve 0-100 aralığına sığdırır', () => {
    expect(downloadPercent(0, 100)).toBe(0);
    expect(downloadPercent(50, 100)).toBe(50);
    expect(downloadPercent(1, 3)).toBe(33);
    expect(downloadPercent(150, 100)).toBe(100);
  });
});

describe('installUpdate', () => {
  it('Started/Progress/Finished olaylarını tek ilerlemeye birleştirir', async () => {
    const events: Array<{ downloaded: number; total: number | null; percent: number | null }> = [];
    const downloadAndInstall = vi.fn(async (onEvent: (event: DownloadEvent) => void) => {
      onEvent({ event: 'Started', data: { contentLength: 2048 } });
      onEvent({ event: 'Progress', data: { chunkLength: 1024 } });
      onEvent({ event: 'Finished' });
    });
    const update = { downloadAndInstall } as unknown as Update;

    await installUpdate(update, (progress) => events.push(progress));

    expect(downloadAndInstall).toHaveBeenCalledTimes(1);
    expect(events.at(-1)).toEqual({ downloaded: 1024, total: 2048, percent: 50 });
    expect(events.at(0)).toEqual({ downloaded: 0, total: 2048, percent: 0 });
  });

  it('toplam boyut yoksa biriktirir, yüzdeyi null bırakır', async () => {
    const events: Array<{ downloaded: number; total: number | null; percent: number | null }> = [];
    const update = fakeUpdate(async (onEvent) => {
      onEvent({ event: 'Started', data: {} });
      onEvent({ event: 'Progress', data: { chunkLength: 300 } });
      onEvent({ event: 'Finished' });
    });

    await installUpdate(update, (progress) => events.push(progress));

    expect(events.at(-1)).toEqual({ downloaded: 300, total: null, percent: null });
  });
});

describe('restartApp', () => {
  it('process eklentisinin relaunch çağrısına gider', async () => {
    relaunchMock.mockClear();
    await restartApp();
    expect(relaunchMock).toHaveBeenCalledTimes(1);
  });
});
