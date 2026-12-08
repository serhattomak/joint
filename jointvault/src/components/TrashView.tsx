import { useCallback, useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight, PackageOpen, RotateCcw, Trash2, TriangleAlert } from 'lucide-react';
import { ConfirmDialog } from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { useNotice } from '@/components/ui/notice';
import { PageSurface } from '@/components/ui/page-surface';
import { emptyTrash, listTrashPage, purgeItem, restoreItems } from '@/lib/db/client';
import type { Item } from '@/lib/db/types';
import { describeError } from '@/lib/errors';
import { PLATFORM_META, type Platform } from '@/lib/platform';

/*
 * Çöp sayfası — silinen kayıtların tek adresi. Silme çöpe taşır (yumuşak);
 * buradan "Geri al" arşive döndürür, "Kalıcı sil" ve "Çöpü boşalt" onaylıdır
 * ve geri alınamaz. Otomatik temizlik yok: çöp yalnız elle boşaltılır
 * (veri kaybı riski taşır, PRODUCT.md kararı).
 */

const PAGE_SIZE = 100;

const formatStamp = (iso: string | null): string =>
  iso ? new Date(iso).toLocaleString('tr-TR') : '';

/** Boş durum: öğretir (DESIGN · Empty states) — ayrı exports ile test edilir. */
export function TrashEmptyState() {
  return (
    <div className="animate-rise flex flex-col items-center gap-3 py-20 text-center">
      <PackageOpen className="size-7 text-muted-foreground" strokeWidth={1.5} />
      <div className="flex flex-col gap-1">
        <p className="text-title">Çöp boş</p>
        <p className="max-w-[46ch] text-sm text-muted-foreground">
          Silinen kayıtlar burada durur. Arşivden bir kaydı sildiğinde ona buradan geri dönebilirsin.
        </p>
      </div>
    </div>
  );
}

interface TrashRowsProps {
  rows: Item[];
  onRestore: (id: string) => void;
  onPurge: (item: Item) => void;
}

/** Satır listesi: saf bileşen (veri yükleme TrashView'de) — test edilen parça. */
export function TrashRows({ rows, onRestore, onPurge }: TrashRowsProps) {
  return (
    <div className="settings-card animate-rise flex flex-col divide-y divide-border/70 overflow-hidden">
      {rows.map((item) => {
        const platform = PLATFORM_META[item.platform as Platform] ?? PLATFORM_META.other;
        return (
          <div key={item.id} className="flex items-center gap-3 px-4 py-2.5">
            <span className={`size-2 shrink-0 rounded-full ${platform.dot}`} aria-hidden />
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium">{item.title ?? item.url}</p>
              <p className="truncate text-micro text-muted-foreground">
                {platform.label} · {item.url}
              </p>
            </div>
            {/* Sağ bloklar sabit genişlik: satır hizası kaymaz (DESIGN). */}
            <span className="w-[128px] shrink-0 text-right text-2xs text-muted-foreground" data-num>
              {formatStamp(item.deleted_at)}
            </span>
            <div className="flex w-[180px] shrink-0 items-center justify-end gap-1">
              <Button variant="ghost" size="sm" onClick={() => onRestore(item.id)}>
                <RotateCcw /> Geri al
              </Button>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => onPurge(item)}
                className="text-destructive hover:text-destructive"
              >
                <Trash2 /> Kalıcı sil
              </Button>
            </div>
          </div>
        );
      })}
    </div>
  );
}

