// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import { NoticeProvider } from '@/components/ui/notice';
import { getCategorySummary, listNotebookItems, saveCategorySummary } from '@/lib/db/client';
import type { NotebookItemRow } from '@/lib/db/client';
import { summarizeCategory } from '@/lib/ai';
import { NotebookView } from './NotebookView';

/*
 * Defter sayfası canlı davranışı: özet elle düzenleme, AI onayı, dışa
 * aktarma ve arama. Repo deseni (PhoneAccessTab.live.test.tsx): happy-dom +
 * createRoot; @testing-library yok.
 */

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => null) }));

vi.mock('@/lib/db/client', () => {
  const categories = [
    {
      id: 'c1',
      name: 'Yemek',
      parent_id: null,
      user_id: null,
      created_at: '2026-11-01T10:00:00.000Z',
      updated_at: '2026-11-01T10:00:00.000Z',
      count: 1,
    },
  ];
  const row = {
    id: 'i1',
    url: 'https://example.com/pizza',
    title: 'Pizza tarifi',
    note: 'ince hamur',
    platform: 'youtube',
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
    content_text: 'Pizza nasıl yapılır?',
    content_markdown: null,
    images_json: null,
    videos_json: null,
    author: 'aşçı',
    published_at: null,
  };
  return {
    listCategoriesWithCounts: vi.fn(async () => categories),
    listNotebookItems: vi.fn(async () => ({ rows: [row], total: 1 })),
    getAllTagsByItem: vi.fn(async () => ({
      i1: [
        {
          id: 't1',
          name: 'tatlı',
          user_id: null,
          created_at: '2026-11-01T10:00:00.000Z',
          updated_at: '2026-11-01T10:00:00.000Z',
        },
      ],
    })),
    getCategorySummary: vi.fn(async () => ({
      category_id: 'c1',
      summary: 'Sütlü tatlılar.',
      model: 'qwen-notebook',
      generated_at: '2026-12-01T10:00:00.000Z',
    })),
    saveCategorySummary: vi.fn(async () => undefined),
  };
});

vi.mock('@/lib/ai', () => ({
  getAiStatus: vi.fn(async () => ({ enabled: true })),
  isAiEnabled: vi.fn(() => true),
  summarizeCategory: vi.fn(async () => 'AI özeti'),
}));

vi.mock('@/lib/scraper', () => ({
  parseArticleImages: vi.fn(() => []),
  parseArticleVideos: vi.fn(() => []),
}));
vi.mock('@/lib/external', () => ({ openExternal: vi.fn(async () => undefined) }));

const invokeMock = vi.mocked(invoke);
const listMock = vi.mocked(listNotebookItems);
const summaryMock = vi.mocked(getCategorySummary);
const saveSummaryMock = vi.mocked(saveCategorySummary);
const summarizeMock = vi.mocked(summarizeCategory);

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const sampleRow: NotebookItemRow = {
  id: 'i1',
  url: 'https://example.com/pizza',
  title: 'Pizza tarifi',
  note: 'ince hamur',
  platform: 'youtube',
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
  content_text: 'Pizza nasıl yapılır?',
  content_markdown: null,
  images_json: null,
  videos_json: null,
  author: 'aşçı',
  published_at: null,
};

let container: HTMLDivElement;
let root: Root;

