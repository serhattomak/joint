import { useEffect, useState } from 'react';
import { getVersion } from '@tauri-apps/api/app';
import { invoke } from '@tauri-apps/api/core';
import { ExternalLink } from 'lucide-react';
import type { Update } from '@tauri-apps/plugin-updater';
import { ConfirmDialog } from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { SettingRow } from '@/components/ui/field';
import { Progress } from '@/components/ui/progress';
import { openExternal } from '@/lib/external';
import { writeClipboardText } from '@/lib/clipboard';
import { getHealth } from '@/lib/health';
import { describeError } from '@/lib/errors';
import {
  REPO_URL,
  RELEASES_URL,
  buildDiagnosticsReport,
  isNewerVersion,
  resetAppPreferences,
  type AppPaths,
} from '@/lib/about';
import { checkLatestRelease, type LatestRelease } from '@/lib/update';
import {
  findUpdate,
  formatBytes,
  installUpdate,
  restartApp,
  updateInfo,
  type DownloadProgress,
  type UpdateInfo,
} from '@/lib/updater';

const EMPTY_PATHS: AppPaths = {
  data: null,
  database: null,
  backups: null,
  downloads: null,
};

type UpdateState =
  | { kind: 'idle' }
  | { kind: 'checking' }
  | { kind: 'up-to-date'; version: string }
  | { kind: 'available'; update: Update; info: UpdateInfo }
  | { kind: 'downloading'; info: UpdateInfo; progress: DownloadProgress }
  | { kind: 'installed'; version: string }
  | { kind: 'none' }
  | { kind: 'manual'; release: LatestRelease }
  | { kind: 'error'; message: string };

function PathRow({ label, value }: { label: string; value: string | null }) {
  return (
    <div className="flex min-w-0 items-baseline gap-3">
      <span className="w-20 shrink-0 text-micro text-muted-foreground">{label}</span>
      <span className="min-w-0 flex-1 truncate font-mono text-micro" title={value ?? ''}>
        {value ?? 'bilinmiyor'}
      </span>
    </div>
  );
}

