import { useEffect, useState } from 'react';
import { getVersion } from '@tauri-apps/api/app';
import { invoke } from '@tauri-apps/api/core';
import { ExternalLink } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { SettingRow } from '@/components/ui/field';
import { openExternal } from '@/lib/external';
import { writeClipboardText } from '@/lib/clipboard';
import { getHealth } from '@/lib/health';
import { describeError } from '@/lib/errors';
import {
  REPO_URL,
  RELEASES_URL,
  buildDiagnosticsReport,
  type AppPaths,
} from '@/lib/about';

const EMPTY_PATHS: AppPaths = {
  data: null,
  database: null,
  backups: null,
  downloads: null,
};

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
        {reportMsg && <p className="pt-2 text-xs text-muted-foreground">{reportMsg}</p>}
      </div>

      <p className="text-micro text-muted-foreground">
        Kurulum paketi kod imzalı değil; Windows SmartScreen "bilinmeyen yayıncı"
        uyarısı gösterebilir. Uygulama imzalı otomatik güncelleme yapmaz.
      </p>
    </div>
  );
}
