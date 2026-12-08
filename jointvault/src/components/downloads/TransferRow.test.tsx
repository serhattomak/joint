// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DownloadJob } from '@/lib/db/client';
import type { Item } from '@/lib/db/types';
import { TransferRow, type TransferRowActions } from './TransferRow';
import type { TurboTransfer, VaultTransfer } from './model';

const job: DownloadJob = {
  id: 'job-1',
  url: 'https://example.com/a.zip',
  filename: 'a.zip',
  destination_path: 'C:/İndirilenler/a.zip',
  file_size: 2048,
  downloaded_size: 2048,
  status: 'completed',
  category: 'archive',
  threads: 8,
  speed_bps: 0,
  eta_secs: 0,
  error_message: null,
  created_at: '2026-01-01T10:00:00.000Z',
  updated_at: '2026-01-01T10:00:00.000Z',
};

const row: TurboTransfer = {
  kind: 'turbo',
  job,
  key: 't:job-1',
  id: job.id,
  title: 'Örnek arşiv dosyası',
  source: job.url,
  sourceLabel: null,
  engine: 'Turbo',
  detail: '8 kanal',
  status: 'done',
  progress: 100,
  size: job.file_size,
  downloaded: job.downloaded_size,
  speed: 0,
  eta: 0,
  speedText: null,
  etaText: null,
  path: job.destination_path,
  convertedPath: null,
  createdAt: job.created_at,
  platform: 'other',
  category: 'archive',
  error: null,
};

const item: Item = {
  id: 'i-1',
  url: 'https://example.com/video',
  title: 'Arşiv videosu',
  note: null,
  platform: 'youtube',
  thumbnail: null,
  favorite: false,
  collection_id: null,
  user_id: null,
  local_path: null,
  download_status: 'active',
  download_error: null,
  converted_path: null,
  deleted_at: null,
  created_at: '2026-01-01T10:00:00.000Z',
  updated_at: '2026-01-01T10:00:00.000Z',
};

const vaultRow: VaultTransfer = {
  kind: 'vault',
  item,
  key: 'v:i-1',
  id: item.id,
  title: item.title ?? item.url,
  source: item.url,
  sourceLabel: null,
  engine: 'yt-dlp',
  detail: 'Video',
  status: 'active',
  progress: 42,
  size: 0,
  downloaded: 0,
  speed: 0,
  eta: 0,
  speedText: null,
  etaText: null,
  path: null,
  convertedPath: null,
  createdAt: item.created_at,
  platform: 'YouTube',
  category: 'video',
  error: null,
};

const noop = (): void => undefined;
const actions: TransferRowActions = {
  toggleSelected: noop,
  toggleExpanded: noop,
  pause: noop,
  resume: noop,
  pauseVault: noop,
  resumeVault: noop,
  retryVault: noop,
  copyText: noop,
  open: noop,
  reveal: noop,
  requestDelete: noop,
  installComponent: noop,
};

let root: ReturnType<typeof createRoot> | null = null;
let container: HTMLDivElement | null = null;

afterEach(() => {
  if (root) {
    act(() => root?.unmount());
    root = null;
  }
  container?.remove();
  container = null;
});

/** Düğmeyi gerçek DOM tıklamasıyla çalıştırır (repo deseni: testing-library yok). */
async function clickByLabel(html: React.ReactElement, label: string): Promise<void> {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root?.render(html);
  });
  const button = container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
  expect(button, `"${label}" düğmesi yok`).not.toBeNull();
  await act(async () => {
    button?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
}

const renderRow = (overrides: Partial<TransferRowActions> = {}) => (
  <TransferRow
    row={{ ...vaultRow }}
    selected={false}
    expanded={false}
    downloadDir={null}
    chunks={[]}
    actions={{ ...actions, ...overrides }}
  />
);

describe('TransferRow', () => {
  it('tamamlanan işi ad, boyut ve durumla render eder', () => {
    const html = renderToStaticMarkup(
      <TransferRow
        row={row}
        selected={false}
        expanded={false}
        downloadDir="C:/İndirilenler"
        chunks={[]}
        actions={actions}
      />,
    );
    expect(html).toContain('Örnek arşiv dosyası');
    expect(html).toContain('2 KB');
    expect(html).toContain('Aç');
  });

  it('telefon kaynaklı satırda cihaz etiketini gösterir', () => {
    const html = renderToStaticMarkup(
      <TransferRow
        row={{ ...row, sourceLabel: 'Telefon · Test Telefonu' }}
        selected={false}
        expanded={false}
        downloadDir={null}
        chunks={[]}
        actions={actions}
      />,
    );
    expect(html).toContain('Telefon · Test Telefonu');
  });

  it('aktif işte yüzde ve duraklat eylemini gösterir', () => {
    const html = renderToStaticMarkup(
      <TransferRow
        row={{ ...row, status: 'active', progress: 42 }}
        selected={false}
        expanded={false}
        downloadDir={null}
        chunks={[{ id: 0, percent: 42 }]}
        actions={actions}
      />,
    );
    expect(html).toContain('%42');
    expect(html).toContain('Duraklat');
  });

  it('aktif yt-dlp işinde Duraklat düğmesi pauseVault çağırır', async () => {
    const pauseVault = vi.fn();
    await clickByLabel(renderRow({ pauseVault }), 'Duraklat');
    expect(pauseVault).toHaveBeenCalledWith(vaultRow.item);
  });

  it('duraklatılmış yt-dlp işinde Devam düğmesi resumeVault çağırır', async () => {
    const resumeVault = vi.fn();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => {
      root?.render(
        <TransferRow
          row={{ ...vaultRow, status: 'paused' }}
          selected={false}
          expanded={false}
          downloadDir={null}
          chunks={[]}
          actions={{ ...actions, resumeVault }}
        />,
      );
    });
    const button = container.querySelector<HTMLButtonElement>('button[aria-label="Devam"]');
    expect(button, '"Devam" düğmesi yok').not.toBeNull();
    await act(async () => {
      button?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(resumeVault).toHaveBeenCalledWith(vaultRow.item);
  });
});
