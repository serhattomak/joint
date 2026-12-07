// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import { writeClipboardText } from '@/lib/clipboard';
import { PhoneAccessTab } from './PhoneAccessTab';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
vi.mock('@/lib/clipboard', () => ({
  writeClipboardText: vi.fn(async () => ({ ok: true })),
}));

const invokeMock = vi.mocked(invoke);
const clipboardMock = vi.mocked(writeClipboardText);

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

const flush = async (): Promise<void> => {
  for (let i = 0; i < 6; i += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
};

const mount = async (): Promise<void> => {
  await act(async () => {
    root.render(<PhoneAccessTab />);
  });
  await flush();
};

const button = (name: string | RegExp): HTMLButtonElement => {
  const buttons = [...container.querySelectorAll('button')];
  const found = buttons.find((item) => {
    const label = item.getAttribute('aria-label') ?? item.textContent ?? '';
    return typeof name === 'string' ? label.includes(name) : name.test(label);
  });
  if (!found) throw new Error(`düğme yok: ${String(name)}`);
  return found;
};

const output = (): string => container.textContent ?? '';

describe('Telefon erişimi canlı davranış', () => {
  const now = Date.now();
  const pair = {
    url: 'http://jointvault.local:48120/pair#12345678',
    code: '12345678',
    expiresAt: now + 96_000,
    qrSvg: '<svg xmlns="http://www.w3.org/2000/svg"></svg>',
    mdns: true,
  };
  const enabled = {
    enabled: true,
    lanUrl: 'http://192.168.1.20:48120',
    deviceCount: 0,
    mdnsHost: 'jointvault.local',
    mdnsError: null,
  };
  const device = {
    id: 'device-1',
    name: 'Test Telefonu',
    createdAt: now - 10_000,
    lastSeenAt: now - 5_000,
  };

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    invokeMock.mockReset();
    clipboardMock.mockReset();
    clipboardMock.mockResolvedValue({ ok: true });
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    vi.useRealTimers();
  });

  it('kod tüketilince "Eşleşti" gösterir ve cihazları kendiliğinden tazeler', async () => {
    vi.useFakeTimers();
    let consumed = false;
    let deviceCalls = 0;
    invokeMock.mockImplementation(async (command: string) => {
      switch (command) {
        case 'phone_access_status':
          return enabled;
        case 'phone_access_pair_info':
          return pair;
        case 'phone_access_pair_status':
          return consumed
            ? { codeActive: false, expiresAt: null, lastPairedDevice: device }
            : { codeActive: true, expiresAt: pair.expiresAt };
        case 'phone_access_devices':
          deviceCalls += 1;
          return consumed ? [device] : [];
        default:
          return null;
      }
    });

    await mount();
    expect(output()).toContain('QR’ı telefonla okut');
    const before = deviceCalls;

    consumed = true;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_600);
    });
    await flush();

    expect(output()).toContain('Eşleşti:');
    expect(output()).toContain('Test Telefonu');
    expect(output()).toContain('Eşleşme tamamlandı');
    expect(output()).not.toContain('Kalan süre');
    expect(deviceCalls).toBeGreaterThan(before);
  });

  it('sekme gizlenince yoklamayı durdurur, görününce hemen tazeler', async () => {
    vi.useFakeTimers();
    invokeMock.mockImplementation(async (command: string) => {
      switch (command) {
        case 'phone_access_status':
          return enabled;
        case 'phone_access_pair_info':
          return pair;
        case 'phone_access_pair_status':
          return { codeActive: true, expiresAt: pair.expiresAt };
        case 'phone_access_devices':
          return [];
        default:
          return null;
      }
    });

    await mount();
    const calls = (): number =>
      invokeMock.mock.calls.filter(([command]) => command === 'phone_access_pair_status').length;
    const afterMount = calls();

    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => 'hidden',
    });
    document.dispatchEvent(new Event('visibilitychange'));
    const hiddenAt = calls();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(8_000);
    });
    expect(calls()).toBe(hiddenAt);

    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => 'visible',
    });
    document.dispatchEvent(new Event('visibilitychange'));
    await flush();
    expect(calls()).toBeGreaterThan(hiddenAt);
    expect(afterMount).toBeGreaterThan(0);
  });

  it('satır içi yeniden adlandırmayı kaydeder ve sunucuya yazar', async () => {
    invokeMock.mockImplementation(async (command: string, args?: unknown) => {
      switch (command) {
        case 'phone_access_status':
          return { ...enabled, deviceCount: 1 };
        case 'phone_access_pair_info':
          return pair;
        case 'phone_access_pair_status':
          return { codeActive: true, expiresAt: pair.expiresAt };
        case 'phone_access_devices':
          return [device];
        case 'phone_access_rename_device':
          return { ...device, name: String((args as { name?: string } | undefined)?.name) };
        default:
          return null;
      }
    });

    await mount();
    await act(async () => {
      button('Yeniden adlandır').click();
    });
    const input = container.querySelector<HTMLInputElement>('input[aria-label="Cihaz adı"]');
    expect(input).not.toBeNull();
    // oxlint-disable-next-line typescript/unbound-method — native setter, React'in değer izleyicisini atlar.
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    await act(async () => {
      setter?.call(input, 'Mutfak telefonu');
      input?.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => {
      button('Kaydet').click();
    });
    await flush();

    expect(invokeMock).toHaveBeenCalledWith('phone_access_rename_device', {
      deviceId: device.id,
      name: 'Mutfak telefonu',
    });
    expect(output()).toContain('Mutfak telefonu');
    expect(container.querySelector('input[aria-label="Cihaz adı"]')).toBeNull();
  });

  it('yeniden adlandırma hatasını düzenleme satırında gösterir', async () => {
    invokeMock.mockImplementation(async (command: string) => {
      switch (command) {
        case 'phone_access_status':
          return { ...enabled, deviceCount: 1 };
        case 'phone_access_pair_info':
          return pair;
        case 'phone_access_pair_status':
          return { codeActive: true, expiresAt: pair.expiresAt };
        case 'phone_access_devices':
          return [device];
        case 'phone_access_rename_device':
          throw new Error('Cihaz bulunamadı.');
        default:
          return null;
      }
    });

    await mount();
    await act(async () => {
      button('Yeniden adlandır').click();
    });
    await act(async () => {
      button('Kaydet').click();
    });
    await flush();

    expect(output()).toContain('Cihaz bulunamadı.');
    expect(container.querySelector('input[aria-label="Cihaz adı"]')).not.toBeNull();
  });

  it('adresi panoya yazar ve "Kopyalandı" geri bildirimini verir', async () => {
    invokeMock.mockImplementation(async (command: string) => {
      switch (command) {
        case 'phone_access_status':
          return enabled;
        case 'phone_access_pair_info':
          return pair;
        case 'phone_access_pair_status':
          return { codeActive: true, expiresAt: pair.expiresAt };
        case 'phone_access_devices':
          return [];
        default:
          return null;
      }
    });

    await mount();
    await act(async () => {
      button('mDNS adresini kopyala').click();
    });
    await flush();

    expect(clipboardMock).toHaveBeenCalledWith(
      'http://jointvault.local:48120/pair#12345678',
    );
    expect(output()).toContain('Kopyalandı');
  });
});
