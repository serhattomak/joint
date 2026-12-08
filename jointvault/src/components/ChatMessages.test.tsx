// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatMessages, type ChatMessage } from './ChatMessages';

/*
 * Mesaj eylemleri balonun altında sessiz düğmelerdir: "Yeniden üret" YALNIZ
 * son asistan mesajında, "Düzenle"/"Sil" kullanıcı mesajında. Düzenle satır
 * içi Textarea açar; Kaydet callback'i doğru kimlik ve metinle çağırır.
 */

vi.mock('@/lib/ai', () => ({ applyCategorization: vi.fn(async () => undefined) }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

const messages: ChatMessage[] = [
  { id: 'u1', role: 'user', content: 'İlk soru' },
  { id: 'a1', role: 'assistant', content: 'İlk yanıt' },
  { id: 'u2', role: 'user', content: 'İkinci soru' },
  { id: 'a2', role: 'assistant', content: 'İkinci yanıt' },
];

const flush = async (): Promise<void> => {
  for (let i = 0; i < 6; i += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
};

const allButtons = (): HTMLButtonElement[] => [...document.querySelectorAll('button')];
const buttons = (name: string): HTMLButtonElement[] =>
  allButtons().filter((el) => (el.textContent ?? '').includes(name));

const click = async (el: HTMLElement): Promise<void> => {
  await act(async () => {
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  });
  await flush();
};

const typeInto = async (el: HTMLTextAreaElement, value: string): Promise<void> => {
  // oxlint-disable-next-line typescript/unbound-method — native setter, React'in değer izleyicisini atlar.
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
  await act(async () => {
    setter?.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await flush();
};

const mount = async (props: Partial<Parameters<typeof ChatMessages>[0]> = {}): Promise<void> => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root.render(<ChatMessages messages={messages} querying={false} {...props} />);
  });
  await flush();
};

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  container.remove();
});

describe('ChatMessages — mesaj eylemleri', () => {
  it('Yeniden üret yalnız son asistan mesajında çizilir', async () => {
    const onRegenerate = vi.fn();
    await mount({ onRegenerate });

    const regenerate = buttons('Yeniden üret');
    expect(regenerate).toHaveLength(1);

    await click(regenerate[0]);
    expect(onRegenerate).toHaveBeenCalledWith('a2');
  });

  it('kullanıcı mesajında Düzenle ve Sil vardır', async () => {
    await mount({ onEditMessage: vi.fn(), onDeleteMessage: vi.fn() });

    expect(buttons('Düzenle')).toHaveLength(2);
    expect(buttons('Sil')).toHaveLength(2);
  });

  it('Düzenle satır içi Textarea açar, Kaydet metni callback’e verir', async () => {
    const onEditMessage = vi.fn();
    await mount({ onEditMessage });

    await click(buttons('Düzenle')[0]);
    const area = container.querySelector('textarea');
    expect(area).not.toBeNull();
    expect(area?.value).toBe('İlk soru');

    await typeInto(area!, 'Düzenlenmiş soru');
    await click(buttons('Kaydet')[0]);

    expect(onEditMessage).toHaveBeenCalledWith('u1', 'Düzenlenmiş soru');
    expect(container.querySelector('textarea')).toBeNull();
  });

  it('Vazgeç değişikliği kaydetmez', async () => {
    const onEditMessage = vi.fn();
    await mount({ onEditMessage });

    await click(buttons('Düzenle')[0]);
    await typeInto(container.querySelector('textarea')!, 'Kaybolmalı');
    await click(buttons('Vazgeç')[0]);

    expect(onEditMessage).not.toHaveBeenCalled();
    expect(container.querySelector('textarea')).toBeNull();
  });

  it('Sil düğmesi mesaj kimliğini verir', async () => {
    const onDeleteMessage = vi.fn();
    await mount({ onDeleteMessage });

    await click(buttons('Sil')[1]);
    expect(onDeleteMessage).toHaveBeenCalledWith('u2');
  });

  it('eylemler kapalıyken düğmeler pasiftir', async () => {
    await mount({
      actionsDisabled: true,
      onRegenerate: vi.fn(),
      onEditMessage: vi.fn(),
      onDeleteMessage: vi.fn(),
    });

    expect(buttons('Yeniden üret')[0]?.disabled).toBe(true);
    expect(buttons('Düzenle')[0]?.disabled).toBe(true);
    expect(buttons('Sil')[0]?.disabled).toBe(true);
  });
});