const flush = async (): Promise<void> => {
  for (let i = 0; i < 8; i += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
};

const mount = async (): Promise<void> => {
  await act(async () => {
    root.render(
      <NoticeProvider>
        <NotebookView onOpenItem={() => undefined} />
      </NoticeProvider>,
    );
  });
  await flush();
};

const allButtons = (): HTMLButtonElement[] => [...document.querySelectorAll('button')];

const button = (name: string | RegExp): HTMLButtonElement => {
  const found = allButtons().find((item) => {
    const label = item.getAttribute('aria-label') ?? item.textContent ?? '';
    return typeof name === 'string' ? label.includes(name) : name.test(label);
  });
  if (!found) throw new Error(`düğme yok: ${String(name)}`);
  return found;
};

const click = async (el: HTMLElement): Promise<void> => {
  await act(async () => {
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  });
  await flush();
};

const typeInto = async (el: HTMLInputElement | HTMLTextAreaElement, value: string): Promise<void> => {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  // oxlint-disable-next-line typescript/unbound-method — native setter, React'in değer izleyicisini atlar.
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  await act(async () => {
    setter?.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await flush();
};

const textarea = (): HTMLTextAreaElement | null => container.querySelector('textarea');
const bodyText = (): string => document.body.textContent ?? '';

const menuItem = (name: string): HTMLElement => {
  const found = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((item) =>
    (item.textContent ?? '').includes(name),
  );
  if (!found) throw new Error(`menü öğesi yok: ${name}`);
  return found;
};

const selectYemek = async (): Promise<void> => {
  const cat = allButtons().find((b) => (b.textContent ?? '').includes('Yemek'));
  if (!cat) throw new Error('kategori düğmesi yok');
  await click(cat);
};

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  invokeMock.mockReset();
  invokeMock.mockResolvedValue(null);
  listMock.mockReset();
  listMock.mockImplementation(async () => ({
    rows: [sampleRow],
    total: 1,
  }));
  summaryMock.mockReset();
  summaryMock.mockResolvedValue({
    category_id: 'c1',
    summary: 'Sütlü tatlılar.',
    model: 'qwen-notebook',
    generated_at: '2026-12-01T10:00:00.000Z',
  });
  saveSummaryMock.mockReset();
  saveSummaryMock.mockResolvedValue(undefined);
  summarizeMock.mockReset();
  summarizeMock.mockResolvedValue('AI özeti');
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  container.remove();
  document.body.innerHTML = '';
});

describe('Defter — özeti elle düzenleme', () => {
  it('Düzenle → Textarea → Kaydet, özeti model=null ile kaydeder', async () => {
    await mount();
    await selectYemek();

    expect(bodyText()).toContain('Sütlü tatlılar.');
    await click(button('Düzenle'));

    const area = textarea();
    expect(area).not.toBeNull();
    expect(area?.value).toBe('Sütlü tatlılar.');

    await typeInto(area!, 'Elle yazılan özet.');
    await click(button('Kaydet'));

    expect(saveSummaryMock).toHaveBeenCalledWith('c1', 'Elle yazılan özet.', null);
    expect(bodyText()).toContain('Elle yazılan özet.');
    expect(bodyText()).toContain('Özet kaydedildi.');
    expect(textarea()).toBeNull();
  });

  it('Vazgeç taslağı atar, kaydetmez', async () => {
    await mount();
    await selectYemek();

    await click(button('Düzenle'));
    await typeInto(textarea()!, 'Kaydedilmemeli');
    await click(button('Vazgeç'));

    expect(saveSummaryMock).not.toHaveBeenCalled();
    expect(textarea()).toBeNull();
    expect(bodyText()).toContain('Sütlü tatlılar.');
    expect(bodyText()).not.toContain('Kaydedilmemeli');
  });

  it('elle yazılan özetin üstüne AI ancak onayla yazar', async () => {
    await mount();
    await selectYemek();
    await click(button('Düzenle'));
    await typeInto(textarea()!, 'Elle yazılan özet.');
    await click(button('Kaydet'));

    await click(button('Özeti yenile'));
    expect(bodyText()).toContain('AI özeti elle yazdığın özeti değiştirecek');

    await click(button('Vazgeç'));
    expect(summarizeMock).not.toHaveBeenCalled();

    await click(button('Özeti yenile'));
    await click(button('Yenile'));
    expect(summarizeMock).toHaveBeenCalled();
  });

  it('özet kaydı başarısızsa Notice ile söyler, taslağı korur', async () => {
    saveSummaryMock.mockRejectedValueOnce('DB yazılamadı');
    await mount();
    await selectYemek();

    await click(button('Düzenle'));
    await typeInto(textarea()!, 'Kaybolmasın');
    await click(button('Kaydet'));

    expect(bodyText()).toContain('Özet kaydedilemedi');
    expect(textarea()?.value).toBe('Kaybolmasın');
  });

  it('sıralama değişince yarım özet taslağı korunur', async () => {
    await mount();
    await selectYemek();
    await click(button('Düzenle'));
    await typeInto(textarea()!, 'Yarım taslak');

    await click(button('Eski'));

    expect(textarea()?.value).toBe('Yarım taslak');
  });

  it('dışa aktarma özeti sayfa durumundan değil kaynaktan okur', async () => {
    summaryMock.mockReset();
    summaryMock.mockResolvedValueOnce({
      category_id: 'c1',
      summary: 'Eski özet',
      model: 'qwen-notebook',
      generated_at: '2026-12-01T10:00:00.000Z',
    });
    summaryMock.mockResolvedValueOnce({
      category_id: 'c1',
      summary: 'Taze özet',
      model: null,
      generated_at: '2026-12-01T10:00:00.000Z',
    });

    await mount();
    await selectYemek();
    expect(bodyText()).toContain('Eski özet');

    invokeMock.mockResolvedValue('C:\\çıktı\\yemek.md');
    await click(button('Dışa aktar'));
    await click(menuItem('Markdown'));

    const content = invokeMock.mock.calls[0]?.[1] as { content: string };
    expect(content.content).toContain('Taze özet');
    expect(content.content).not.toContain('Eski özet');
  });
});

describe('Defter — arama', () => {
  it('q ile SQL arar, eşleşme yoksa ayrı durum gösterir ve arama seçimde korunur', async () => {
    listMock.mockImplementation(async (_cat, _limit, _offset, _sort, q = '') =>
      q === 'pizza' ? { rows: [], total: 0 } : { rows: [sampleRow], total: 1 },
    );

    await mount();
    const search = container.querySelector<HTMLInputElement>('input[aria-label="Defterde ara"]');
    expect(search).not.toBeNull();

    await typeInto(search!, 'pizza');
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 320));
    });
    await flush();

    expect(listMock).toHaveBeenCalledWith(null, 48, 0, 'new', 'pizza');
    expect(bodyText()).toContain('Bu sayfada eşleşen kayıt yok.');
    expect(bodyText()).toContain('Aramayı temizle');

    // Seçim değişince arama korunur.
    await selectYemek();
    expect(listMock).toHaveBeenCalledWith('c1', 48, 0, 'new', 'pizza');

    // Dışa aktarma da aynı arama süzmesini ve tüm kategori kapsamını kullanır.
    await click(button('Dışa aktar'));
    await click(menuItem('Markdown'));
    expect(listMock).toHaveBeenCalledWith('c1', 5000, 0, 'new', 'pizza');

    await click(button('Aramayı temizle'));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 320));
    });
    await flush();

    const last = listMock.mock.calls[listMock.mock.calls.length - 1];
    expect(last?.[4]).toBe('');
    expect(bodyText()).toContain('Pizza tarifi');
  });
});

