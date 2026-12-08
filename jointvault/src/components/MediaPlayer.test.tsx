// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MediaPlayer } from './MediaPlayer';

const subtitleMock = vi.hoisted(() => ({ srt: null as string | null }));

vi.mock('@tauri-apps/api/core', () => ({
  convertFileSrc: (path: string) => path,
  invoke: vi.fn(async () => {
    if (subtitleMock.srt) return subtitleMock.srt;
    throw new Error('altyazı yok');
  }),
}));

vi.mock('@/lib/open-target', () => ({
  useOpenTarget: () => ({ open: () => undefined, reveal: () => undefined }),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

const flush = async (): Promise<void> => {
  for (let i = 0; i < 6; i += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
};

const mount = async (): Promise<void> => {
  await act(async () => {
    root.render(<MediaPlayer src="C:\\v\\klip.mp4" itemId="i-1" />);
  });
  await flush();
};

const remount = async (): Promise<void> => {
  act(() => root.unmount());
  container.remove();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await mount();
};

beforeEach(async () => {
  subtitleMock.srt = null;
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await mount();
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  document.body.innerHTML = '';
});

describe('MediaPlayer klavye yardımı', () => {
  it('altyazı yokken altyazı kontrolü çizmez', () => {
    expect(document.body.querySelector('[aria-label="Altyazı: Türkçe"]')).toBeNull();
  });

  it('? ile kısayol diyaloğunu açar ve mevcut kısayolları listeler', async () => {
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: '?' }));
    });
    await flush();

    const text = document.body.textContent ?? '';
    expect(text).toContain('Klavye Kısayolları');
    expect(text).toContain('Boşluk / K');
    expect(text).toContain('Sessize al');
    expect(text).toContain('Tam ekran');
    expect(text).toContain('Kısayolları aç');
  });

  it('Esc diyaloğu kapatır', async () => {
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: '?' }));
    });
    await flush();

    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    await flush();

    expect(document.body.textContent ?? '').not.toContain('Klavye Kısayolları');
  });
});

describe('MediaPlayer altyazı izi', () => {
  it('SRT varsa Türkçe track ve aç/kapat kontrolü çizer', async () => {
    subtitleMock.srt = '1\n00:00:01,000 --> 00:00:02,000\nMerhaba\n';
    await remount();

    const track = document.body.querySelector('track');
    expect(track).not.toBeNull();
    expect(track?.getAttribute('kind')).toBe('subtitles');
    expect(track?.getAttribute('srclang')).toBe('tr');
    expect(track?.getAttribute('label')).toBe('Türkçe');
    expect(track?.getAttribute('src')?.startsWith('blob:')).toBe(true);

    const button = document.body.querySelector<HTMLButtonElement>('[aria-label="Altyazı: Türkçe"]');
    expect(button).not.toBeNull();
    expect(button?.getAttribute('aria-pressed')).toBe('false');
    await act(async () => {
      button?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(button?.getAttribute('aria-pressed')).toBe('true');
  });

  it('SRT metni cue içermiyorsa kontrol çizmez', async () => {
    subtitleMock.srt = 'boş dosya';
    await remount();
    expect(document.body.querySelector('[aria-label="Altyazı: Türkçe"]')).toBeNull();
  });
});
