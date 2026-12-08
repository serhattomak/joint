// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { askVault, type RagResult } from '@/lib/ai';
import { appendChatMessage } from '@/lib/db/chat';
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

beforeEach(async () => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  vi.mocked(askVault).mockReset();
  vi.mocked(appendChatMessage).mockClear();
  await act(async () => {
    root.render(
      <NoticeProvider>
        <AiAssistantView />
      </NoticeProvider>,
    );
  });
  await flush();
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
