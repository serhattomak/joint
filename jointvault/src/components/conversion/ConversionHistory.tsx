import { useCallback, useEffect, useState } from 'react';
import { FileX, FolderOpen, History, RotateCcw, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Stamp, type StampState } from '@/components/ui/stamp';
import { ConfirmDialog } from '@/components/ui/alert-dialog';
import { useNotice } from '@/components/ui/notice';
import { clearConversionHistory, listConversionHistory } from '@/lib/db/client';
import type { ConversionJobRow, ConversionStatus } from '@/lib/db/types';
import {
  formatJobDuration,
  historyRowView,
  jobKindLabel,
  jobSettingsSummary,
} from '@/lib/media-jobs';
import { basenameOf } from '@/lib/convert-path';
import { inspectExistingPaths } from '@/lib/conversion-run';
import { useOpenTarget } from '@/lib/open-target';

const STATUS_STAMP: Record<ConversionStatus, StampState> = {
  done: 'converted',
  error: 'error',
  cancelled: 'none',
};

const DATE_FORMAT = new Intl.DateTimeFormat('tr-TR', { dateStyle: 'short' });
const TIME_FORMAT = new Intl.DateTimeFormat('tr-TR', { timeStyle: 'short' });

interface ConversionHistoryProps {
  refreshKey: number;
  /** Boşsa tüm türler listelenir. */
  kinds?: string[];
  title?: string;
  description?: string;
  emptyTitle?: string;
  emptyText?: string;
  rerunLabel?: string;
  onRerun?: (row: ConversionJobRow) => void;
}

function statusLabel(row: ConversionJobRow): string {
  if (row.status === 'done') return row.job_kind === 'convert' ? 'dönüştürüldü' : 'tamamlandı';
  if (row.status === 'error') return 'hata';
  return 'iptal';
}

/*
 * Tek geçmiş yüzeyi: Dönüştürücü ve Araçlar aynı `conversion_jobs`
 * satırlarını tür süzmesiyle okur. Eksik çıktı/kaynak gizlenmez; satırda
 * "çıktı silinmiş" / "kaynak silinmiş" olarak söylenir.
 */
