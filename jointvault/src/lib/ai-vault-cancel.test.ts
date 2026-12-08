import { describe, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import { askVault } from './ai';

/*
 * İki aşamalı akış: model `action:query` ürettiğinde askVault ikinci bir
 * stream açar. Kullanıcı sorgu sürerken Durdur'a basarsa İKİNCİ akış
 * başlamamalı; ilk geçişin kullanıcıya görünen metni korunur.
 */

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn(async () => () => undefined) }));
vi.mock('@/lib/db/client', () => ({ searchHybridChunks: vi.fn(async () => []) }));
vi.mock('./ai-context', () => ({
  buildVaultSummary: vi.fn(async () => ''),
  detectStructuralIntent: vi.fn(() => null),
  executeVaultQuery: vi.fn(),
  formatQueryResult: vi.fn(() => ''),
  loadTaxonomy: vi.fn(async () => ({ categories: [], tags: [], platforms: [] })),
  normalizeVaultQuery: vi.fn((value: unknown) => value),
}));

const invokeMock = vi.mocked(invoke);

const status = {
  ai_enabled: true,
  engine_available: true,
  llm_ready: true,
  embed_ready: false,
};

describe('askVault iptali', () => {
  it('sorgu sürerken durdurulursa ikinci akışı başlatmaz', async () => {
    const { executeVaultQuery } = await import('./ai-context');
    const controller = new AbortController();

    invokeMock.mockImplementation(async (command: string) => {
      if (command === 'ai_status') return status;
      if (command === 'ai_chat_stream') {
        return '```action:query\n{"countOnly":true}\n```';
      }
      return undefined;
    });
    vi.mocked(executeVaultQuery).mockImplementation(async () => {
      controller.abort();
      return { count: 1, items: [] };
    });

    await askVault('merhaba', { jobId: 'job-1', signal: controller.signal });

    const streams = invokeMock.mock.calls.filter(([command]) => command === 'ai_chat_stream');
    expect(streams).toHaveLength(1);
  });

  it('ilk geçişte durdurulursa yapısal sorgu bloğu metin olarak dönmez', async () => {
    const controller = new AbortController();
    invokeMock.mockImplementation(async (command: string) => {
      if (command === 'ai_status') return status;
      if (command === 'ai_chat_stream') {
        controller.abort();
        return 'Kısmi yanıt\n```action:query\n{"countOnly":true}\n```';
      }
      return undefined;
    });

    const result = await askVault('merhaba', { jobId: 'job-2', signal: controller.signal });

    expect(result.answer).toBe('Kısmi yanıt');
  });
});
