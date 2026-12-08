// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { askVault, getAiStatus, type AiStatus, type RagResult } from '@/lib/ai';
import {
  appendChatMessage,
  deleteChatMessage,
  deleteChatMessagesAfter,
  listChatMessages,
  type ChatMessageRow,
} from '@/lib/db/chat';
import { NoticeProvider } from '@/components/ui/notice';
import { AiAssistantView } from './AiAssistantView';

/*
 * "Durdur" yalnız akış/query sürerken çizilir ve tıklanınca askVault'a
 * verilen AbortSignal'i iptal eder. cancelAiChat çağrısı streamAiChat'in
 * abort dinleyicisindedir (ai.test.ts onu ayrıca çivler); burada UI'nin
 * sinyali gerçekten kestiği doğrulanır.
 */

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => undefined) }));
vi.mock('@/lib/db/chat', () => ({
  appendChatMessage: vi.fn(async () => ({})),
  createChatSession: vi.fn(async () => ({
    id: 's1',
    title: 'Yeni sohbet',
    pinned: false,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
  })),
  deleteChatSession: vi.fn(async () => undefined),
  deleteChatMessage: vi.fn(async () => undefined),
  deleteChatMessagesAfter: vi.fn(async () => undefined),
  exportSessionMarkdown: vi.fn(async () => null),
  listChatMessages: vi.fn(async () => []),
  listChatSessions: vi.fn(async () => [
    {
      id: 's1',
      title: 'Sohbet',
      pinned: false,
      created_at: '2026-01-01T00:00:00.000Z',
      updated_at: '2026-01-01T00:00:00.000Z',
    },
  ]),
  renameChatSession: vi.fn(async () => undefined),
  searchChatMessages: vi.fn(async () => []),
  setChatSessionPinned: vi.fn(async () => undefined),
}));
vi.mock('@/lib/ai', () => ({
  askVault: vi.fn(),
  getAiStatus: vi.fn(async () => ({
    ai_enabled: true,
    engine_available: true,
    llm_ready: true,
    embed_ready: false,
    chat_server_running: true,
    model_file: null,
    gpu: null,
    offload: null,
  })),
  isAiEnabled: (status: { ai_enabled?: unknown } | null | undefined) =>
    status?.ai_enabled === true,
  useAiWarmupStatus: () => ({ status: 'ready' }),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

const flush = async (): Promise<void> => {
  for (let i = 0; i < 8; i += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
};

const button = (name: string): HTMLButtonElement => {
  const found = [...document.querySelectorAll('button')].find((item) =>
    (item.textContent ?? '').includes(name),
  );
  if (!found) throw new Error(`düğme yok: ${name}`);
  return found;
};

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

const rows = (): ChatMessageRow[] => [
  {
    id: 'u1',
    session_id: 's1',
    role: 'user',
    content: 'İlk soru',
    references_json: null,
    created_at: '2026-01-01T00:00:00.001Z',
  },
  {
    id: 'a1',
    session_id: 's1',
    role: 'assistant',
    content: 'İlk yanıt',
    references_json: null,
    created_at: '2026-01-01T00:00:00.002Z',
  },
];

const mount = async (): Promise<void> => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root.render(
      <NoticeProvider>
        <AiAssistantView />
      </NoticeProvider>,
    );
  });
  await flush();
};

beforeEach(() => {
  vi.mocked(askVault).mockReset();
  vi.mocked(appendChatMessage).mockClear();
  vi.mocked(deleteChatMessage).mockClear();
  vi.mocked(deleteChatMessagesAfter).mockClear();
  vi.mocked(listChatMessages).mockResolvedValue([]);
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  container.remove();
});

describe('Asistan — durdur', () => {
  it('akış sürerken Durdur gösterir ve sinyali iptal eder', async () => {
    let signal: AbortSignal | undefined;
    vi.mocked(askVault).mockImplementation((_query, opts) => {
      signal = opts?.signal;
      return new Promise<RagResult>(() => undefined);
    });

    await mount();
    await click(button('Arşivimde yapay zekâ'));

    expect(askVault).toHaveBeenCalled();
    expect(signal).toBeDefined();
    expect(signal?.aborted).toBe(false);

    await click(button('Durdur'));

    expect(signal?.aborted).toBe(true);
  });

  it('durdurunca kısmi yanıtı asistan mesajı olarak kaydeder', async () => {
    let resolveAsk: ((result: RagResult) => void) | undefined;
    vi.mocked(askVault).mockImplementation(
      () =>
        new Promise<RagResult>((resolve) => {
          resolveAsk = resolve;
        }),
    );

    await mount();
    await click(button('Arşivimde yapay zekâ'));
    await click(button('Durdur'));
    await act(async () => {
      resolveAsk?.({ answer: 'Kısmi yanıt', references: [] });
    });
    await flush();

    expect(appendChatMessage).toHaveBeenCalledWith(
      's1',
      expect.objectContaining({ role: 'assistant', content: 'Kısmi yanıt' }),
    );
    expect(document.body.textContent).toContain('Kısmi yanıt');
  });

  it('boş yanıtta mesaj yazmaz, "Yanıt durduruldu." bildirir', async () => {
    let resolveAsk: ((result: RagResult) => void) | undefined;
    vi.mocked(askVault).mockImplementation(
      () =>
        new Promise<RagResult>((resolve) => {
          resolveAsk = resolve;
        }),
    );

    await mount();
    await click(button('Arşivimde yapay zekâ'));
    await click(button('Durdur'));
    await act(async () => {
      resolveAsk?.({ answer: '', references: [] });
    });
    await flush();

    const assistantWrites = vi
      .mocked(appendChatMessage)
      .mock.calls.filter(([, input]) => input.role === 'assistant');
    expect(assistantWrites).toEqual([]);
    expect(document.body.textContent).toContain('Yanıt durduruldu.');
  });
});

describe('Asistan — yeniden üret, düzenle, sil', () => {
  it('Yeniden üret son asistanı siler, kullanıcı mesajını tekrar eklemez', async () => {
    vi.mocked(listChatMessages).mockResolvedValue(rows());
    vi.mocked(askVault).mockResolvedValue({ answer: 'Yeni yanıt', references: [] });
    await mount();

    await click(button('Yeniden üret'));

    expect(deleteChatMessage).toHaveBeenCalledWith('a1');
    expect(askVault).toHaveBeenCalledWith('İlk soru', expect.anything());
    const userWrites = vi
      .mocked(appendChatMessage)
      .mock.calls.filter(([, input]) => input.role === 'user');
    expect(userWrites).toEqual([]);
    expect(appendChatMessage).toHaveBeenCalledWith(
      's1',
      expect.objectContaining({ role: 'assistant', content: 'Yeni yanıt' }),
    );
  });

  it('Düzenle önce sonraki mesajları, sonra mesajı siler ve yeni metni gönderir', async () => {
    vi.mocked(listChatMessages).mockResolvedValue([
      ...rows(),
      {
        id: 'u2',
        session_id: 's1',
        role: 'user',
        content: 'İkinci soru',
        references_json: null,
        created_at: '2026-01-01T00:00:00.003Z',
      },
    ]);
    vi.mocked(askVault).mockResolvedValue({ answer: 'Düzenlenmiş yanıt', references: [] });
    await mount();

    await click(button('Düzenle'));
    await typeInto(document.querySelector('textarea')!, 'Düzenlenmiş soru');
    await click(button('Kaydet'));

    expect(deleteChatMessagesAfter).toHaveBeenCalledWith('s1', 'u1');
    expect(deleteChatMessage).toHaveBeenCalledWith('u1');
    expect(
      vi.mocked(deleteChatMessagesAfter).mock.invocationCallOrder[0],
    ).toBeLessThan(vi.mocked(deleteChatMessage).mock.invocationCallOrder[0]);
    expect(askVault).toHaveBeenCalledWith('Düzenlenmiş soru', expect.anything());
    expect(appendChatMessage).toHaveBeenCalledWith(
      's1',
      expect.objectContaining({ role: 'user', content: 'Düzenlenmiş soru' }),
    );
  });

  it('Sil onay ister ve yalnız o mesajı siler', async () => {
    vi.mocked(listChatMessages).mockResolvedValue(rows());
    await mount();

    const messageSil = [...document.querySelectorAll('button')].filter(
      (b) => (b.textContent ?? '').trim() === 'Sil',
    );
    await click(messageSil[0]);

    expect(document.body.textContent).toContain('Mesajı sil');

    const allSil = [...document.querySelectorAll('button')].filter(
      (b) => (b.textContent ?? '').trim() === 'Sil',
    );
    await click(allSil[allSil.length - 1]);

    expect(deleteChatMessage).toHaveBeenCalledWith('u1');
  });

  it('AI kapalıyken yeni mesaj kontrolleri çizilmez', async () => {
    vi.mocked(listChatMessages).mockResolvedValue(rows());
    vi.mocked(getAiStatus).mockResolvedValueOnce({
      ai_enabled: false,
      engine_available: true,
      llm_ready: true,
      embed_ready: true,
    } as AiStatus);
    await mount();

    expect(document.body.textContent).toContain('AI kapalı');
    const labels = [...document.querySelectorAll('button')].map((b) => b.textContent ?? '');
    expect(labels.some((label) => label.includes('Durdur'))).toBe(false);
    expect(labels.some((label) => label.includes('Düzenle'))).toBe(false);
    expect(labels.some((label) => label.includes('Yeniden üret'))).toBe(false);
  });
});