export function AboutSettingsTab() {
  const [version, setVersion] = useState<string | null>(null);
  const [paths, setPaths] = useState<AppPaths>(EMPTY_PATHS);
  const [pathsError, setPathsError] = useState<string | null>(null);
  const [reportMsg, setReportMsg] = useState<string | null>(null);
  const [update, setUpdate] = useState<UpdateState>({ kind: 'idle' });
  const [confirmReset, setConfirmReset] = useState(false);

  useEffect(() => {
    void getVersion()
      .then(setVersion)
      .catch(() => setVersion('bilinmiyor'));
    void Promise.all([
      invoke<string>('app_data_path'),
      invoke<string>('database_path'),
      invoke<string>('backups_path'),
      invoke<string>('get_download_dir'),
    ])
      .then(([data, database, backups, downloads]) =>
        setPaths({ data, database, backups, downloads }),
      )
      .catch((e: unknown) => setPathsError(describeError(e, 'Yollar alınamadı.')));
  }, []);

  const copyReport = async (): Promise<void> => {
    setReportMsg(null);
    const health = await getHealth();
    const text = buildDiagnosticsReport({
      version: version ?? 'bilinmiyor',
      userAgent: navigator.userAgent,
      paths,
      health,
    });
    const result = await writeClipboardText(text);
    setReportMsg(result.ok ? 'Tanılama raporu kopyalandı.' : result.error);
  };

  const checkUpdate = async (): Promise<void> => {
    setUpdate({ kind: 'checking' });
    try {
      const found = await findUpdate();
      if (!found) {
        setUpdate({ kind: 'up-to-date', version: version ?? 'bilinmiyor' });
        return;
      }
      setUpdate({ kind: 'available', update: found, info: updateInfo(found) });
    } catch (e) {
      const message = describeError(e, 'bilinmeyen hata');
      try {
        const release = await checkLatestRelease();
        if (!release) {
          setUpdate({ kind: 'none' });
          return;
        }
        if (!isNewerVersion(version ?? '0.0.0', release.tag)) {
          setUpdate({ kind: 'up-to-date', version: version ?? 'bilinmiyor' });
          return;
        }
        setUpdate({ kind: 'manual', release });
      } catch {
        setUpdate({ kind: 'error', message: `Sürüm kontrol edilemedi: ${message}` });
      }
    }
  };

  const download = async (target: Update, info: UpdateInfo): Promise<void> => {
    setUpdate({
      kind: 'downloading',
      info,
      progress: { downloaded: 0, total: null, percent: null },
    });
    try {
      await installUpdate(target, (progress) =>
        setUpdate({ kind: 'downloading', info, progress }),
      );
      setUpdate({ kind: 'installed', version: info.version });
    } catch (e) {
      setUpdate({
        kind: 'error',
        message: `Güncelleme indirilemedi: ${describeError(e, 'bilinmeyen hata')}`,
      });
    }
  };

  const restart = async (): Promise<void> => {
    try {
      await restartApp();
    } catch (e) {
      setUpdate({
        kind: 'error',
        message: `Yeniden başlatılamadı: ${describeError(e, 'bilinmeyen hata')}`,
      });
    }
  };

  const updateButtonLabel =
    update.kind === 'checking'
      ? 'Denetleniyor…'
      : update.kind === 'error'
        ? 'Yeniden dene'
        : update.kind === 'up-to-date'
          ? 'Yeniden denetle'
          : 'Güncellemeyi denetle';

  return (
    <div className="flex flex-col gap-4">
      <div className="settings-card flex flex-col divide-y divide-border/70 p-4">
        <SettingRow label="Sürüm" hint="Kurulum paketiyle aynı sürüm kaynağından gelir.">
          <span className="font-mono text-sm" data-num>
            {version ?? '…'}
          </span>
        </SettingRow>
        <SettingRow
          label="Kaynak ve sürüm notları"
          hint="Yeni sürümler GitHub Releases üzerinde yayınlanır."
        >
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="outline" size="sm" onClick={() => void openExternal(REPO_URL)}>
              <ExternalLink className="size-3.5" /> GitHub deposu
            </Button>
            <Button variant="outline" size="sm" onClick={() => void openExternal(RELEASES_URL)}>
              <ExternalLink className="size-3.5" /> Sürüm notları
            </Button>
          </div>
        </SettingRow>
      </div>

      <div className="settings-card flex flex-col gap-3 p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h3 className="text-sm font-medium">Güncelleme</h3>
            <p className="text-micro text-muted-foreground">
              İmzalı güncelleme paketini denetler, indirir ve kurar. Kurulum bitince
              uygulama yeniden başlatılır.
            </p>
          </div>
          {update.kind === 'available' ? (
            <Button size="sm" onClick={() => void download(update.update, update.info)}>
              İndir ve kur
            </Button>
          ) : update.kind === 'downloading' ? (
            <Button size="sm" disabled>
              İndiriliyor…
            </Button>
          ) : update.kind === 'installed' ? (
            <Button size="sm" onClick={() => void restart()}>
              Yeniden başlat
            </Button>
          ) : (
            <Button
              variant="outline"
              size="sm"
              onClick={() => void checkUpdate()}
              disabled={update.kind === 'checking' || version === null}
            >
              {updateButtonLabel}
            </Button>
          )}
        </div>

        {update.kind === 'checking' && (
          <p className="text-xs text-muted-foreground">Sürüm denetleniyor…</p>
        )}
        {update.kind === 'up-to-date' && (
          <p className="text-xs text-muted-foreground">
            Güncel görünüyorsun (sürüm <span className="font-mono">{update.version}</span>).
          </p>
        )}
        {update.kind === 'none' && (
          <p className="text-xs text-muted-foreground">
            Henüz yayınlanmış bir sürüm yok. Sürüm notları sayfasını izleyebilirsin.
          </p>
        )}
        {update.kind === 'error' && (
          <p className="text-xs text-destructive">{update.message}</p>
        )}
        {update.kind === 'manual' && (
          <div className="flex flex-col gap-2 rounded-lg border border-border bg-muted/30 p-3">
            <p className="text-sm font-medium">Otomatik güncelleme paketi bulunamadı</p>
            <p className="text-micro text-muted-foreground">
              GitHub'da yayınlanan sürüm:{' '}
              <span className="font-mono" data-num>
                {update.release.tag}
              </span>
              . Bu sürüm için imzalı updater paketi yok; kurulumu GitHub'dan elle
              yapabilirsin.
            </p>
            {update.release.notes.trim() && (
              <div className="max-h-48 overflow-y-auto whitespace-pre-wrap rounded-md border border-border/60 bg-background/60 p-2 text-xs text-muted-foreground">
                {update.release.notes.trim()}
              </div>
            )}
            <div>
              <Button
                size="sm"
                variant="outline"
                onClick={() => void openExternal(update.release.url)}
              >
                Sürüm notlarını GitHub'da aç
              </Button>
            </div>
          </div>
        )}
        {update.kind === 'available' && (
          <div className="flex flex-col gap-2 rounded-lg border border-border bg-muted/30 p-3">
            <p className="text-sm font-medium">
              Yeni sürüm var:{' '}
              <span className="font-mono" data-num>
                {update.info.version}
              </span>
            </p>
            <p className="text-micro text-muted-foreground">
              Bu kurulum {update.info.currentVersion}. Paket Tauri güncelleme imzasıyla
              doğrulanır; indirme ve kurulum uygulama içinde yapılır.
            </p>
            {update.info.notes && (
              <div className="max-h-48 overflow-y-auto whitespace-pre-wrap rounded-md border border-border/60 bg-background/60 p-2 text-xs text-muted-foreground">
                {update.info.notes}
              </div>
            )}
          </div>
        )}
        {update.kind === 'downloading' && (
          <div className="flex flex-col gap-2 rounded-lg border border-border bg-muted/30 p-3">
            <p className="text-sm font-medium">
              Güncelleme indiriliyor:{' '}
              <span className="font-mono" data-num>
                {update.info.version}
              </span>
            </p>
            <Progress value={update.progress.percent ?? 0} label="Güncelleme indiriliyor" />
            <p className="text-micro text-muted-foreground" data-num>
              {update.progress.total
                ? `${formatBytes(update.progress.downloaded)} / ${formatBytes(update.progress.total)}`
                : `${formatBytes(update.progress.downloaded)} indirildi`}
            </p>
            <p className="text-micro text-muted-foreground">
              Kurulum başladığında uygulama kapanabilir; yeniden açtığında yeni sürüm hazır
              olur.
            </p>
          </div>
        )}
        {update.kind === 'installed' && (
          <p className="text-xs text-muted-foreground">
            Güncelleme kuruldu.{' '}
            <span className="font-mono" data-num>
              {update.version}
            </span>{' '}
            sürümü yeniden başlatınca açılır.
          </p>
        )}
      </div>

      <div className="settings-card flex flex-col gap-2 p-4">
        <h3 className="text-sm font-medium">Veri ve klasörler</h3>
        <p className="text-micro text-muted-foreground">
          Arşiv, yedekler ve indirilen medya bu yollarda yaşar. Uygulamayı kaldırmak
          bu dosyaları silmez.
        </p>
        <div className="mt-1 flex flex-col gap-1.5">
          <PathRow label="Veri" value={paths.data} />
          <PathRow label="Veritabanı" value={paths.database} />
          <PathRow label="Yedekler" value={paths.backups} />
          <PathRow label="İndirmeler" value={paths.downloads} />
        </div>
        {pathsError && <p className="text-xs text-destructive">{pathsError}</p>}
      </div>

      <div className="settings-card flex flex-col divide-y divide-border/70 p-4">
        <SettingRow
          label="Tanılama raporunu kopyala"
          hint="Sürüm, yollar ve bileşen durumlarını metin olarak panoya yazar."
        >
          <Button variant="outline" size="sm" onClick={() => void copyReport()}>
            Kopyala
          </Button>
        </SettingRow>
        <SettingRow
          label="Varsayılana dön"
          hint="Yalnız uygulama tercihlerini sıfırlar; arşiv, veritabanı ve dosyalar korunur."
        >
          <Button variant="outline" size="sm" onClick={() => setConfirmReset(true)}>
            Sıfırla
          </Button>
        </SettingRow>
        {reportMsg && <p className="pt-2 text-xs text-muted-foreground">{reportMsg}</p>}
      </div>

      <p className="text-micro text-muted-foreground">
        Kurulum paketi Authenticode ile kod imzalı değil; Windows SmartScreen "bilinmeyen
        yayıncı" uyarısı gösterebilir. Güncelleme paketleri Tauri güncelleme imzasıyla
        doğrulanır; bu, Authenticode kod imzası değildir.
      </p>

      <ConfirmDialog
        open={confirmReset}
        onOpenChange={setConfirmReset}
        title="Tercihler sıfırlansın mı?"
        description={
          <>
            Tema, görünüm, sayfa boyutu, pano izleme ve asistan tercihleri varsayılana
            döner. Arşiv, veritabanı, yedekler ve indirilen dosyalar silinmez. Sayfa
            yeniden yüklenecek.
          </>
        }
        confirmLabel="Sıfırla"
        onConfirm={() => {
          resetAppPreferences();
          window.location.reload();
        }}
      />
    </div>
  );
}