export function TrashView({ refreshKey }: { refreshKey?: number }) {
  const notice = useNotice();
  const [rows, setRows] = useState<Item[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(0);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [pendingPurge, setPendingPurge] = useState<Item | null>(null);
  const [emptyConfirm, setEmptyConfirm] = useState(false);

  const load = useCallback(
    async (p: number): Promise<void> => {
      try {
        const res = await listTrashPage(PAGE_SIZE, p * PAGE_SIZE);
        setRows(res.rows);
        setTotal(res.total);
        setError(null);
        setLoaded(true);
      } catch (e) {
        setError(describeError(e, 'Çöp yüklenemedi.'));
        setLoaded(true);
      }
    },
    [],
  );

  useEffect(() => {
    // İskelet yalnız ilk açılışta; sayfa/gezinme değişiminde eski satırlar
    // yerinde kalır (ItemGrid ile aynı tokluk hissi).
    void load(page);
  }, [load, page, refreshKey]);

  const restore = useCallback(
    async (id: string): Promise<void> => {
      setBusy(true);
      try {
        await restoreItems([id]);
        notice.push({ text: 'Kayıt arşive geri döndü.', tone: 'ok' });
        // Son sayfa boşaldıysa bir adım geri.
        setPage((p) => (total - 1 <= p * PAGE_SIZE && p > 0 ? p - 1 : p));
        await load(page);
      } catch (e) {
        notice.push({ text: describeError(e, 'Kayıt geri alınamadı.'), tone: 'error' });
      } finally {
        setBusy(false);
      }
    },
    [load, notice, page, total],
  );

  const purge = useCallback(async (): Promise<void> => {
    if (!pendingPurge) return;
    setBusy(true);
    try {
      await purgeItem(pendingPurge.id);
      setPendingPurge(null);
      notice.push({ text: 'Kayıt kalıcı olarak silindi.', tone: 'info' });
      setPage((p) => (total - 1 <= p * PAGE_SIZE && p > 0 ? p - 1 : p));
      await load(page);
    } catch (e) {
      notice.push({ text: describeError(e, 'Kayıt silinemedi.'), tone: 'error' });
    } finally {
      setBusy(false);
    }
  }, [load, notice, page, pendingPurge, total]);

  const empty = useCallback(async (): Promise<void> => {
    setBusy(true);
    try {
      await emptyTrash();
      notice.push({ text: 'Çöp boşaltıldı.', tone: 'info' });
      setPage(0);
      await load(0);
    } catch (e) {
      notice.push({ text: describeError(e, 'Çöp boşaltılamadı.'), tone: 'error' });
    } finally {
      setBusy(false);
    }
  }, [load, notice]);

  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  return (
    <PageSurface
      icon={<Trash2 />}
      title="Çöp"
      description="Silinen kayıtlar burada durur; geri alabilir veya kalıcı silebilirsin."
      actions={
        total > 0 ? (
          <Button variant="outline" size="sm" disabled={busy} onClick={() => setEmptyConfirm(true)}>
            <Trash2 /> Çöpü boşalt
          </Button>
        ) : undefined
      }
    >
      <div className="flex flex-col gap-4">
        {error ? (
          <div className="animate-rise flex flex-col items-center gap-3 py-20 text-center">
            <TriangleAlert className="size-7 text-destructive" strokeWidth={1.5} />
            <div className="flex flex-col gap-1">
              <p className="text-title">Çöp yüklenemedi</p>
              <p className="max-w-[46ch] text-sm text-muted-foreground">{error}</p>
            </div>
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                setError(null);
                setLoaded(false);
                void load(page);
              }}
            >
              Yeniden dene
            </Button>
          </div>
        ) : !loaded ? (
          <div className="settings-card flex flex-col divide-y divide-border/70">
            {Array.from({ length: 4 }).map((_, i) => (
              <div key={i} className="record-band skeleton-paper" />
            ))}
          </div>
        ) : rows.length === 0 ? (
          <TrashEmptyState />
        ) : (
          <>
            <TrashRows
              rows={rows}
              onRestore={(id) => void restore(id)}
              onPurge={(item) => setPendingPurge(item)}
            />
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
              <span data-num>{total} kayıt</span>
              <div className="flex items-center gap-1">
                <Button
                  variant="ghost"
                  size="icon-sm"
                  onClick={() => setPage((p) => Math.max(0, p - 1))}
                  disabled={page === 0}
                  aria-label="Önceki sayfa"
                >
                  <ChevronLeft />
                </Button>
                <span data-num>
                  {page + 1}/{pages}
                </span>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  onClick={() => setPage((p) => Math.min(pages - 1, p + 1))}
                  disabled={page >= pages - 1}
                  aria-label="Sonraki sayfa"
                >
                  <ChevronRight />
                </Button>
              </div>
            </div>
          </>
        )}
      </div>

      <ConfirmDialog
        open={pendingPurge !== null}
        onOpenChange={(o) => {
          if (!o) setPendingPurge(null);
        }}
        title="Bu kayıt kalıcı silinsin mi?"
        description={`"${pendingPurge?.title ?? pendingPurge?.url ?? ''}" çöpten kalıcı olarak silinir. Bu işlem geri alınamaz.`}
        confirmLabel="Kalıcı sil"
        onConfirm={() => void purge()}
      />
      <ConfirmDialog
        open={emptyConfirm}
        onOpenChange={setEmptyConfirm}
        title="Çöp boşaltılsın mı?"
        description={`${total} kayıt çöpten kalıcı olarak silinir. Bu işlem geri alınamaz.`}
        confirmLabel="Çöpü boşalt"
        onConfirm={() => void empty()}
      />
    </PageSurface>
  );
}
