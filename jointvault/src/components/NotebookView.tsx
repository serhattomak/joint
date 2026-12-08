import { useCallback, useEffect, useMemo, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { BookOpen, Code2, Download, FileText, FileWarning, Printer, RefreshCw, Tag as TagIcon, X } from 'lucide-react';
import {
  getAllTagsByItem,
  listCategoriesWithCounts,
  listNotebookItems,
  getCategorySummary,
  saveCategorySummary,
  type CategoryWithCount,
  type NotebookItemRow,
} from '@/lib/db/client';
import type { Item, Tag } from '@/lib/db/types';
import { getAiStatus, isAiEnabled, summarizeCategory } from '@/lib/ai';
import { parseArticleImages } from '@/lib/scraper';
import { buildNumericSummary, extractLinks } from '@/lib/notebook';
import { renderNotebookHtml, renderNotebookMarkdown, slugify, type NotebookExportInput } from '@/lib/notebook-export';
import { categoryPathOf } from '@/lib/category-depth';
import { openExternal } from '@/lib/external';
import { categoryTreeOf } from '@/lib/taxonomy-view';
import { CategoryTree } from '@/components/CategoryTree';
import { Button } from '@/components/ui/button';
import { Textarea, Input } from '@/components/ui/input';
import { ConfirmDialog } from '@/components/ui/alert-dialog';
import { Menu, MenuContent, MenuItem, MenuTrigger } from '@/components/ui/menu';
import { useNotice } from '@/components/ui/notice';

/**
 * Defter: kategori başına okunabilir sayfa. Sol kategori listesi, sağ
 * kayıt blokları (tam metin + görsel + bağlantılar + etiketler) ve üstte
 * kalıcı LLM özeti. Veri DB'den canlı türetilir; kalıcı olan yalnız özet.
 */

const PAGE_SIZE = 48;
/** Dışa aktarma tüm kategoriyi kapsar; bellek sınırı için tek sorguda 5000 kayıt. */
const EXPORT_LIMIT = 5000;

interface NotebookViewProps {
  refreshKey?: number;
  onOpenItem: (item: Item) => void;
  /** "Kategorilendir" yönlendirmesi: Ayarlar → AI sekmesi. */
  onOpenSettings?: () => void;
}

type SortDir = 'new' | 'old';

const trDate = (iso: string): string => {
  try {
    return new Date(iso).toLocaleDateString('tr-TR');
  } catch {
    return iso;
  }
};

export function NotebookView({ refreshKey = 0, onOpenItem, onOpenSettings }: NotebookViewProps) {
  const [categories, setCategories] = useState<CategoryWithCount[] | null>(null);
  const [uncategorizedCount, setUncategorizedCount] = useState(0);
  const [selected, setSelected] = useState<string | null>(null);
  const [sort, setSort] = useState<SortDir>('new');
  const [page, setPage] = useState(0);
  const [loadState, setLoadState] = useState<'loading' | 'empty' | 'error' | 'ok'>('loading');
  const [rows, setRows] = useState<NotebookItemRow[] | null>(null);
  const [total, setTotal] = useState(0);
  const [tagsByItem, setTagsByItem] = useState<Record<string, Tag[]>>({});
  const [summary, setSummary] = useState<string | null>(null);
  const [summaryModel, setSummaryModel] = useState<string | null>(null);
  const [summaryEditing, setSummaryEditing] = useState(false);
  const [summaryDraft, setSummaryDraft] = useState('');
  const [confirmAiOpen, setConfirmAiOpen] = useState(false);
  const [summaryBusy, setSummaryBusy] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [query, setQuery] = useState('');
  const [appliedQuery, setAppliedQuery] = useState('');
  const [aiReady, setAiReady] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);
  const notice = useNotice();

  const reloadLists = useCallback(async (): Promise<void> => {
    setLoadState('loading');
    setError(null);
    try {
      const [cats, uncat] = await Promise.all([
        listCategoriesWithCounts(),
        listNotebookItems(null, 1, 0).then((r) => r.total),
      ]);
      setCategories(cats);
      setUncategorizedCount(uncat);
    } catch (e) {
      setError(typeof e === 'string' ? e : e instanceof Error ? e.message : 'Listeler yüklenemedi.');
      setLoadState('error');
    }
  }, []);

  useEffect(() => {
    void reloadLists();
  }, [reloadLists, refreshKey]);

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  const reloadPage = useCallback(async (): Promise<void> => {
    setLoadState('loading');
    setError(null);
    try {
      // Sayfa kapsamı (seçilen kategori + TÜM torunları) `listNotebookItems`
      // içindeki `resolveCategoryFilterIds` ile SQL'de genişler; buraya
      // istemci tarafı bir torun toplama EKLEME — çift kural drift eder.
      const [res, tags, summaryRow] = await Promise.all([
        listNotebookItems(selected, PAGE_SIZE, page * PAGE_SIZE, sort, appliedQuery),
        getAllTagsByItem(),
        selected ? getCategorySummary(selected) : Promise.resolve(null),
      ]);
      setRows(res.rows);
      setTotal(res.total);
      setTagsByItem(tags);
      setSummary(summaryRow?.summary ?? null);
      setSummaryModel(summaryRow?.model ?? null);
      setLoadState(res.rows.length === 0 ? 'empty' : 'ok');
    } catch (e) {
      setError(typeof e === 'string' ? e : e instanceof Error ? e.message : 'Sayfa yüklenemedi.');
      setLoadState('error');
    }
  }, [selected, page, sort, appliedQuery]);

  useEffect(() => {
    void reloadPage();
  }, [reloadPage, refreshKey]);

  // Arama 250 ms debounce: her tuş vuruşunda SQL turu açılmaz.
  useEffect(() => {
    const timer = window.setTimeout(() => setAppliedQuery(query.trim()), 250);
    return () => window.clearTimeout(timer);
  }, [query]);

  useEffect(() => {
    void getAiStatus()
      .then((s) => setAiReady(isAiEnabled(s)))
      .catch(() => setAiReady(false));
  }, []);

  // Seçim/sıralama/arama değişince sayfa 0'a döner. Özet düzenlemesi yalnız
  // kategori değişince kapanır: sıralama/arama yarım taslağı çöpe atmaz.
  useEffect(() => {
    setPage(0);
  }, [selected, sort, appliedQuery]);

  useEffect(() => {
    setSummaryEditing(false);
  }, [selected]);

  const buildSummary = async (): Promise<void> => {
    if (!selected || summaryBusy || !rows) return;
    setSummaryBusy(true);
    try {
      const texts = rows.flatMap((r) => (r.content_text && r.content_text.trim() ? [r.content_text] : []));
      if (texts.length === 0) {
        setSummary(null);
        return;
      }
      const name = categories?.find((c) => c.id === selected)?.name ?? 'Defter';
      const out = await summarizeCategory(name, texts);
      await saveCategorySummary(selected, out, 'qwen-notebook');
      const saved = await getCategorySummary(selected);
      setSummary(saved?.summary ?? out);
      setSummaryModel(saved?.model ?? 'qwen-notebook');
    } catch {
      notice.push({ text: 'Özet yazılamadı.', tone: 'error' });
    } finally {
      setSummaryBusy(false);
    }
  };

  /** Elle yazılan özet `model = null` ile kaydedilir; AI'ya yazılmayla karışmaz. */
  const saveManualSummary = async (): Promise<void> => {
    if (!selected || summaryBusy) return;
    setSummaryBusy(true);
    try {
      const draft = summaryDraft.trim();
      await saveCategorySummary(selected, draft, null);
      setSummary(draft);
      setSummaryModel(null);
      setSummaryEditing(false);
      notice.push({ text: 'Özet kaydedildi.', tone: 'ok' });
    } catch {
      notice.push({ text: 'Özet kaydedilemedi.', tone: 'error' });
    } finally {
      setSummaryBusy(false);
    }
  };

  /** Elle yazılmış özetin üstüne AI yazacaksa önce onay ister. */
  const requestAiSummary = (): void => {
    if (summary && summaryModel === null) {
      setConfirmAiOpen(true);
      return;
    }
    void buildSummary();
  };

  /** Dışa aktarma kapsamı: sayfa değil, seçili kategori düğümünün tüm alt ağacı. */
  const collectExport = async (): Promise<{ input: NotebookExportInput; total: number }> => {
    // Özet sayfa durumundan OKUNMAZ: kategori değişimi ile sayfa yüklemesi
    // arasında eski özet yeni dosyaya yazılmasın diye kaynak yeniden çekilir.
    const [res, tags, summaryRow] = await Promise.all([
      listNotebookItems(selected, EXPORT_LIMIT, 0, sort, appliedQuery),
      getAllTagsByItem(),
      selected ? getCategorySummary(selected) : Promise.resolve(null),
    ]);
    const title =
      selected === null ? 'Sınıflandırılmamış' : categoryPathOf(categories ?? [], selected) || 'Defter';
    return {
      total: res.total,
      input: {
        title,
        summary: summaryRow?.summary ?? null,
        generatedAt: new Date().toISOString(),
        items: res.rows.map((row) => ({
          title: row.title,
          url: row.url,
          note: row.note,
          platform: row.platform,
          createdAt: row.created_at,
          tags: (tags[row.id] ?? []).map((tag) => tag.name),
          images: parseArticleImages(row)
            .map((media) => media.url)
            .filter(Boolean),
          author: row.author,
          content: row.content_text,
        })),
      },
    };
  };

  const pushExportCap = (total: number): void => {
    if (total > EXPORT_LIMIT) {
      notice.push({ text: `İlk ${EXPORT_LIMIT} kayıt dışa aktarıldı.`, tone: 'info' });
    }
  };

  const exportNotebook = async (format: 'md' | 'html'): Promise<void> => {
    if (exporting) return;
    setExporting(true);
    try {
      const { input, total } = await collectExport();
      const content = format === 'md' ? renderNotebookMarkdown(input) : renderNotebookHtml(input);
      const path = await invoke<string | null>('export_backup', {
        content,
        suggestedName: `${slugify(input.title)}.${format}`,
        filterName: format === 'md' ? 'Markdown' : 'HTML',
        extensions: [format],
      });
      if (!path) return;
      pushExportCap(total);
      notice.push({ text: `Dışa aktarıldı: ${path}`, tone: 'ok' });
    } catch (e) {
      notice.push({
        text: typeof e === 'string' ? e : e instanceof Error ? e.message : 'Dışa aktarma başarısız.',
        tone: 'error',
      });
    } finally {
      setExporting(false);
    }
  };

  /**
   * PDF ayrı motorla değil, tarayıcı yazdırmasıyla alınır: HTML gizli bir
   * iframe'e yazılır, yazdırma penceresi açılır. CSP `frame-src` engellerse
   * kullanıcıya HTML dışa aktarma yolu söylenir.
   */
  const printNotebook = async (): Promise<void> => {
    if (exporting) return;
    setExporting(true);
    try {
      const { input, total } = await collectExport();
      pushExportCap(total);
      const frame = document.createElement('iframe');
      frame.setAttribute('aria-hidden', 'true');
      frame.style.display = 'none';
      frame.srcdoc = renderNotebookHtml(input);
      let loaded = false;
      const fallback = window.setTimeout(() => {
        if (loaded) return;
        frame.remove();
        notice.push({
          text: 'Yazdırma engellendi; HTML olarak dışa aktarıp tarayıcıda aç.',
          tone: 'error',
        });
      }, 5000);
      frame.onload = () => {
        loaded = true;
        window.clearTimeout(fallback);
        try {
          frame.contentWindow?.focus();
          frame.contentWindow?.print();
        } catch {
          notice.push({
            text: 'Yazdırma engellendi; HTML olarak dışa aktarıp tarayıcıda aç.',
            tone: 'error',
          });
        } finally {
          window.setTimeout(() => frame.remove(), 1000);
        }
      };
      document.body.appendChild(frame);
    } catch (e) {
      notice.push({
        text: typeof e === 'string' ? e : e instanceof Error ? e.message : 'Yazdırma hazırlanamadı.',
        tone: 'error',
      });
    } finally {
      setExporting(false);
    }
  };

  const selectedName =
    selected === null ? 'Sınıflandırılmamış' : categories?.find((c) => c.id === selected)?.name ?? 'Defter';

  // AI kapalıyken sayfa özeti: LLM yerine deterministik sayısal özet (aynı yüzey).
  const numericSummary = useMemo(
    () => (aiReady === false && rows ? buildNumericSummary(rows) : null),
    [aiReady, rows],
  );

  const imagesMemo = useMemo(() => {
    // her satır için ilk 3 görsel + kalan sayısı
    if (!rows) return new Map<string, { first: string[]; more: number }>();
    const m = new Map<string, { first: string[]; more: number }>();
    for (const row of rows) {
      const urls = parseArticleImages(row).map((media) => media.url).filter(Boolean);
      m.set(row.id, { first: urls.slice(0, 3), more: Math.max(0, urls.length - 3) });
    }
    return m;
  }, [rows]);

  return (
    <div className="flex h-full min-w-0 flex-1">
      {/* Sol: kategori ağacı — üst düğümün sayfası altlarını da kapsar. */}
      <aside className="flex w-56 shrink-0 flex-col border-r border-border/60 py-8 pl-6 pr-3">
        {error && loadState === 'error' ? (
          <p className="text-sm text-red-400">{error}</p>
        ) : categories === null ? (
          <div className="skeleton-paper h-5 w-36" />
        ) : (
          <div role="navigation" aria-label="Defter sayfaları" className="flex min-h-0 flex-1 flex-col">
            <CategoryTree
              nodes={categoryTreeOf(categories)}
              selectedId={selected ?? 'all'}
              onSelect={(id) => setSelected(id === 'all' ? null : id)}
              search=""
              emptyLabel={
                uncategorizedCount > 0
                  ? `Sınıflandırılmamış (${uncategorizedCount})`
                  : 'Sınıflandırılmamış'
              }
            />
            {categories.length === 0 && uncategorizedCount === 0 && (
              <p className="mt-2 text-xs text-muted-foreground">
                Kategori yok — Ayarlar → AI'dan "Defteri Hazırla" ile arşivi düzenleyin.
              </p>
            )}
          </div>
        )}
      </aside>

      {/* Sağ: sayfa */}
      <section className="min-w-0 flex-1 overflow-y-auto px-6 py-8 lg:px-10">
        <header className="mb-5 flex flex-wrap items-end justify-between gap-3">
          <div>
            <h1 className="font-display text-2xl font-semibold tracking-tight">{selectedName}</h1>
            <p className="text-xs text-muted-foreground">
              {total} kayıt · sayfa {page + 1}/{totalPages}
            </p>
          </div>
          <div className="flex shrink-0 flex-wrap items-center justify-end gap-1.5">
            <div className="flex items-center gap-1">
              <Input
                type="search"
                aria-label="Defterde ara"
                placeholder="Defterde ara"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                className="w-36 sm:w-48"
              />
              {query && (
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label="Aramayı temizle"
                  onClick={() => setQuery('')}
                >
                  <X className="size-3.5" />
                </Button>
              )}
            </div>
            <Button
              variant={sort === 'new' ? 'outline' : 'ghost'}
              size="sm"
              onClick={() => setSort('new')}
            >
              Yeni
            </Button>
            <Button
              variant={sort === 'old' ? 'outline' : 'ghost'}
              size="sm"
              onClick={() => setSort('old')}
            >
              Eski
            </Button>
            <Menu>
              <MenuTrigger
                render={<Button size="sm" variant="outline" disabled={exporting || loadState === 'loading'} />}
              >
                <Download className="size-3.5" /> Dışa aktar
              </MenuTrigger>
              <MenuContent align="end" className="min-w-48">
                <MenuItem onClick={() => void exportNotebook('md')} disabled={exporting}>
                  <FileText /> Markdown
                </MenuItem>
                <MenuItem onClick={() => void exportNotebook('html')} disabled={exporting}>
                  <Code2 /> HTML
                </MenuItem>
                <MenuItem onClick={() => void printNotebook()} disabled={exporting}>
                  <Printer /> Yazdır
                </MenuItem>
              </MenuContent>
            </Menu>
          </div>
        </header>

        {/* Özet bloğu: elle yazılan özet önceliklidir; AI açıkken "Özeti yenile"
            aynı yüzeyde durur. AI kapalıyken elle yazma yine çalışır, özet yoksa
            deterministik sayısal özet gösterilir (dürüst etiket — ikinci sözlük yok). */}
        {selected === null ? (
          aiReady === false && numericSummary ? (
            <div className="mb-5 flex flex-col gap-2 settings-card p-3">
              <div className="flex items-start gap-2">
                <BookOpen className="mt-0.5 size-3.5 shrink-0 text-primary" />
                <div className="min-w-0">
                  <span className="text-3xs font-semibold uppercase tracking-wider text-muted-foreground">
                    Sayısal özet
                  </span>
                  <p className="whitespace-pre-wrap text-sm leading-relaxed text-foreground/90">
                    {numericSummary}
                  </p>
                </div>
              </div>
            </div>
          ) : null
        ) : (
          <div className="mb-5 flex flex-col gap-2 settings-card p-3">
            <div className="flex items-start gap-2">
              <BookOpen className="mt-0.5 size-3.5 shrink-0 text-primary" />
              <div className="min-w-0 flex-1">
                {summaryEditing ? (
                  <Textarea
                    aria-label="Defter özeti"
                    value={summaryDraft}
                    onChange={(e) => setSummaryDraft(e.target.value)}
                    rows={4}
                    placeholder="Bu sayfa için kısa bir özet yaz."
                    disabled={summaryBusy}
                  />
                ) : summary && summary.trim() ? (
                  <p className="whitespace-pre-wrap text-sm leading-relaxed text-foreground/90">{summary}</p>
                ) : aiReady === false && numericSummary ? (
                  <>
                    <span className="text-3xs font-semibold uppercase tracking-wider text-muted-foreground">
                      Sayısal özet
                    </span>
                    <p className="whitespace-pre-wrap text-sm leading-relaxed text-foreground/90">
                      {numericSummary}
                    </p>
                  </>
                ) : (
                  <p className="text-sm text-muted-foreground">Bu sayfa için henüz özet yok.</p>
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {summaryEditing ? (
                <>
                  <Button size="sm" onClick={() => void saveManualSummary()} disabled={summaryBusy}>
                    Kaydet
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => setSummaryEditing(false)}
                    disabled={summaryBusy}
                  >
                    Vazgeç
                  </Button>
                </>
              ) : (
                <>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      setSummaryDraft(summary ?? '');
                      setSummaryEditing(true);
                    }}
                  >
                    {summary && summary.trim() ? 'Düzenle' : 'Özet yaz'}
                  </Button>
                  {aiReady === true && (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={requestAiSummary}
                      disabled={summaryBusy || loadState !== 'ok'}
                    >
                      <RefreshCw className="size-3" />
                      {summary && summary.trim() ? 'Özeti yenile' : 'Bu sayfa için özet oluştur'}
                    </Button>
                  )}
                </>
              )}
            </div>
          </div>
        )}

        {/* Durumlar */}
        {loadState === 'loading' && rows === null ? (
          <div className="flex flex-col gap-3" aria-busy="true">
            <div className="skeleton-paper h-24 w-full" />
            <div className="skeleton-paper h-24 w-full" />
            <div className="skeleton-paper h-24 w-full" />
          </div>
        ) : loadState === 'error' ? (
          <div className="flex flex-col items-start gap-2 text-sm">
            <p className="flex items-center gap-2 text-red-400">
              <FileWarning className="size-4" /> {error ?? 'Sayfa yüklenemedi.'}
            </p>
            <Button variant="outline" size="sm" onClick={() => void reloadPage()}>
              Yeniden dene
            </Button>
          </div>
        ) : loadState === 'empty' || !rows || rows.length === 0 ? (
          <div className="flex flex-col items-start gap-2 text-sm text-muted-foreground">
            <span>
              {appliedQuery ? 'Bu sayfada eşleşen kayıt yok.' : 'Bu sayfada kayıt yok.'}
            </span>
            {appliedQuery ? (
              <Button variant="outline" size="sm" onClick={() => setQuery('')}>
                Aramayı temizle
              </Button>
            ) : (
              selected === null &&
              onOpenSettings && (
                <Button variant="outline" size="sm" onClick={onOpenSettings}>
                  Kategorilendir — Ayarlar → AI
                </Button>
              )
            )}
          </div>
        ) : (
          <div className="flex flex-col gap-4">
            {rows.map((row) => <NotebookRow key={row.id} row={row} tags={tagsByItem[row.id] ?? []} images={imagesMemo.get(row.id) ?? { first: [], more: 0 }} onOpenItem={onOpenItem} />)}
            {totalPages > 1 && (
              <div className="flex items-center justify-end gap-2 pt-2">
                <Button variant="ghost" size="sm" disabled={page === 0} onClick={() => setPage((p) => p - 1)}>
                  Önceki
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={page >= totalPages - 1}
                  onClick={() => setPage((p) => p + 1)}
                >
                  Sonraki
                </Button>
              </div>
            )}
          </div>
        )}
      </section>

      <ConfirmDialog
        open={confirmAiOpen}
        onOpenChange={setConfirmAiOpen}
        title="AI özeti değiştirsin mi?"
        description="AI özeti elle yazdığın özeti değiştirecek. Elle yazdığın metin kaybolur."
        confirmLabel="Yenile"
        cancelLabel="Vazgeç"
        tone="default"
        onConfirm={() => {
          setConfirmAiOpen(false);
          void buildSummary();
        }}
      />
    </div>
  );
}

