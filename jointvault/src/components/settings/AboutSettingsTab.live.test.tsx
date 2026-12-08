// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import { checkLatestRelease } from '@/lib/update';
import { openExternal } from '@/lib/external';
import { AboutSettingsTab } from './AboutSettingsTab';

/*
 * Hakkında sekmesinin canlı davranışı: sürüm/yollar, güncelleme durumları ve
 * varsayılana dön onayı. GUI açılamadığında bu adımların kanıtı bu testtir.
 * Repo deseni: happy-dom + createRoot (@testing-library yok).
 */

vi.mock('@tauri-apps/api/app', () => ({ getVersion: vi.fn(async () => '1.5.0') }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
vi.mock('@/lib/update', () => ({ checkLatestRelease: vi.fn() }));
vi.mock('@/lib/external', () => ({ openExternal: vi.fn(async () => undefined) }));
vi.mock('@/lib/health', () => ({ getHealth: vi.fn(async () => null) }));
vi.mock('@/lib/clipboard', () => ({
  writeClipboardText: vi.fn(async () => ({ ok: true })),
}));

const invokeMock = vi.mocked(invoke);
const releaseMock = vi.mocked(checkLatestRelease);
const openMock = vi.mocked(openExternal);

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
    root.render(<AboutSettingsTab />);
  });
  await flush();
};

const button = (name: string): HTMLButtonElement => {
  const found = [...container.querySelectorAll('button')].find((item) =>
    (item.textContent ?? '').includes(name),
  );
  if (!found) throw new Error(`düğme yok: ${name}`);
  return found;
};

const output = (): string => container.textContent ?? '';

describe('Hakkında sekmesi canlı davranış', () => {
  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    invokeMock.mockReset();
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === 'app_data_path') return 'C:\\veri';
      if (cmd === 'database_path') return 'C:\\veri\\jointvault.db';
      if (cmd === 'backups_path') return 'C:\\veri\\backups';
      if (cmd === 'get_download_dir') return 'C:\\indirilenler';
      return null;
    });
    releaseMock.mockReset();
    openMock.mockReset();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it('sürümü ve dört yolu gösterir', async () => {
    await mount();
    expect(output()).toContain('1.5.0');
    expect(output()).toContain('C:\\veri\\jointvault.db');
    expect(output()).toContain('C:\\veri\\backups');
    expect(output()).toContain('C:\\indirilenler');
  });

  it('yeni sürümde notları gösterir ve GitHub bağlantısını açar', async () => {
    releaseMock.mockResolvedValue({
      tag: 'v1.6.0',
      url: 'https://github.com/serhattomak/joint/releases/tag/v1.6.0',
      notes: 'Yenilikler',
      publishedAt: '2026-12-01T00:00:00Z',
    });
    await mount();

    await act(async () => button('Güncellemeyi denetle').click());
    await flush();

    expect(output()).toContain('Yeni sürüm var');
    expect(output()).toContain('v1.6.0');
    expect(output()).toContain('Yenilikler');
    expect(output()).toContain('otomatik kurulum');

    await act(async () => button('Sürüm notlarını GitHub').click());
    expect(openMock).toHaveBeenCalledWith(
      'https://github.com/serhattomak/joint/releases/tag/v1.6.0',
    );
  });

  it('ağ hatasında "kontrol edilemedi" ve "Yeniden dene" gösterir', async () => {
    releaseMock.mockRejectedValue("GitHub'a ulaşılamadı");
    await mount();

    await act(async () => button('Güncellemeyi denetle').click());
    await flush();

    expect(output()).toContain('Sürüm kontrol edilemedi');
    expect(button('Yeniden dene')).toBeTruthy();
  });

  it('varsayılana dön onay ister', async () => {
    await mount();

    await act(async () => button('Sıfırla').click());
    await flush();

    expect(document.body.textContent).toContain('Tercihler sıfırlansın mı?');
    expect(document.body.textContent).toContain('Arşiv, veritabanı, yedekler');
  });
});
