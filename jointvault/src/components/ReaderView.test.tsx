// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import { NoticeProvider } from '@/components/ui/notice';
import type { Item, ItemArticle } from '@/lib/db/types';
import { ReaderView } from './ReaderView';

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(async () => 'C:\\cikti\\makale.md'),
}));
vi.mock('@/lib/scraper', () => ({
  parseArticleImages: () => [],
  parseArticleVideos: () => [],
  cacheArticleImages: vi.fn(async () => undefined),
}));
vi.mock('@/lib/external', () => ({ openExternal: vi.fn(async () => undefined) }));
vi.mock('@/lib/clipboard', () => ({
  writeClipboardText: vi.fn(async () => ({ ok: true })),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const item: Item = {
  id: 'i-1',
  url: 'https://ornek.com/yazi',
  title: 'Makale',
  note: 'eski not',
  platform: 'other',
  thumbnail: null,
  favorite: false,
  collection_id: null,
  user_id: null,
  local_path: null,
  download_status: 'none',
  download_error: null,
  converted_path: null,
  deleted_at: null,
  created_at: '2026-12-01T10:00:00.000Z',
  updated_at: '2026-12-01T10:00:00.000Z',
};

const article: ItemArticle = {
  item_id: 'i-1',
  title: 'Makale Başlığı',
  content_text: 'Seçilecek gövde metni.',
  content_markdown: 'Seçilecek gövde metni.',
  author: null,
  published_at: '2026-12-01T10:00:00.000Z',
  reading_time_mins: 1,
  lead_image: null,
  images_json: '[]',
  videos_json: '[]',
  site_name: 'Örnek',
  scraped_at: '2026-12-01T10:00:00.000Z',
};

let container: HTMLDivElement;
let root: Root;
const addToNote = vi.fn(async () => undefined);
const invokeMock = vi.mocked(invoke);

const flush = async (): Promise<void> => {
  for (let i = 0; i < 6; i += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
};

const findButton = (label: string): HTMLButtonElement => {
  const found = [...container.querySelectorAll('button')].find((button) =>
    (button.textContent ?? '').includes(label),
  );
  if (!found) throw new Error(`düğme yok: ${label}`);
  return found;
};

beforeEach(async () => {
  localStorage.clear();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  addToNote.mockClear();
  invokeMock.mockClear();
  await act(async () => {
    root.render(
      <NoticeProvider>
        <ReaderView
          item={item}
          article={article}
          tags={['tatlı']}
          onScrape={async () => undefined}
          onAddToNote={addToNote}
        />
      </NoticeProvider>,
    );
  });
  await flush();
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  window.getSelection()?.removeAllRanges();
});

describe('ReaderView seçimden nota ekleme', () => {
  it('seçim yokken Nota ekle pasiftir', () => {
    expect(findButton('Nota ekle').disabled).toBe(true);
  });

  it('gövdedeki seçimi nota ekler ve Notice gösterir', async () => {
    const body = container.querySelector('.prose');
    if (!body) throw new Error('makale gövdesi yok');
    const textNode = body.querySelector('p')?.firstChild;
    if (!textNode) throw new Error('paragraf yok');

    const range = document.createRange();
    range.selectNodeContents(textNode);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);

    await act(async () => {
      body.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    });

    const button = findButton('Nota ekle');
    expect(button.disabled).toBe(false);

    await act(async () => {
      button.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await flush();

    expect(addToNote).toHaveBeenCalledWith('Seçilecek gövde metni.');
    expect(container.textContent ?? '').toContain('Seçim nota eklendi.');
    expect(findButton('Nota ekle').disabled).toBe(true);
  });
});

describe('ReaderView yazı boyutu', () => {
  it('dört kademe sunar ve seçimi jv-reader-font ile saklar', async () => {
    await act(async () => {
      findButton('Genişlet').dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await flush();

    for (const label of ['Küçük yazı', 'Normal yazı', 'Büyük yazı', 'Çok büyük yazı']) {
      expect(document.querySelector(`[aria-label="${label}"]`)).not.toBeNull();
    }

    const largest = document.querySelector<HTMLButtonElement>('[aria-label="Çok büyük yazı"]');
    await act(async () => {
      largest?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });

    expect(localStorage.getItem('jv-reader-font')).toBe('xl');
    expect(
      [...document.querySelectorAll('article')].some((article) =>
        article.className.includes('text-lg'),
      ),
    ).toBe(true);
    expect(largest?.getAttribute('aria-pressed')).toBe('true');
  });
});

describe('ReaderView markdown dışa aktarma', () => {
  it('export_backup komutuna başlık, kaynak, etiket ve gövdeyi yollar', async () => {
    const button = findButton('Markdown');

    await act(async () => {
      button.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await flush();

    expect(invokeMock).toHaveBeenCalledWith('export_backup', {
      content: expect.stringContaining('# Makale Başlığı'),
      suggestedName: 'makale-basligi.md',
      filterName: 'Markdown',
      extensions: ['md'],
    });
    const payload = invokeMock.mock.calls[0][1] as { content: string };
    expect(payload.content).toContain('- Kaynak: <https://ornek.com/yazi>');
    expect(payload.content).toContain('- Etiketler: tatlı');
    expect(payload.content).toContain('Seçilecek gövde metni.');
    expect(container.textContent ?? '').toContain('Dışa aktarıldı: C:\\cikti\\makale.md');
  });
});