function NotebookRow({
  row,
  tags,
  images,
  onOpenItem,
}: {
  row: NotebookItemRow;
  tags: Tag[];
  images: { first: string[]; more: number };
  onOpenItem: (item: Item) => void;
}) {
  const links = extractLinks(row);
  return (
    <article
      className="rounded-sm border border-border/60 bg-card/40 p-4"
      style={{ contentVisibility: 'auto', containIntrinsicSize: 'auto 220px' }}
    >
      <header className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
        <button
          type="button"
          className="min-w-0 truncate text-left font-display text-base font-medium hover:underline"
          onClick={() => onOpenItem(row)}
        >
          {row.title || row.url}
        </button>
        <span className="shrink-0 text-3xs tabular-nums text-muted-foreground">
          {[row.author, trDate(row.created_at)].filter(Boolean).join(' · ')}
        </span>
      </header>

      {row.content_text ? (
        <p className="whitespace-pre-wrap text-sm leading-relaxed text-foreground/85">{row.content_text}</p>
      ) : (
        <p className="text-sm italic text-muted-foreground">İçerik metni henüz çekilmedi — Ayarlar → AI → Defteri Hazırla.</p>
      )}

      {images.first.length > 0 && (
        <div className="mt-3 flex gap-2">
          {images.first.map((url) => (
            <button
              key={url}
              type="button"
              onClick={() => onOpenItem(row)}
              className="h-16 w-24 shrink-0 overflow-hidden rounded-sm border border-border/60 bg-muted/40"
              aria-label="Kaydı aç"
            >
              <img
                src={url}
                alt=""
                loading="lazy"
                className="h-full w-full object-cover"
                onError={(e) => {
                  (e.target as HTMLImageElement).style.display = 'none';
                }}
              />
            </button>
          ))}
          {images.more > 0 && (
            <button
              type="button"
              onClick={() => onOpenItem(row)}
              className="h-16 w-14 shrink-0 rounded-sm border border-border/60 bg-muted/40 text-3xs text-muted-foreground"
            >
              +{images.more}
            </button>
          )}
        </div>
      )}

      {links.length > 0 && (
        <div className="mt-3 border-t border-border/50 pt-2">
          <h4 className="mb-1 text-3xs font-semibold uppercase tracking-wider text-muted-foreground">
            Bağlantılar
          </h4>
          <ul className="flex flex-col gap-0.5">
            {links.slice(0, 6).map((url) => (
              <li key={url} className="flex min-w-0 items-center gap-2 text-xs">
                <span className="min-w-0 flex-1 truncate text-muted-foreground">{url}</span>
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-5 px-1.5 text-3xs"
                  onClick={() => void openExternal(url)}
                >
                  Aç
                </Button>
              </li>
            ))}
            {links.length > 6 && <li className="text-3xs text-muted-foreground">+{links.length - 6} bağlantı</li>}
          </ul>
        </div>
      )}

      {tags.length > 0 && (
        <div className="mt-3 flex flex-wrap gap-1">
          {tags.map((t) => (
            <span
              key={t.id}
              className="flex items-center gap-1 rounded-sm border border-border/70 bg-muted/30 px-1.5 py-0.5 text-3xs text-muted-foreground"
            >
              <TagIcon className="size-2.5" /> {t.name}
            </span>
          ))}
        </div>
      )}
    </article>
  );
}