export function ConversionHistory({
  refreshKey,
  kinds,
  title = 'Dönüşüm geçmişi',
  description = 'Son 50 iş; uygulama yeniden açıldığında da kalır.',
  emptyTitle = 'Henüz iş yok',
  emptyText = 'Bir dosya işlediğinde iş burada listelenir; çıktıyı tek tıkla klasöründe gösterebilirsin.',
  rerunLabel = 'Tekrar çalıştır',
  onRerun,
}: ConversionHistoryProps) {
  const notice = useNotice();
  const { reveal } = useOpenTarget();
  const [rows, setRows] = useState<ConversionJobRow[]>([]);
  const [existing, setExisting] = useState<Set<string> | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);

  const load = useCallback(async (): Promise<void> => {
    setLoading(true);
    setFailed(false);
    try {
      const next = await listConversionHistory(50, kinds);
      setRows(next);
      const paths = [
        ...new Set(next.flatMap((row) => [...row.inputs, ...row.output_paths])),
      ];
      setExisting(await inspectExistingPaths(paths));
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  }, [kinds]);

  useEffect(() => {
    void load();
  }, [load, refreshKey]);

  const clear = async (): Promise<void> => {
    try {
      await clearConversionHistory(kinds);
      setRows([]);
      setExisting(new Set());
      notice.push({ text: 'Geçmiş temizlendi.', tone: 'info' });
    } catch {
      notice.push({ text: 'Geçmiş temizlenemedi.', tone: 'error' });
    }
  };

  return (
    <section className="settings-card flex flex-col">
      <header className="flex items-center justify-between gap-3 border-b border-border/70 p-4">
        <div>
          <h3 className="text-sm font-medium">{title}</h3>
          <p className="text-micro text-muted-foreground">{description}</p>
        </div>
        <Button
          variant="destructive"
          size="sm"
          onClick={() => setConfirmOpen(true)}
          disabled={rows.length === 0}
        >
          <Trash2 /> Geçmişi temizle
        </Button>
      </header>

      {loading ? (
        <div className="flex flex-col gap-2 p-4" aria-label="Geçmiş yükleniyor">
          <span className="skeleton-paper h-9 w-full rounded-sm" />
          <span className="skeleton-paper h-9 w-full rounded-sm" />
          <span className="skeleton-paper h-9 w-2/3 rounded-sm" />
        </div>
      ) : failed ? (
        <div className="flex flex-col items-center gap-2 px-4 py-10 text-center">
          <History className="size-7 text-muted-foreground" />
          <p className="text-title">Geçmiş okunamadı</p>
          <p className="text-sm text-muted-foreground">Veritabanına erişilemedi.</p>
          <Button variant="outline" size="sm" onClick={() => void load()}>
            Yeniden dene
          </Button>
        </div>
      ) : rows.length === 0 ? (
        <div className="flex flex-col items-center gap-2 px-4 py-10 text-center">
          <History className="size-7 text-muted-foreground" />
          <p className="text-title">{emptyTitle}</p>
          <p className="max-w-[38ch] text-sm text-muted-foreground">{emptyText}</p>
        </div>
      ) : (
        <ul className="flex flex-col divide-y divide-border/70">
          {rows.map((row) => {
            const view = historyRowView(row, existing);
            const output = view.output;
            const inputMissing = view.inputMissing;
            const outputMissing = view.outputMissing;
            const settings = jobSettingsSummary(row);
            const meta = view.meta;
            const duration = formatJobDuration(row.duration_ms);
            return (
              <li key={row.id} className="flex items-center gap-2 px-3 py-2.5 sm:px-4">
                <Stamp state={STATUS_STAMP[row.status]} className="w-[112px] shrink-0">
                  {statusLabel(row)}
                </Stamp>
                <div className="flex min-w-0 flex-1 flex-col">
                  <span className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1">
                    <span className="truncate text-sm" title={row.inputs.join('\n')}>
                      {view.sourceLabel}
                    </span>
                    <Badge variant="outline">{jobKindLabel(row.job_kind)}</Badge>
                    <Badge variant="outline">.{row.target}</Badge>
                    {inputMissing && (
                      <Badge variant="outline" className="text-muted-foreground">
                        kaynak silinmiş
                      </Badge>
                    )}
                  </span>
                  <span
                    className={`truncate text-2xs text-muted-foreground ${
                      row.status === 'error' ? '' : 'font-mono'
                    }`}
                    title={output ?? meta}
                  >
                    {meta}
                  </span>
                  {(settings || duration !== '—') && (
                    <span className="truncate text-2xs text-muted-foreground" title={settings}>
                      {settings}
                      {settings && duration !== '—' ? ' · ' : ''}
                      {duration !== '—' ? duration : ''}
                    </span>
                  )}
                </div>
                {output && outputMissing && (
                  <span
                    className="flex shrink-0 items-center gap-1 text-2xs text-muted-foreground"
                    title={output}
                  >
                    <FileX className="size-3.5" aria-hidden />
                    çıktı silinmiş
                  </span>
                )}
                {output && !outputMissing && (
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    onClick={() => reveal(output)}
                    aria-label={`${basenameOf(output)} dosyasını klasörde göster`}
                    title="Klasörde göster"
                  >
                    <FolderOpen />
                  </Button>
                )}
                {onRerun && (
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    onClick={() => onRerun(row)}
                    aria-label={`${basenameOf(row.input_path)} işini yeniden çalıştır`}
                    title={rerunLabel}
                  >
                    <RotateCcw />
                  </Button>
                )}
                <span
                  data-num
                  className="flex w-[74px] shrink-0 flex-col items-end font-mono text-2xs text-muted-foreground"
                >
                  <span>{DATE_FORMAT.format(new Date(row.created_at))}</span>
                  <span>{TIME_FORMAT.format(new Date(row.created_at))}</span>
                </span>
              </li>
            );
          })}
        </ul>
      )}

      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title="Geçmiş silinsin mi?"
        description="Yalnızca bu listedeki geçmiş kayıtları silinir; üretilen dosyalar diskte kalır."
        confirmLabel="Temizle"
        onConfirm={() => {
          setConfirmOpen(false);
          void clear();
        }}
      />
    </section>
  );
}
