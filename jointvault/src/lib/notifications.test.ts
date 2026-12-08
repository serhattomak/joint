// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { downloadNotification, notify } from './notifications';

/*
 * Bildirim sözleşmesi: metinler Türkçe ve indirilen adı taşır; OS bildirimi
 * yalnız izin verilmişse kurulur, izin yoksa `false` döner ve çağıran uygulama
 * içi Notice'e düşer. Tıklama pencereyi öne getirir ve isteğe bağlı eylemi
 * çalıştırır.
 */

describe('downloadNotification', () => {
  it('başarı ve hata metni Türkçe ve adı taşır', () => {
    const done = downloadNotification('done', 'video.mp4');
    expect(`${done.title} ${done.body}`).toContain('indirildi');
    expect(done.body).toContain('video.mp4');

    const error = downloadNotification('error', 'video.mp4');
    expect(`${error.title} ${error.body}`).toContain('indirilemedi');
    expect(error.body).toContain('video.mp4');
  });
});

describe('notify', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('izin yoksa sessizce false döner (uygulama içi Notice devralır)', () => {
    class DeniedNotification {
      static permission = 'denied';
      constructor() {
        throw new Error('kurulmamalı');
      }
    }
    vi.stubGlobal('Notification', DeniedNotification);

    expect(notify('Başlık', 'Gövde')).toBe(false);
  });

  it('izin varsa bildirimi kurar; tıklama eylemi çalıştırır', () => {
    let options: NotificationOptions | undefined;
    const created: { instance: { onclick: (() => void) | null } | null } = { instance: null };

    class FakeNotification {
      static permission = 'granted';
      onclick: (() => void) | null = null;
      constructor(_title: string, opts?: NotificationOptions) {
        options = opts;
        created.instance = this;
      }
    }
    vi.stubGlobal('Notification', FakeNotification);

    const onClick = vi.fn();
    expect(notify('İndirme tamamlandı', 'video.mp4 indirildi.', onClick)).toBe(true);
    expect(options?.body).toBe('video.mp4 indirildi.');
    expect(options?.icon).toBe('/favicon.svg');

    created.instance?.onclick?.();
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('Notification hiç yoksa false döner', () => {
    vi.stubGlobal('Notification', undefined);
    expect(notify('Başlık', 'Gövde')).toBe(false);
  });
});
