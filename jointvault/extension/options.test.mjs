// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const optionsHtml = readFileSync(path.join(process.cwd(), 'extension', 'options.html'), 'utf8')
  // happy-dom harici CSS yükleyemez; test yalnız DOM/JS akışını ölçer.
  .replace(/<link[^>]*ui\.css[^>]*>/, '');

function fakeChrome({ granted = false } = {}) {
  const store = {
    endpoint: 'http://127.0.0.1:48120/collect',
    token: '',
    capture: null,
    menus: null,
    sniff: null,
    lastCapture: null,
    extPermissionsNotice: false,
  };
  const writes = [];
  return {
    store,
    writes,
    api: {
      runtime: {
        getManifest: () => ({ version: '1.5.0' }),
        sendMessage: async () => ({ ok: true }),
      },
      storage: {
        local: {
          get: async (keys) => {
            if (typeof keys === 'string') return { [keys]: store[keys] };
            const out = {};
            for (const [key, fallback] of Object.entries(keys)) out[key] = store[key] ?? fallback;
            return out;
          },
          set: async (values) => {
            writes.push(values);
            Object.assign(store, values);
          },
        },
      },
      permissions: {
        contains: async () => granted,
        request: async () => granted,
        onAdded: { addListener: () => {} },
        onRemoved: { addListener: () => {} },
      },
    },
  };
}

async function loadOptions({ granted = false } = {}) {
  document.documentElement.innerHTML = optionsHtml;
  const chromeStub = fakeChrome({ granted });
  globalThis.chrome = chromeStub.api;
  vi.resetModules();
  await import('./options.js');
  await vi.waitFor(() => {
    expect(document.getElementById('aboutBadge').textContent).toBe('v1.5.0');
  });
  return chromeStub;
}

describe('options.js izin akışı', () => {
  beforeEach(() => {
    vi.resetModules();
  });
  afterEach(() => {
    delete globalThis.chrome;
    document.documentElement.innerHTML = '';
  });

  it('izin yokken anahtarlar kapalı ve "Kapalı" yazar', async () => {
    await loadOptions({ granted: false });
    expect(document.getElementById('capture-enabled').checked).toBe(false);
    expect(document.getElementById('captureBadge').textContent).toBe('Kapalı');
    expect(document.getElementById('menus-enabled').checked).toBe(false);
    expect(document.getElementById('sniffBadge').textContent).toBe('Kapalı');
  });

  it('izin reddedilirse anahtar kapanır ve durum yazılır', async () => {
    const chromeStub = await loadOptions({ granted: false });
    const toggle = document.getElementById('capture-enabled');
    toggle.checked = true;
    toggle.dispatchEvent(new Event('change'));

    await vi.waitFor(() => {
      expect(document.getElementById('optionsStatus').textContent).toContain('İzin verilmedi');
    });
    expect(toggle.checked).toBe(false);
    expect(chromeStub.store.capture).toBeNull();
  });

  it('izin verilirse anahtar açılır ve storage yazılır', async () => {
    const chromeStub = await loadOptions({ granted: true });
    const toggle = document.getElementById('sniff-enabled');
    toggle.checked = true;
    toggle.dispatchEvent(new Event('change'));

    await vi.waitFor(() => {
      expect(chromeStub.store.sniff).toEqual({ enabled: true });
    });
    expect(document.getElementById('sniffBadge').textContent).toBe('Açık');
    expect(chromeStub.writes.some((w) => w.sniff && w.sniff.enabled === true)).toBe(true);
  });

  it('izin verilmiş eski capture ayarı "Açık" görünür', async () => {
    document.documentElement.innerHTML = optionsHtml;
    const chromeStub = fakeChrome({ granted: true });
    chromeStub.store.capture = { enabled: true, extensions: ['zip'] };
    globalThis.chrome = chromeStub.api;
    vi.resetModules();
    await import('./options.js');
    await vi.waitFor(() => {
      expect(document.getElementById('captureBadge').textContent).toBe('Açık');
    });
    expect(document.getElementById('capture-enabled').checked).toBe(true);
    expect(document.getElementById('capture-ext').value).toBe('zip');
  });
});
