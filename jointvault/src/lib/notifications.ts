import { invoke } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';

/**
 * İşletim sistemi bildirimi — tek kanal. Web Notification API'si kullanılır
 * (yeni paket yok); WebView2 bildirimi kurulamazsa `notify` sessizce `false`
 * döner ve çağıran uygulama içi `Notice`'e düşer. İzin yalnız bir kez istenir:
 * `requestPermission` tarayıcıda yalnız `default` durumunda sorar.
 */
export function requestNotificationPermission(): void {
  if (typeof window === 'undefined' || typeof Notification === 'undefined') return;
  if (Notification.permission === 'default') {
    void Notification.requestPermission().catch(() => undefined);
  }
}

/**
 * Bildirimi kurar. Dönüş: bildirim gerçekten kuruldu mu? `false` ise çağıran
 * uygulama içi Notice gösterir (izin yok, API yok ya da WebView reddetti).
 * Tıklama pencereyi öne getirir; `onClick` varsa ardından çalışır.
 */
export function notify(title: string, body: string, onClick?: () => void): boolean {
  if (typeof window === 'undefined' || typeof Notification === 'undefined') return false;
  if (Notification.permission !== 'granted') return false;
  try {
    const n = new Notification(title, { body, icon: '/favicon.svg' });
    n.onclick = () => {
      try {
        // Windows ön plan kısıtı için Rust tarafındaki raise_main_window:
        // gizli/tepside pencereyi gösterir, öne getirir, odağı verir.
        void invoke('show_main_window').catch(() => undefined);
      } catch {
        /* Tauri bağlamı yoksa (test/tarayıcı) yutulur. */
      }
      try {
        void getCurrentWindow().setFocus().catch(() => undefined);
      } catch {
        /* Tauri bağlamı yoksa (test/tarayıcı) pencere odağı yutulur. */
      }
      try {
        window.focus();
      } catch {
        /* odak çağrısı desteklenmiyorsa yutulur */
      }
      onClick?.();
    };
    return true;
  } catch {
    // WebView2 bazı sürümlerde Notification kurucusunu reddeder: sessiz düş.
    return false;
  }
}

export interface DownloadNotification {
  title: string;
  body: string;
}

/** İndirme bitiş/hata bildirimi metni (Türkçe, adı taşır). */
export function downloadNotification(kind: 'done' | 'error', name: string): DownloadNotification {
  return kind === 'done'
    ? { title: 'İndirme tamamlandı', body: `${name} indirildi.` }
    : { title: 'İndirme başarısız', body: `${name} indirilemedi.` };
}
