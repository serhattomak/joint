import { Captions, ChevronRight, Combine, Copy, Film, Scissors, Wrench } from 'lucide-react';
import { PageSurface } from '@/components/ui/page-surface';
import { ConversionHistory } from '@/components/conversion/ConversionHistory';
import { TOOL_JOB_KINDS } from '@/lib/media-jobs';
import type { ConversionJobRow } from '@/lib/db/types';

export type ToolboxToolId = 'merge' | 'silence' | 'gif' | 'subtitle' | 'duplicates';

interface ToolboxHubProps {
  onPick: (toolId: ToolboxToolId) => void;
  refreshKey: number;
  onRerunJob: (row: ConversionJobRow) => void;
}

const TOOLS: { id: ToolboxToolId; icon: React.ReactNode; title: string; desc: string }[] = [
  {
    id: 'duplicates',
    icon: <Copy />,
    title: 'Yinelenenler & Temizlik',
    desc: 'Kopya URL, dosya tekrarları ve yetim dosyaları temizle.',
  },
  {
    id: 'merge',
    icon: <Combine />,
    title: 'Birleştir',
    desc: 'Birden çok videoyu tek dosyada topla.',
  },
  {
    id: 'silence',
    icon: <Scissors />,
    title: 'Sessizlik Kırpma',
    desc: 'Sessiz bölümleri otomatik temizle.',
  },
  {
    id: 'gif',
    icon: <Film />,
    title: 'GIF / WebM',
    desc: 'Kısa kliplerden paylaşımlık döngüler yap.',
  },
  {
    id: 'subtitle',
    icon: <Captions />,
    title: 'Altyazı',
    desc: 'Altyazı göm, çıkar veya otomatik üret.',
  },
];

/*
 * Araçlar — Ayarlar'ın gruplandırılmış liste dili: tek opak kart, hairline
 * satırlar, solda tinted ikon çipi, sağda açılış oku. Araç seçilince doğrudan
 * açılır; arada ikinci bir "aç" adımı yok.
 *
 * Altında ortak medya işi geçmişi: aynı `conversion_jobs` tablosunun araç
 * türleri. Geçmiş satırı formu doldurur, işi kendiliğinden başlatmaz.
 */
export function ToolboxHub({ onPick, refreshKey, onRerunJob }: ToolboxHubProps) {
  return (
    <PageSurface
      icon={<Wrench strokeWidth={2} />}
      title="Araçlar"
      description="Arşivdeki medyayı yerelde işleyen araçlar."
      width="4xl"
    >
      <div className="flex flex-col gap-6">
        <div className="settings-card flex flex-col divide-y divide-border/70 overflow-hidden">
          {TOOLS.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => onPick(t.id)}
              className="group flex items-center gap-3 px-4 py-3 text-left transition-colors duration-150 ease-out hover:bg-muted/40"
            >
              <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary [&_svg]:size-[18px]">
                {t.icon}
              </span>
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="text-sm font-medium">{t.title}</span>
                <span className="text-micro text-muted-foreground">{t.desc}</span>
              </span>
              <ChevronRight
                className="size-4 shrink-0 text-muted-foreground transition-transform duration-150 ease-out group-hover:translate-x-0.5"
                aria-hidden
              />
            </button>
          ))}
        </div>

        <ConversionHistory
          refreshKey={refreshKey}
          kinds={TOOL_JOB_KINDS}
          title="Araç geçmişi"
          description="Birleştirme, sessizlik, GIF ve altyazı işleri; uygulama yeniden açıldığında da kalır."
          emptyTitle="Henüz araç işi yok"
          emptyText="Bir araçta iş çalıştırdığında sonuç burada listelenir; satırdan aynı ayarlarla formu doldurabilirsin."
          onRerun={onRerunJob}
        />
      </div>
    </PageSurface>
  );
}
