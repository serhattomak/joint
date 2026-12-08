// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Sidebar } from './Sidebar';

/*
 * Kenar çubuğu akıllı koleksiyonları listeler: geçerli filtre tıklanabilir,
 * bozuk kayıt çizilmez (yönetimden silinir).
 */

vi.mock('@/lib/ai', () => ({
  getAiStatus: vi.fn(async () => ({ chat_server_running: false, offload: null })),
  useAiWarmupStatus: () => ({ status: 'idle' }),
}));

const noop = (): void => undefined;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  document.body.innerHTML = '';
});

const smart = (id: string, name: string, valid: boolean) => ({
  id,
  name,
  filter_json: valid ? '{"version":1,"filters":{"sort":"new"}}' : '{bozuk',
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
  filter: valid ? { sort: 'new' as const } : null,
});

describe('Sidebar — akıllı koleksiyon kısayolları', () => {
  it('geçerli kaydı listeler, tıklamayı iletir; bozuk kaydı çizmez', async () => {
    const onSmartCollection = vi.fn();
    await act(async () => {
      root.render(
        <Sidebar
          view="all"
          homeActive
          onHome={noop}
          onView={noop}
          onSettings={noop}
          smartCollections={[smart('s1', 'Favori YouTube', true), smart('s2', 'Bozuk kayıt', false)]}
          smartActiveId="s1"
          onSmartCollection={onSmartCollection}
        />,
      );
    });

    expect(document.body.textContent).toContain('Favori YouTube');
    expect(document.body.textContent).not.toContain('Bozuk kayıt');

    const button = Array.from(document.body.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Favori YouTube'),
    );
    await act(async () => {
      button?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(onSmartCollection.mock.calls).toHaveLength(1);
    expect(onSmartCollection.mock.calls[0]?.[0]).toEqual(
      expect.objectContaining({ id: 's1' }),
    );
  });
});
