// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createItem } from '@/lib/db/client';
import { OnboardingWizard } from './OnboardingWizard';

/*
 * Sihirbaz: kaldığı adımdan devam eder, eklenti adımı ilerletir, ilk kayıt
 * mevcut kaydetme hattını çağırır. GUI olmadan davranış burada çivilenir.
 */

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => null) }));
vi.mock('@/lib/health', () => ({
  getHealth: vi.fn(async () => ({
    ffmpeg: { available: true, version: '6.0' },
    ffprobe: { available: true, version: '6.0' },
    whisper: { available: false },
    models: {},
    download_dir: 'C:\\İndirilenler\\JointVault',
  })),
}));
vi.mock('@/lib/ai', () => ({
  getAiStatus: vi.fn(async () => ({ ram_mb: 8192, gpu: null })),
  saveAiConfig: vi.fn(async () => undefined),
}));
vi.mock('@/lib/chat-model', () => ({
  recommendChatModel: vi.fn(() => ({ id: 'ai-model-llm-3b', label: '3B', reason: 'test' })),
}));
vi.mock('@/lib/components', () => ({
  cancelComponentDownload: vi.fn(async () => undefined),
  downloadComponent: vi.fn(async () => ({ ok: true })),
  useComponentDownloadProgress: vi.fn(),
}));
vi.mock('@/lib/db/client', () => ({
  createItem: vi.fn(async (input: { url: string; platform: string }) => ({
    id: 'i-first',
    ...input,
  })),
  updateItem: vi.fn(async () => undefined),
}));
vi.mock('@/lib/platform', () => ({
  detectPlatform: vi.fn(() => 'youtube'),
  fetchPreview: vi.fn(async () => null),
}));
vi.mock('@/lib/scraper', () => ({
  scrapeAndStoreArticle: vi.fn(async () => undefined),
}));

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  window.localStorage.clear();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  vi.mocked(createItem).mockClear();
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  document.body.innerHTML = '';
});

const mount = async (onSaved = vi.fn()): Promise<void> => {
  await act(async () => {
    root.render(
      <OnboardingWizard open onOpenChange={() => undefined} onOpenSettings={() => undefined} onSaved={onSaved} />,
    );
  });
  await act(async () => {
    await Promise.resolve();
  });
};

const buttonByText = (text: string): HTMLButtonElement | undefined =>
  Array.from(document.body.querySelectorAll('button')).find((b) =>
    b.textContent?.trim() === text,
  );

const typeInto = async (input: HTMLInputElement, value: string): Promise<void> => {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.bind(input);
  await act(async () => {
    setter?.(value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
};

describe('OnboardingWizard — kaldığı adım, eklenti, ilk kayıt', () => {
  it('kayıtlı adımdan devam eder ve "Kurdum" ilerletip adımı yazar', async () => {
    window.localStorage.setItem('jv-onboarding-step', '4');
    await mount();

    expect(document.body.textContent).toContain('Tarayıcı eklentisi');
    const done = buttonByText('Kurdum');
    expect(done).toBeDefined();
    await act(async () => {
      done?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });

    expect(document.body.textContent).toContain('İlk kayıt');
    expect(window.localStorage.getItem('jv-onboarding-step')).toBe('5');
  });

  it('geçerli URL ilk kaydı mevcut hatla oluşturur', async () => {
    window.localStorage.setItem('jv-onboarding-step', '5');
    const onSaved = vi.fn();
    await mount(onSaved);

    const input = document.body.querySelector<HTMLInputElement>(
      'input[placeholder="https://…"]',
    );
    expect(input).not.toBeNull();
    await typeInto(input as HTMLInputElement, 'https://youtube.com/watch?v=abc');

    const save = buttonByText('Kaydet');
    await act(async () => {
      save?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      await Promise.resolve();
    });

    expect(vi.mocked(createItem).mock.calls).toEqual([
      [{ url: 'https://youtube.com/watch?v=abc', platform: 'youtube' }],
    ]);
    expect(onSaved).toHaveBeenCalled();
    expect(document.body.textContent).toContain('İlk kayıt arşivde.');
  });

  it('geçersiz URL kaydetmez', async () => {
    window.localStorage.setItem('jv-onboarding-step', '5');
    await mount();
    const input = document.body.querySelector<HTMLInputElement>('input[placeholder="https://…"]');
    await typeInto(input as HTMLInputElement, 'pizza');
    const save = buttonByText('Kaydet');
    await act(async () => {
      save?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(vi.mocked(createItem).mock.calls).toHaveLength(0);
    expect(document.body.textContent).toContain('Geçerli bir http(s) adresi gir');
  });
});
