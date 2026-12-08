import { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import { BarChart3, Captions, Clapperboard, Combine, Copy, Download, Film, LayoutGrid, Plus, RefreshCw, Rows3, Scissors, Settings, SlidersHorizontal, Sparkles, Star, Sun, Upload, Wrench, Zap } from 'lucide-react';
import { AddItemDialog } from '@/components/AddItemDialog';
import { BulkImportDialog } from '@/components/BulkImportDialog';
import { Toolbar } from '@/components/Toolbar';
import { ClipboardWatcher } from '@/components/ClipboardWatcher';
import { TrayActions } from '@/components/TrayActions';
import { DownloadCaptureBridge } from '@/components/DownloadCaptureBridge';
import { DownloadStrip } from '@/components/DownloadStrip';
import { CommandPalette, type PaletteCommand } from '@/components/CommandPalette';
import { ComponentInstallerProvider } from '@/components/ComponentInstaller';
import { DownloadDialog } from '@/components/DownloadDialog';
import { WelcomeDialog } from '@/components/WelcomeDialog';
import { OnboardingWizard } from '@/components/OnboardingWizard';
import { EditorDialog, type EditorSource } from '@/components/EditorDialog';
import { FormatDialog, type FormatTarget } from '@/components/FormatDialog';
import { ItemGrid } from '@/components/ItemGrid';
import { PAGE_SIZES, readPageSize } from '@/lib/page-size';
import { isOnboarded } from '@/lib/onboarding';
import { backfillThumbnails } from '@/lib/thumbnails';
import { QuickDownloadDialog } from '@/components/QuickDownloadDialog';
import { Sidebar, SidebarStrip, type SidebarView } from '@/components/Sidebar';
import type { SettingsTab } from '@/components/SettingsView';
import { XSyncReviewDialog } from '@/components/XSyncReviewDialog';
import { CrashScreen } from '@/components/CrashScreen';
import { ErrorBoundary } from '@/components/ErrorBoundary';
import { NoticeProvider } from '@/components/ui/notice';
import { ResizeHandles } from '@/components/ui/window-controls';
import { TooltipProvider } from '@/components/ui/tooltip';
import {
  listCategories,
  listCollections,
  listItems,
  listSmartCollections,
  listTags,
  resetDb,
  runDailyBackup,
  type ItemSort,
  type SmartCollectionWithFilter,
} from '@/lib/db/client';
import { getAiStatus, isAiEnabled } from '@/lib/ai';
import { initItemIndexRefresh } from '@/lib/ai-index';
import { classifyDbError, type DbInitError } from '@/lib/db/db-errors';
import { pushDest, stepDest, type NavHistory } from '@/lib/nav-history';
import type { Category, Collection, ConversionJobRow, Item, Tag } from '@/lib/db/types';
import { startDownload, type DownloadQuality } from '@/lib/downloads';
import { cycleTheme } from '@/lib/theme';

const StatsView = lazy(() =>
  import('@/components/StatsView').then((m) => ({ default: m.StatsView })),
);

/* Ağır görünümler yalnız açıldıklarında yüklenir: ana paket ~1 MB'tı ve
   kullanıcı çoğu oturumda İndirme/Koleksiyon/Ayarlar ekranlarını hiç açmıyor. */
const DownloadsView = lazy(() => import('@/components/DownloadsView').then((m) => ({ default: m.DownloadsView })));
const SyncView = lazy(() => import('@/components/SyncView').then((m) => ({ default: m.SyncView })));
const AiAssistantView = lazy(() => import('@/components/AiAssistantView').then((m) => ({ default: m.AiAssistantView })));
const SettingsView = lazy(() => import('@/components/SettingsView').then((m) => ({ default: m.SettingsView })));
const CollectionsView = lazy(() => import('@/components/CollectionsView').then((m) => ({ default: m.CollectionsView })));
const NotebookView = lazy(() => import('@/components/NotebookView').then((m) => ({ default: m.NotebookView })));
const ConversionStudio = lazy(() => import('@/components/ConversionStudio').then((m) => ({ default: m.ConversionStudio })));
const DuplicatesView = lazy(() => import('@/components/DuplicatesView').then((m) => ({ default: m.DuplicatesView })));
const MergeTool = lazy(() => import('@/components/MergeTool').then((m) => ({ default: m.MergeTool })));
const SilenceTool = lazy(() => import('@/components/SilenceTool').then((m) => ({ default: m.SilenceTool })));
const GifTool = lazy(() => import('@/components/GifTool').then((m) => ({ default: m.GifTool })));
const SubtitleTool = lazy(() => import('@/components/SubtitleTool').then((m) => ({ default: m.SubtitleTool })));
const ToolboxHub = lazy(() => import('@/components/ToolboxHub').then((m) => ({ default: m.ToolboxHub })));
const ItemRecord = lazy(() => import('@/components/ItemRecord').then((m) => ({ default: m.ItemRecord })));
const MediaPlayerModal = lazy(() => import('@/components/MediaPlayerModal').then((m) => ({ default: m.MediaPlayerModal })));
const TrashView = lazy(() => import('@/components/TrashView').then((m) => ({ default: m.TrashView })));

// ponytail: no node:path in bundle — basename via string split.
function basename(p: string): string {
  const parts = p.split(/[/\\]/);
  return parts[parts.length - 1] || p;
}

function readSort(): ItemSort {
  const v = window.localStorage.getItem('jv-sort');
  return v === 'old' || v === 'title' || v === 'title-desc' ? v : 'new';
}

type AppRoute =
  | 'vault'
  | 'downloads'
  | 'sync'
  | 'ai'
  | 'settings'
  | 'collections'
  | 'notebook'
  | 'converter'
  | 'toolbox'
  | 'stats'
  | 'trash';

function App() {
  const [query, setQuery] = useState('');
  const [semantic, setSemantic] = useState(false);
  const [platform, setPlatform] = useState('all');
  const [collectionId, setCollectionId] = useState('all');
  const [categoryId, setCategoryId] = useState('all');
  const [tagId, setTagId] = useState('all');
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const [localOnly, setLocalOnly] = useState(false);
  // Görünüm kimliği TEK değer: 10 ayrı boolean'ın birleşimi yerine
  // ayrık bir union. `vault` arşiv ızgarasıdır; gerisi tam ekran yüzey.
  const [route, setRoute] = useState<AppRoute>('vault');
  const [quickDlOpen, setQuickDlOpen] = useState(false);
  const [quickDlUrl, setQuickDlUrl] = useState('');
  const [toolboxTool, setToolboxTool] = useState<'merge' | 'silence' | 'gif' | 'subtitle' | 'duplicates' | null>(null);
  // Geçmiş satırından açılan araç formu; iş kendiliğinden başlamaz.
  const [toolPrefill, setToolPrefill] = useState<ConversionJobRow | null>(null);
  // AI açık/kapalı TEK karar noktasından okunur; `null` = henüz bilinmiyor.
  // Bilinmeyen durumda yüzeyler yanıltıcı "kapalı" göstermez (fail-closed
  // kararı yalnızca `isAiEnabled` verir, UI onu aynen yansıtır).
  const [aiEnabled, setAiEnabled] = useState<boolean | null>(null);
  const [settingsTab, setSettingsTab] = useState<SettingsTab>('ai');
  // Ray açık/kapalı — kullanıcı tercihi kalıcı (dar pencerede zaten gizli).
  const [sidebarOpen, setSidebarOpen] = useState(
    () => window.localStorage.getItem('jv-sidebar') !== 'closed',
  );
  const [collections, setCollections] = useState<Collection[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [tags, setTags] = useState<Tag[]>([]);
  const [smartCollections, setSmartCollections] = useState<SmartCollectionWithFilter[]>([]);
  const [activeSmartId, setActiveSmartId] = useState<string | null>(null);
  const [view, setView] = useState<'grid' | 'rows'>(() =>
    window.localStorage.getItem('jv-view') === 'rows' ? 'rows' : 'grid',
  );
  const [sort, setSort] = useState<ItemSort>(readSort);
  const [pageSize, setPageSize] = useState<number>(() => readPageSize());
  const [refreshKey, setRefreshKey] = useState(0);
  const [addOpen, setAddOpen] = useState(false);
  const [addUrl, setAddUrl] = useState('');
  const [bulkOpen, setBulkOpen] = useState(false);
  const [urlDlOpen, setUrlDlOpen] = useState(false);
  const [formatTarget, setFormatTarget] = useState<FormatTarget | null>(null);
  const [editorSource, setEditorSource] = useState<EditorSource | null>(null);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [tourOpen, setTourOpen] = useState(false);
  const [record, setRecord] = useState<Item | null>(null);
  const [recordInitialTab, setRecordInitialTab] = useState<'detail' | 'reader'>('detail');
  const [playingItem, setPlayingItem] = useState<Item | null>(null);
  const [playingInitialTime, setPlayingInitialTime] = useState<number>(0);
  // İlk kurulumda tur yerine sihirbaz; mevcut kullanıcıda tur replay yolu aynen durur.
  const [wizardOpen, setWizardOpen] = useState(() => !isOnboarded());

  // Efekt bağımlılıkları için türetilmiş bayraklar: `route` her gezinmede
  // değişir; taksonomi/AI tazelemesi yalnız ilgili yüzey açılınca çalışmalı.
  const collectionsActive = route === 'collections';
  const settingsActive = route === 'settings';

  const refresh = useCallback((): void => setRefreshKey((k) => k + 1), []);

  /* Arşiv açılamazsa boş kabuk göstermek yerine ne olduğunu söyleriz. */
  const [bootError, setBootError] = useState<DbInitError | null>(null);

  const retryBoot = useCallback((): void => {
    /* Başarısız başlatma önbellekte tutulmaz; ama yine de unuttur ki
       ilk denemede takılı kalan bir yol varsa temiz başlasın. */
    resetDb();
    setBootError(null);
    refresh();
  }, [refresh]);

  const handlePlayMedia = useCallback((item: Item, initialTime?: number) => {
    setPlayingInitialTime(initialTime ?? 0);
    setPlayingItem(item);
  }, []);

  const openRecord = useCallback((item: Item, tab: 'detail' | 'reader' = 'detail') => {
    setRecord(item);
    setRecordInitialTab(tab);
  }, []);

  // Kayıt panelinden başlatılan indirme: satır içi ilerleme ızgarada belirir,
  // bu yüzden burada yalnızca kuyruğa verilir ve liste tazelenir.
  const startAudio = useCallback(
    (item: Item, quality: DownloadQuality): void => {
      void startDownload(item.id, item.url, 'audio', quality).then(refresh);
    },
    [refresh],
  );

  const switchView = (next: 'grid' | 'rows'): void => {
    setView(next);
    window.localStorage.setItem('jv-view', next);
  };

  const switchSort = (next: ItemSort): void => {
    setSort(next);
    setActiveSmartId(null);
    window.localStorage.setItem('jv-sort', next);
  };

  useEffect(() => {
    let live = true;
    /* Hatayı yutmak yok: arşiv açılamadıysa kullanıcı bunu görmeli. */
    void Promise.all([listCollections(), listCategories(), listTags(), listSmartCollections()])
      .then(([nextCollections, nextCategories, nextTags, nextSmart]) => {
        if (!live) return;
        setCollections(nextCollections);
        setCategories(nextCategories);
        setTags(nextTags);
        setSmartCollections(nextSmart);
        setBootError(null);
        /* Açılış yedeği (günde bir). Başarısız olsa bile uygulama çalışmaya
           devam eder — yedek alamamak, arşivi açamamaktan iyidir. */
        void runDailyBackup().catch((error: unknown) => {
          console.warn('[backup:günlük]', error);
        });
      })
      .catch((error: unknown) => {
        if (live) setBootError(classifyDbError(error));
      });
    return () => {
      live = false;
    };
  }, [refreshKey, collectionsActive]);



  // İçerik/taksonomi değişince ilgili öğenin indeksini arka planda tazele.
  useEffect(() => initItemIndexRefresh(), []);

  // Eski uzak kapakları oturum başına sınırlı sayıda yerelleştir.
  useEffect(() => {
    void backfillThumbnails()
      .then((n) => {
        if (n > 0) refresh();
      })
      .catch(() => undefined);
  }, [refresh]);

  // Taksonomi/öğeler toplu değiştiğinde (yeniden kategorize, birleştirme)
  // arşiv ızgarasını ve filtreleri tazele.
  useEffect(() => {
    const onUpdated = (): void => refresh();
    window.addEventListener('vault-items-updated', onUpdated);
    return () => window.removeEventListener('vault-items-updated', onUpdated);
  }, [refresh]);

  // AI etkinliğini tazele: açılışta ve Ayarlar'dan çıkışta (kullanıcı orada
  // açıp kapatmış olabilir). Ayarlar AÇIKKEN arka planda sorgu yapmayız —
  // Ayarlar kendi durumunu okur; çıkışta burada tazelenir. Yalnızca durum
  // OKUNUR, hiçbir süreç başlatılmaz.
  useEffect(() => {
    if (settingsActive) return;
    let live = true;
    void getAiStatus()
      .then((s) => {
        if (!live) return;
        const on = isAiEnabled(s);
        setAiEnabled(on);
        // AI kapatılınca semantik arama state'i sıfırlanır: toggle gizlenir, açık
        // kalan `semantic` her sorguyu çıkışsız ölü ekrana çevirirdi (H-4).
        if (!on) setSemantic(false);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [settingsActive]);

  const isVault = route === 'vault';

  const showAll = (): void => {
    setPlatform('all');
    setCollectionId('all');
    setCategoryId('all');
    setTagId('all');
    setFavoritesOnly(false);
    setLocalOnly(false);
    setActiveSmartId(null);
    setToolboxTool(null);
    setRoute('vault');
  };

  /** Filtreleri sıfırlar ve tam ekran yüzeye geçer. */
  const openRoute = (next: Exclude<AppRoute, 'vault'>): void => {
    showAll();
    setRoute(next);
  };

  const openAi = (): void => openRoute('ai');
  const openSync = (): void => openRoute('sync');
  const openSettings = (initialTab: SettingsTab = 'ai'): void => {
    openRoute('settings');
    setSettingsTab(initialTab);
  };
  const openCollections = (): void => openRoute('collections');
  const openConverter = (): void => openRoute('converter');
  const openToolbox = (): void => openRoute('toolbox');
  const closeToolboxTool = (): void => {
    setToolboxTool(null);
    setToolPrefill(null);
  };
  const openToolFromHistory = (row: ConversionJobRow): void => {
    const tool =
      row.job_kind === 'merge'
        ? 'merge'
        : row.job_kind === 'silence'
          ? 'silence'
          : row.job_kind === 'gif'
            ? 'gif'
            : 'subtitle';
    setToolPrefill(row);
    openRoute('toolbox');
    setToolboxTool(tool);
  };
  const openMerge = (): void => {
    openRoute('toolbox');
    setToolPrefill(null);
    setToolboxTool('merge');
  };
  const openSilence = (): void => {
    openRoute('toolbox');
    setToolPrefill(null);
    setToolboxTool('silence');
  };
  const openGif = (): void => {
    openRoute('toolbox');
    setToolPrefill(null);
    setToolboxTool('gif');
  };
  const openSubtitle = (): void => {
    openRoute('toolbox');
    setToolPrefill(null);
    setToolboxTool('subtitle');
  };
  const openDuplicates = (): void => {
    openRoute('toolbox');
    setToolPrefill(null);
    setToolboxTool('duplicates');
  };
  const openStats = (): void => openRoute('stats');
  const openNotebook = (): void => openRoute('notebook');
  const openTrash = (): void => openRoute('trash');

  const goFavorites = (): void => {
    leaveViews();
    setActiveSmartId(null);
    setFavoritesOnly(true);
    setLocalOnly(false);
    setPlatform('all');
    setCollectionId('all');
    setCategoryId('all');
    setTagId('all');
  };

  const goLocal = (): void => {
    leaveViews();
    setActiveSmartId(null);
    setFavoritesOnly(false);
    setLocalOnly(true);
    setPlatform('all');
    setCollectionId('all');
    setCategoryId('all');
    setTagId('all');
  };

  /** Kapsam sekmesi (Tümü · Favoriler · Yerel). */
  const openScope = (scope: 'all' | 'favorites' | 'local'): void => {
    if (scope === 'favorites') goFavorites();
    else if (scope === 'local') goLocal();
    else showAll();
  };

  const goDownloads = (): void => openRoute('downloads');

  // Yakala çubuğu her ekranda durur. Bir araç yüzeyindeyken yazmaya başlamak
  // arşivi açar; aksi hâlde yazılan şeyin karşılığı görünmez olurdu.
  const handleQuery = (next: string): void => {
    setQuery(next);
    setActiveSmartId(null);
    if (next.trim() !== '' && !isVault) showAll();
  };

  const paletteCommands: PaletteCommand[] = [
    { id: 'turbo-dl', label: 'Hızlı İndir (Turbo IDM)', icon: <Zap className="size-4" />, run: () => { setQuickDlUrl(''); setQuickDlOpen(true); } },
    { id: 'add', label: 'Yeni kayıt ekle', icon: <Plus className="size-4" />, run: () => { setAddUrl(''); setAddOpen(true); } },
    { id: 'bulk', label: 'Toplu aktar', icon: <Upload className="size-4" />, run: () => setBulkOpen(true) },
    { id: 'url', label: "URL'den indir", icon: <Download className="size-4" />, run: () => setUrlDlOpen(true) },
    { id: 'ai', label: 'Asistan', icon: <Sparkles className="size-4" />, run: openAi },
    { id: 'converter', label: 'Dönüştürücü', icon: <Clapperboard className="size-4" />, run: openConverter },
    { id: 'toolbox', label: 'Araçlar', icon: <Wrench className="size-4" />, run: openToolbox },
    { id: 'tool-merge', label: 'Araç: Birleştir', icon: <Combine className="size-4" />, run: openMerge },
    { id: 'tool-silence', label: 'Araç: Sessizlik Kırpma', icon: <Scissors className="size-4" />, run: openSilence },
    { id: 'tool-gif', label: 'Araç: GIF/WebM', icon: <Film className="size-4" />, run: openGif },
    { id: 'tool-subtitle', label: 'Araç: Altyazı', icon: <Captions className="size-4" />, run: openSubtitle },
    { id: 'dupes', label: 'Yinelenenler', icon: <Copy className="size-4" />, run: openDuplicates },
    { id: 'stats', label: 'İstatistikler', icon: <BarChart3 className="size-4" />, run: openStats },
    { id: 'all', label: 'Tümü', icon: <LayoutGrid className="size-4" />, run: showAll },
    { id: 'fav', label: 'Favoriler', icon: <Star className="size-4" />, run: () => openScope('favorites') },
    { id: 'local', label: 'Yerel (indirilmiş)', icon: <Download className="size-4" />, run: () => openScope('local') },
    { id: 'sync', label: 'Eşitleme Merkezi', icon: <RefreshCw className="size-4" />, run: openSync },
    { id: 'dl', label: 'İndirme Yöneticisi', icon: <Download className="size-4" />, run: goDownloads },
    { id: 'organize', label: 'Koleksiyonlar', icon: <SlidersHorizontal className="size-4" />, run: openCollections },
    { id: 'settings', label: 'Ayarlar', icon: <Settings className="size-4" />, run: () => openSettings() },
    { id: 'tour', label: 'Karşılama turu', icon: <Sparkles className="size-4" />, run: () => setTourOpen(true) },
    { id: 'theme', label: 'Tema değiştir', icon: <Sun className="size-4" />, run: () => cycleTheme() },
    { id: 'grid', label: 'Kart görünümü', icon: <LayoutGrid className="size-4" />, run: () => switchView('grid') },
    { id: 'rows', label: 'Satır görünümü', icon: <Rows3 className="size-4" />, run: () => switchView('rows') },
  ];

  const leaveViews = (): void => {
    /* Favoriler/Yerel artık birer görünüm değil, ızgaranın kapsam sekmesidir:
       filtre uygulamak seçili sekmeyi bozmaz. Yalnızca tam ekran yüzey kapanır. */
    setToolboxTool(null);
    setRoute('vault');
  };
  const pickPlatform = (p: string): void => {
    setPlatform(p);
    setActiveSmartId(null);
    leaveViews();
  };
  const pickCollection = (id: string): void => {
    setCollectionId(id);
    setActiveSmartId(null);
    leaveViews();
  };
  const pickCategory = (id: string): void => {
    setCategoryId(id);
    setActiveSmartId(null);
    leaveViews();
  };
  const pickTag = (id: string): void => {
    setTagId(id);
    setActiveSmartId(null);
    leaveViews();
  };

  /*
   * Akıllı koleksiyon uygulanınca filtre durumu birebir yazılır: çipler,
   * kapsam sekmesi ve sıralama görünür kalır (Kural-Görünür-Kalır). Arama
   * kaydedilmediği için mevcut aramaya dokunulmaz.
   */
  const applySmart = (smart: SmartCollectionWithFilter): void => {
    const f = smart.filter;
    if (!f) return;
    setPlatform(f.platform ?? 'all');
    setCollectionId(f.collectionId ?? 'all');
    setCategoryId(f.categoryId ?? 'all');
    setTagId(f.tagId ?? 'all');
    setFavoritesOnly(f.favorite === true);
    setLocalOnly(f.hasLocal === true);
    switchSort(f.sort ?? 'new');
    setActiveSmartId(smart.id);
    leaveViews();
  };

  // Görünüm = gezinmenin kimliği; geçmiş bu kimlik üzerinden yürür.
  const currentView: SidebarView = route === 'vault' ? 'all' : route;

  const [hist, setHist] = useState<NavHistory<SidebarView>>(() => ({ stack: ['all'], index: 0 }));

  /* Her görünüm değişimi geçmişe yazılır (yeni gezinme ileri yığınını kırpar).
     Geri/ileri yığındaki değeri zaten geri getirdiği için effect erken döner —
     ayrı bir bastırma bayrağı gerekmez. */
  useEffect(() => {
    setHist((h) => pushDest(h, currentView));
  }, [currentView]);

  const applyDest = (d: SidebarView): void => {
    if (d === 'downloads') goDownloads();
    else if (d === 'sync') openSync();
    else if (d === 'collections') openCollections();
    else if (d === 'converter') openConverter();
    else if (d === 'toolbox') openToolbox();
    else if (d === 'stats') openStats();
    else if (d === 'ai') openAi();
    else if (d === 'settings') openSettings();
    else if (d === 'notebook') openNotebook();
    else if (d === 'trash') openTrash();
    else showAll();
  };

  /* Global kısayollar. Eylemler her render'da tazelenir; dinleyici bir kez
     bağlanır (işlev kimlikleri değişse de yeniden abone olmayız). */
  const shortcutsRef = useRef<{
    add: () => void;
    settings: () => void;
    view: (n: number) => void;
  }>({ add: () => undefined, settings: () => undefined, view: () => undefined });

  useEffect(() => {
    shortcutsRef.current = {
      add: () => {
        setAddUrl('');
        setAddOpen(true);
      },
      settings: () => openSettings(),
      view: (n: number) => {
        const destinations = [
          showAll,
          goDownloads,
          openCollections,
          openNotebook,
          openSync,
          openConverter,
          openToolbox,
          openStats,
          openAi,
        ];
        destinations[n - 1]?.();
      },
    };
  });

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const mod = e.ctrlKey || e.metaKey;
      const target = e.target as HTMLElement | null;
      const typing =
        !!target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable);
      if (mod && e.code === 'KeyK') {
        e.preventDefault();
        setPaletteOpen((o) => !o);
        return;
      }
      if (mod && e.code === 'KeyN') {
        e.preventDefault();
        shortcutsRef.current.add();
        return;
      }
      if (mod && e.key === ',') {
        e.preventDefault();
        shortcutsRef.current.settings();
        return;
      }
      if ((mod && e.code === 'KeyF') || (!mod && !typing && e.key === '/')) {
        e.preventDefault();
        document.getElementById('jv-search')?.focus();
        return;
      }
      if (mod && e.code.startsWith('Digit')) {
        const n = Number(e.code.slice(5));
        if (n >= 1 && n <= 9) {
          e.preventDefault();
          shortcutsRef.current.view(n);
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const canGoBack = hist.index > 0;
  const canGoForward = hist.index < hist.stack.length - 1;
  const goStep = (delta: 1 | -1): void => {
    const next = stepDest(hist, delta);
    if (next === hist) return;
    setHist(next);
    applyDest(next.stack[next.index]);
  };
  const goBack = (): void => goStep(-1);
  const goForward = (): void => goStep(1);

  const toggleSidebar = (): void => {
    setSidebarOpen((open) => {
      window.localStorage.setItem('jv-sidebar', open ? 'closed' : 'open');
      return !open;
    });
  };

  const sidebarProps = {
    view: currentView,
    /* Kapsam sekmeleri (Favoriler/Yerel) arşivde kaldığı için "Tümü" öğesi arşiv
       açık olduğu sürece aktiftir; ayrım başlık altındaki sekmelerdedir. */
    homeActive: isVault,
    onHome: showAll,
    onView: (v: Exclude<SidebarView, 'all'>) => {
      if (v === 'ai') openAi();
      else if (v === 'sync') openSync();
      else if (v === 'settings') openSettings();
      else if (v === 'collections') openCollections();
      else if (v === 'notebook') openNotebook();
      else if (v === 'trash') openTrash();
      else if (v === 'downloads') goDownloads();
      else if (v === 'converter') openConverter();
      else if (v === 'toolbox') openToolbox();
      else openStats();
    },
    onSettings: () => openSettings(),
    smartCollections,
    smartActiveId: activeSmartId,
    onSmartCollection: applySmart,
  };

  return (
    <NoticeProvider>
      {/* Kurulum akışı NoticeProvider'ın İÇİNDE olmak zorunda: ComponentInstallerProvider
          useNotice() çağırır ve bildirim bağlamı olmadan throw eder. ErrorBoundary'nin
          DIŞINDA ama CrashScreen dalını da sarmalayacak konumda bağlanır: arşiv
          açılamadığında da kurulum ve bildirim aynı yolda çalışsın. Tam olarak BİR kez. */}
      <ComponentInstallerProvider>
      <ErrorBoundary>
      {/* Arşiv açılamadıysa kabuğu çizmek yerine nedeni söylenir. */}
      {bootError ? (
        <CrashScreen
          title="Arşiv açılamadı"
          message={bootError.message}
          detail={bootError.detail}
          onRetry={retryBoot}
        />
      ) : (
      <TooltipProvider delay={300}>
        <div className="flex min-h-screen flex-col bg-background text-foreground">
          {/* Pencere kenarından boyutlandırma: `decorations: false` sonrası yerel
              kenar kalktığı için tutamaçlar burada bir kez bağlanır. */}
          <ResizeHandles />

          {/* Birleşik pencere araç çubuğu — tam genişlik, rayın da üstünde. */}
          <Toolbar
            onQuery={handleQuery}
            onSaved={refresh}
            onDetailed={(url) => {
              setAddUrl(url);
              setAddOpen(true);
            }}
            semantic={semantic}
            onSemanticToggle={() => setSemantic((s) => !s)}
            onOpenSync={openSync}
            aiEnabled={aiEnabled ?? undefined}
            onOpenAiSettings={() => openSettings('ai')}
            view={isVault ? view : undefined}
            onViewChange={isVault ? switchView : undefined}
            sidebarOpen={sidebarOpen}
            onToggleSidebar={toggleSidebar}
            canGoBack={canGoBack}
            canGoForward={canGoForward}
            onBack={goBack}
            onForward={goForward}
          />

          {/* İndirme şeridi: araç çubuğunun hemen altında, yalnız iş varken çizilir. */}
          <DownloadStrip onOpen={goDownloads} />

          <div className="flex flex-1">
            {sidebarOpen && <Sidebar {...sidebarProps} />}

            <div className="flex min-w-0 flex-1 flex-col">
              <SidebarStrip {...sidebarProps} />

              <main className="flex min-h-0 flex-1">
              <Suspense fallback={<p className="flex-1 py-10 text-center text-sm text-muted-foreground">Yükleniyor…</p>}>
              {isVault ? (
                <div className="flex min-w-0 flex-1 flex-col">
                  <ItemGrid
                    query={query}
                    semantic={semantic}
                    platform={platform}
                    collectionId={collectionId}
                    categoryId={categoryId}
                    tagId={tagId}
                    favoritesOnly={favoritesOnly}
                    localOnly={localOnly}
                    onScope={openScope}
                    refreshKey={refreshKey}
                    view={view}
                    sort={sort}
                    pageSize={pageSize}
                    collections={collections}
                    categories={categories}
                    tags={tags}
                    onPageSizeChange={(n) => {
                      window.localStorage.setItem('jv-page-size', String(n));
                      setPageSize(n);
                    }}
                    onSortChange={switchSort}
                    onPlatform={pickPlatform}
                    onCollection={pickCollection}
                    onCategory={pickCategory}
                    onTag={pickTag}
                    onOpen={openRecord}
                    onClearFilters={showAll}
                    onPickVideo={(item) => setFormatTarget({ id: item.id, url: item.url, title: item.title })}
                    onConvert={(item) => {
                      if (item.local_path)
                        setEditorSource({
                          label: item.title || basename(item.local_path),
                          inputPath: item.local_path,
                          itemId: item.id,
                        });
                    }}
                    onPlayMedia={handlePlayMedia}
                    aiEnabled={aiEnabled ?? undefined}
                    onOpenAiSettings={() => openSettings('ai')}
                    onSmartCreated={refresh}
                  />
                </div>
              ) : route === 'downloads' ? (
                <div className="min-w-0 flex-1">
                  <DownloadsView
                    onClose={showAll}
                    onOpenItem={(item) => openRecord(item, 'detail')}
                    onConvert={(item) => {
                      if (item.local_path)
                        setEditorSource({
                          label: item.title || basename(item.local_path),
                          inputPath: item.local_path,
                          itemId: item.id,
                        });
                    }}
                    onPlayMedia={handlePlayMedia}
                    onPickFormat={(t) => setFormatTarget(t)}
                  />
                </div>
              ) : route === 'sync' ? (
                <SyncView onSyncDone={refresh} />
              ) : route === 'ai' ? (
                <div className="min-w-0 flex-1">
                  <AiAssistantView
                    onOpenSettings={() => openSettings('ai')}
                    onOpenItem={(itemId) => {
                      void listItems().then((all) => {
                        const found = all.find((i) => i.id === itemId);
                        if (found) {
                          showAll();
                          openRecord(found, 'detail');
                        }
                      });
                    }}
                  />
                </div>
              ) : route === 'settings' ? (
                <div className="min-w-0 flex-1">
                  <SettingsView
                    pageSize={pageSize}
                    pageSizes={PAGE_SIZES}
                    onPageSizeChange={(n) => {
                      window.localStorage.setItem('jv-page-size', String(n));
                      setPageSize(n);
                    }}
                    onReplayTour={() => setTourOpen(true)}
                    onClose={showAll}
                    initialTab={settingsTab}
                  />
                </div>
              ) : route === 'collections' ? (
                <div className="min-w-0 flex-1">
                  <CollectionsView
                    onClose={showAll}
                    onSelectCollection={(colId) => {
                      showAll();
                      setCollectionId(colId);
                    }}
                    onSelectCategory={(catId) => {
                      showAll();
                      setCategoryId(catId);
                    }}
                    onSelectTag={(tId) => {
                      showAll();
                      setTagId(tId);
                    }}
                    onSelectSmart={applySmart}
                  />
                </div>
              ) : route === 'stats' ? (
                <Suspense fallback={<p className="py-10 text-center text-sm text-muted-foreground">Yükleniyor…</p>}>
                  <StatsView refreshKey={refreshKey} />
                </Suspense>
              ) : route === 'notebook' ? (
                <div className="min-w-0 flex-1">
                  <NotebookView
                    refreshKey={refreshKey}
                    onOpenItem={(item) => openRecord(item, 'detail')}
                    onOpenSettings={() => openSettings('ai')}
                  />
                </div>
              ) : route === 'trash' ? (
                <div className="min-w-0 flex-1">
                  <TrashView refreshKey={refreshKey} />
                </div>
              ) : route === 'converter' ? (
                <ConversionStudio refreshKey={refreshKey} onDone={refresh} />
              ) : toolboxTool === 'duplicates' ? (
                <DuplicatesView onDone={refresh} onClose={closeToolboxTool} />
              ) : toolboxTool === 'merge' ? (
                <MergeTool
                  refreshKey={refreshKey}
                  onDone={refresh}
                  onClose={closeToolboxTool}
                  prefill={toolPrefill}
                />
              ) : toolboxTool === 'silence' ? (
                <SilenceTool
                  refreshKey={refreshKey}
                  onDone={refresh}
                  onClose={closeToolboxTool}
                  prefill={toolPrefill}
                />
              ) : toolboxTool === 'gif' ? (
                <GifTool
                  refreshKey={refreshKey}
                  onDone={refresh}
                  onClose={closeToolboxTool}
                  prefill={toolPrefill}
                />
              ) : toolboxTool ? (
                <SubtitleTool
                  refreshKey={refreshKey}
                  onDone={refresh}
                  onClose={closeToolboxTool}
                  prefill={toolPrefill}
                />
              ) : (
                <ToolboxHub
                  refreshKey={refreshKey}
                  onRerunJob={openToolFromHistory}
                  onPick={(toolId) => {
                    setToolPrefill(null);
                    if (toolId === 'merge') setToolboxTool('merge');
                    else if (toolId === 'silence') setToolboxTool('silence');
                    else if (toolId === 'gif') setToolboxTool('gif');
                    else if (toolId === 'subtitle') setToolboxTool('subtitle');
                    else if (toolId === 'duplicates') setToolboxTool('duplicates');
                    else openConverter();
                  }}
                />
              )}
              </Suspense>
              </main>
            </div>
          </div>

          <AddItemDialog
            open={addOpen}
            onOpenChange={setAddOpen}
            onSaved={refresh}
            initialUrl={addUrl}
          />
          <DownloadDialog
            open={urlDlOpen}
            onOpenChange={setUrlDlOpen}
            onDone={refresh}
            onPickVideo={(t) => {
              setUrlDlOpen(false);
              setFormatTarget(t);
            }}
          />
          <FormatDialog target={formatTarget} onClose={() => setFormatTarget(null)} onDone={refresh} />
          <EditorDialog source={editorSource} onClose={() => setEditorSource(null)} onDone={refresh} />
          {record && (
            <Suspense fallback={null}>
            <ItemRecord
              item={record}
              initialTab={recordInitialTab}
              onClose={() => setRecord(null)}
              onChanged={refresh}
              onPickVideo={(item) => setFormatTarget({ id: item.id, url: item.url, title: item.title })}
              onConvert={(item) => {
                if (item.local_path)
                  setEditorSource({
                    label: item.title || basename(item.local_path),
                    inputPath: item.local_path,
                    itemId: item.id,
                  });
              }}
              onAudio={startAudio}
              onPlayMedia={handlePlayMedia}
            />
            </Suspense>
          )}
          <Suspense fallback={null}>
          <MediaPlayerModal
            item={playingItem}
            initialTime={playingInitialTime}
            onClose={() => {
              setPlayingItem(null);
              setPlayingInitialTime(0);
            }}
            onConvert={(item) => {
              if (item.local_path)
                setEditorSource({
                  label: item.title || basename(item.local_path),
                  inputPath: item.local_path,
                  itemId: item.id,
                });
            }}
            onOpenItem={(item) => openRecord(item, 'detail')}
          />
          </Suspense>
          <BulkImportDialog open={bulkOpen} onOpenChange={setBulkOpen} onDone={refresh} />
          <XSyncReviewDialog
            onDone={refresh}
            onPickFormat={(t) => setFormatTarget(t)}
          />
          <WelcomeDialog open={tourOpen} onOpenChange={setTourOpen} />
          <OnboardingWizard
            open={wizardOpen}
            onOpenChange={setWizardOpen}
            onOpenSettings={() => openSettings('ai')}
            onSaved={refresh}
          />
          <QuickDownloadDialog
            open={quickDlOpen}
            onOpenChange={setQuickDlOpen}
            initialUrl={quickDlUrl}
            onStarted={() => {
              goDownloads();
              refresh();
            }}
          />
          <ClipboardWatcher
            onDone={refresh}
            onDownload={(url) => {
              setQuickDlUrl(url);
              setQuickDlOpen(true);
            }}
          />
          {/* Tepsi hızlı eylemleri: panodan kaydet + indirmeleri duraklat. */}
          <TrayActions onSaved={refresh} />
          {/* Tarayıcı eklentisinin devrettiği indirmeler: diyalog yok, doğrudan kuyruk. */}
          <DownloadCaptureBridge onStarted={refresh} />
          <CommandPalette
            open={paletteOpen}
            onOpenChange={setPaletteOpen}
            commands={paletteCommands}
            onOpenItem={(item) => {
              showAll();
              openRecord(item, 'detail');
            }}
          />
        </div>
      </TooltipProvider>
      )}
      </ErrorBoundary>
      </ComponentInstallerProvider>
    </NoticeProvider>
  );
}

export default App;
