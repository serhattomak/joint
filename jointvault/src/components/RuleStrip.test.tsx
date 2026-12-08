// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NoticeProvider } from '@/components/ui/notice';
import { createSmartCollection } from '@/lib/db/client';
import { RuleStrip } from './RuleStrip';

/*
 * Filtre şeridinden akıllı koleksiyon kaydı: yürürlükteki filtre + sıralama
 * adlandırılır. Kaydetme SQL katmanına gider; burada yalnız sınır çivilenir.
 */

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => null) }));
vi.mock('@/lib/db/client', () => ({
  createSmartCollection: vi.fn(async (name: string, filters: unknown) => ({
    id: 's1',
    name,
    filter_json: JSON.stringify(filters),
    created_at: '2026-12-08T10:00:00.000Z',
    updated_at: '2026-12-08T10:00:00.000Z',
  })),
}));

const noop = (): void => undefined;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  vi.mocked(createSmartCollection).mockClear();
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  document.body.innerHTML = '';
});

const mount = async (onSmartCreated = vi.fn()): Promise<void> => {
  await act(async () => {
    root.render(
      <NoticeProvider>
        <RuleStrip
          platform="youtube"
          collectionId="all"
          categoryId="c1"
          tagId="all"
          collections={[]}
          categories={[
            {
              id: 'c1',
              name: 'Yemek',
              parent_id: null,
              user_id: null,
              created_at: '2026-01-01',
              updated_at: '2026-01-01',
            },
          ]}
          tags={[]}
          onPlatform={noop}
          onCollection={noop}
          onCategory={noop}
          onTag={noop}
          onClear={noop}
          sort="title"
          onSort={noop}
          total={12}
          filters={{
            platform: 'youtube',
            categoryId: 'c1',
            favorite: true,
            sort: 'title',
          }}
          onSmartCreated={onSmartCreated}
        />
      </NoticeProvider>,
    );
  });
};

const buttonByText = (text: string): HTMLButtonElement | undefined =>
  Array.from(document.body.querySelectorAll('button')).find((b) =>
    b.textContent?.includes(text),
  );

const typeInto = async (input: HTMLInputElement, value: string): Promise<void> => {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.bind(input);
  await act(async () => {
    setter?.(value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
};

describe('RuleStrip — akıllı koleksiyon', () => {
  it('ad girilip kaydedilince mevcut filtreyi kaydeder ve listeyi tazeler', async () => {
    const onSmartCreated = vi.fn();
    await mount(onSmartCreated);

    const open = buttonByText('Akıllı koleksiyon');
    expect(open).toBeDefined();
    await act(async () => {
      open?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });

    const input = document.body.querySelector<HTMLInputElement>(
      'input[placeholder="Akıllı koleksiyon adı"]',
    );
    expect(input).not.toBeNull();
    await typeInto(input as HTMLInputElement, 'Favori YouTube');

    const save = buttonByText('Kaydet');
    await act(async () => {
      save?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });

    expect(vi.mocked(createSmartCollection).mock.calls).toEqual([
      [
        'Favori YouTube',
        { platform: 'youtube', categoryId: 'c1', favorite: true, sort: 'title' },
      ],
    ]);
    expect(onSmartCreated).toHaveBeenCalledTimes(1);
  });

  it('boş adla kaydetmez', async () => {
    await mount();
    const open = buttonByText('Akıllı koleksiyon');
    await act(async () => {
      open?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    const save = buttonByText('Kaydet');
    expect((save as HTMLButtonElement | undefined)?.disabled).toBe(true);
    expect(vi.mocked(createSmartCollection).mock.calls).toHaveLength(0);
  });
});
