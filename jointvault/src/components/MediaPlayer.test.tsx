// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MediaPlayer } from './MediaPlayer';

vi.mock('@tauri-apps/api/core', () => ({
  convertFileSrc: (path: string) => path,
  invoke: vi.fn(async () => {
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

beforeEach(async () => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root.render(<MediaPlayer src="C:\\v\\klip.mp4" itemId="i-1" />);
  });
  await flush();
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