describe('Defter — dışa aktarma', () => {
  it('Dışa aktar menüsü Markdown, HTML ve Yazdır sunar; Markdown dosyaya yazılır', async () => {
    await mount();
    await selectYemek();

    await click(button('Dışa aktar'));
    expect(bodyText()).toContain('Markdown');
    expect(bodyText()).toContain('HTML');
    expect(bodyText()).toContain('Yazdır');

    invokeMock.mockResolvedValue('C:\\çıktı\\yemek.md');
    await click(menuItem('Markdown'));

    expect(invokeMock).toHaveBeenCalledWith('export_backup', {
      content: expect.stringContaining('# Yemek'),
      suggestedName: 'yemek.md',
      filterName: 'Markdown',
      extensions: ['md'],
    });
    // Kapsam: 48'lik sayfa değil, tüm kategori (tek sorgu, offset 0).
    expect(listMock).toHaveBeenCalledWith('c1', 5000, 0, 'new', '');
    // Okunabilir defter: gövde metni ve yazar da dosyaya girer.
    const content = invokeMock.mock.calls[0]?.[1] as { content: string };
    expect(content.content).toContain('Pizza nasıl yapılır?');
    expect(content.content).toContain('aşçı');
    expect(content.content).toContain('Sütlü tatlılar.');
    expect(bodyText()).toContain('Dışa aktarıldı');
  });

  it('HTML dışa aktarır ve yazdırma için gizli iframe kurar', async () => {
    await mount();
    await selectYemek();

    invokeMock.mockResolvedValue('C:\\çıktı\\yemek.html');
    await click(button('Dışa aktar'));
    await click(menuItem('HTML'));

    expect(invokeMock).toHaveBeenCalledWith('export_backup', {
      content: expect.stringContaining('<!doctype html>'),
      suggestedName: 'yemek.html',
      filterName: 'HTML',
      extensions: ['html'],
    });

    await click(button('Dışa aktar'));
    await click(menuItem('Yazdır'));

    const frame = document.querySelector('iframe');
    expect(frame).not.toBeNull();
    expect(frame?.getAttribute('srcdoc')).toContain('<!doctype html>');
    expect(frame?.getAttribute('srcdoc')).toContain('Yemek');
    // Yazdırma, dosya seçici açmaz.
    expect(invokeMock).toHaveBeenCalledTimes(1);
  });

  it('5000 kayıt sınırı aşılırsa uyarır', async () => {
    listMock.mockImplementation(async () => ({
      rows: [sampleRow],
      total: 6000,
    }));
    // Sınıflandırılmamış sayfası: kategori seçmeden de dışa aktarılabilir.
    invokeMock.mockResolvedValue('C:\\çıktı\\siniflandirilmamis.md');
    await mount();

    await click(button('Dışa aktar'));
    await click(menuItem('Markdown'));

    expect(bodyText()).toContain('İlk 5000 kayıt dışa aktarıldı.');
  });
});
