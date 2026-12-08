// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import { check, type Update } from '@tauri-apps/plugin-updater';
import { relaunch } from '@tauri-apps/plugin-process';
import { checkLatestRelease } from '@/lib/update';
import { openExternal } from '@/lib/external';
import { AboutSettingsTab } from './AboutSettingsTab';

/*
 * Hakkında sekmesinin canlı davranışı: sürüm/yollar, gerçek updater akışı
 * (denetle → indir/kur → yeniden başlat), GitHub yedeği ve varsayılana dön.
 * GUI açılamadığında bu adımların kanıtı bu testtir.
 * Repo deseni: happy-dom + createRoot (@testing-library yok).
 */

vi.mock('@tauri-apps/api/app', () => ({ getVersion: vi.fn(async () => '2.0.0') }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/plugin-updater', () => ({ check: vi.fn() }));
vi.mock('@tauri-apps/plugin-process', () => ({
  relaunch: vi.fn(async () => undefined),
}));
vi.mock('@/lib/update', () => ({ checkLatestRelease: vi.fn() }));
vi.mock('@/lib/external', () => ({ openExternal: vi.fn(async () => undefined) }));
vi.mock('@/lib/health', () => ({ getHealth: vi.fn(async () => null) }));
vi.mock('@/lib/clipboard', () => ({
  writeClipboardText: vi.fn(async () => ({ ok: true })),
}));

type FakeUpdate = {
  version: string;
  currentVersion: string;
  body: string;
  date: string;
  downloadAndInstall: ReturnType<typeof vi.fn>;
};

const makeUpdate = (overrides: Partial<FakeUpdate> = {}): FakeUpdate => ({
  version: '2.1.0',
  currentVersion: '2.0.0',
  body: 'Yenilikler',
  date: '2026-12-08T00:00:00Z',
  downloadAndInstall: vi.fn(async () => undefined),
  ...overrides,
});

const checkMock = vi.mocked(check);
const relaunchMock = vi.mocked(relaunch);
const releaseMock = vi.mocked(checkLatestRelease);
const openMock = vi.mocked(openExternal);
const invokeMock = vi.mocked(invoke);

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
    checkMock.mockReset();
    releaseMock.mockReset();
    openMock.mockReset();
    relaunchMock.mockClear();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it('sürümü ve dört yolu gösterir', async () => {
    checkMock.mockResolvedValue(null);
    await mount();
    expect(output()).toContain('2.0.0');
    expect(output()).toContain('C:\\veri\\jointvault.db');
    expect(output()).toContain('C:\\veri\\backups');
    expect(output()).toContain('C:\\indirilenler');
  });

  it('güncel sürümde "güncel" durumunu gösterir', async () => {
    checkMock.mockResolvedValue(null);
    await mount();

    await act(async () => button('Güncellemeyi denetle').click());
    await flush();

    expect(output()).toContain('Güncel görünüyorsun');
  });

  it('yeni sürümü indirir, ilerlemeyi gösterir ve yeniden başlatır', async () => {
    let finishDownload: (() => void) | undefined;
    const update = makeUpdate({
      downloadAndInstall: vi.fn(async (onEvent: (event: unknown) => void) => {
        onEvent({ event: 'Started', data: { contentLength: 2048 } });
        onEvent({ event: 'Progress', data: { chunkLength: 1024 } });
        await new Promise<void>((resolve) => {
          finishDownload = resolve;
        });
      }),
    });
    checkMock.mockResolvedValue(update as unknown as Update);
    await mount();

    await act(async () => button('Güncellemeyi denetle').click());
    await flush();

    expect(output()).toContain('Yeni sürüm var');
    expect(output()).toContain('2.1.0');
    expect(output()).toContain('Yenilikler');

    await act(async () => button('İndir ve kur').click());
    await flush();

    expect(output()).toContain('İndiriliyor');
    expect(output()).toContain('%50');
    expect(output()).toContain('1 KB / 2 KB');

    await act(async () => finishDownload?.());
    await flush();

    expect(output()).toContain('Yeniden başlat');
    await act(async () => button('Yeniden başlat').click());
    await flush();
    expect(relaunchMock).toHaveBeenCalledTimes(1);
  });

  it('updater hatasında GitHub yayınına düşer ve bağlantıyı açar', async () => {
    checkMock.mockRejectedValue('updater manifesti yok');
    releaseMock.mockResolvedValue({
      tag: 'v2.1.0',
      url: 'https://github.com/serhattomak/joint/releases/tag/v2.1.0',
      notes: 'Notlar',
      publishedAt: '2026-12-01T00:00:00Z',
    });
    await mount();

    await act(async () => button('Güncellemeyi denetle').click());
    await flush();

    expect(output()).toContain('Otomatik güncelleme paketi bulunamadı');
    expect(output()).toContain('v2.1.0');
    expect(output()).toContain('Notlar');

    await act(async () => button('Sürüm notlarını GitHub').click());
    expect(openMock).toHaveBeenCalledWith(
      'https://github.com/serhattomak/joint/releases/tag/v2.1.0',
    );
  });

  it('updater ve GitHub API hatasında "kontrol edilemedi" ve "Yeniden dene" gösterir', async () => {
    checkMock.mockRejectedValue('ağ yok');
    releaseMock.mockRejectedValue('API yok');
    await mount();

    await act(async () => button('Güncellemeyi denetle').click());
    await flush();

    expect(output()).toContain('Sürüm kontrol edilemedi');
    expect(button('Yeniden dene')).toBeTruthy();

    await act(async () => button('Yeniden dene').click());
    await flush();
    expect(checkMock).toHaveBeenCalledTimes(2);
  });

  it('indirme hatasında yeniden denemeye götürür', async () => {
    const update = makeUpdate({
      downloadAndInstall: vi.fn(async () => {
        throw 'imza doğrulanamadı';
      }),
    });
    checkMock.mockResolvedValue(update as unknown as Update);
    await mount();

    await act(async () => button('Güncellemeyi denetle').click());
    await flush();
    await act(async () => button('İndir ve kur').click());
    await flush();

    expect(output()).toContain('Güncelleme indirilemedi');
    await act(async () => button('Yeniden dene').click());
    await flush();
    expect(checkMock).toHaveBeenCalledTimes(2);
  });

  it('varsayılana dön onay ister', async () => {
    checkMock.mockResolvedValue(null);
    await mount();

    await act(async () => button('Sıfırla').click());
    await flush();

    expect(document.body.textContent).toContain('Tercihler sıfırlansın mı?');
    expect(document.body.textContent).toContain('Arşiv, veritabanı, yedekler');
  });
});
