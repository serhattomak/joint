import { useEffect } from 'react';
import { listen } from '@tauri-apps/api/event';
import { useNotice } from '@/components/ui/notice';
import { readClipboardText } from '@/lib/clipboard';
import { saveClipboardUrl } from '@/lib/clipboard-save';
import { pauseAllActiveDownloads } from '@/lib/downloads';
import { describeError } from '@/lib/errors';

/*
 * Tepsideki hızlı eylemlerin ön yüz ucu. Rust menüsü olay yayar; burada
 * MEVCUT hatlar çağrılır: pano kaydetme `clipboard-save.ts`, duraklatma P0-4
 * `paused` hattı. Yeni bir kayıt/indirme hattı yoktur.
 */
export function TrayActions({ onSaved }: { onSaved: () => void }) {
  const notice = useNotice();

  useEffect(() => {
    const saveFromClipboard = async (): Promise<void> => {
      const read = await readClipboardText();
      if (!read.ok) {
        notice.push({ text: read.error, tone: 'error' });
        return;
      }
      try {
        const result = await saveClipboardUrl(read.text);
        if (result.status === 'saved') {
          onSaved();
          notice.push({ text: 'Panodan arşive kaydedildi.', tone: 'ok' });
        } else if (result.status === 'exists') {
          notice.push({ text: 'Bu bağlantı zaten arşivde.', tone: 'info' });
        } else {
          notice.push({ text: 'Panoda kaydedilecek bir bağlantı yok.', tone: 'info' });
        }
      } catch (e) {
        notice.push({ text: describeError(e, 'Panodan kaydedilemedi.'), tone: 'error' });
      }
    };

    const pauseAll = async (): Promise<void> => {
      try {
        const result = await pauseAllActiveDownloads();
        const total = result.turbo + result.vault;
        if (total === 0) {
          notice.push({ text: 'Duraklatılacak iş yok.', tone: 'info' });
        } else if (result.failed > 0) {
          notice.push({
            text: `${total} iş duraklatıldı, ${result.failed} iş duraklatılamadı.`,
            tone: 'error',
          });
        } else {
          notice.push({ text: `${total} iş duraklatıldı.`, tone: 'ok' });
        }
      } catch (e) {
        notice.push({ text: describeError(e, 'İndirmeler duraklatılamadı.'), tone: 'error' });
      }
    };

    const unlistenSave = listen('jv-tray-clipboard-save', () => {
      void saveFromClipboard();
    });
    const unlistenPause = listen('jv-tray-pause-downloads', () => {
      void pauseAll();
    });
    return () => {
      void unlistenSave.then((unlisten) => unlisten());
      void unlistenPause.then((unlisten) => unlisten());
    };
  }, [notice, onSaved]);

  return null;
}
