import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, FilePlus2, Play, RotateCcw, Scissors, Sparkles } from 'lucide-react';
import { open as openDialog } from '@tauri-apps/plugin-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { PageSurface } from '@/components/ui/page-surface';
import { useNotice } from '@/components/ui/notice';
import { listItems, recordConversionJob, updateItem } from '@/lib/db/client';
import type { ConversionJobRow, Item } from '@/lib/db/types';
import { startSilence, useSilenceProgress, type SilencePreset } from '@/lib/silence';
import { basenameOf, silenceOutputPath } from '@/lib/convert-path';
import { cancelMediaJob, inspectExistingPaths } from '@/lib/conversion-run';
import { useComponentInstaller } from '@/components/ComponentInstaller';
import { missingComponentText, parseMissingComponent } from '@/lib/components';
import { describeError } from '@/lib/errors';
import { toVaultSources } from '@/lib/vault-sources';

interface SilenceSource {
  label: string;
  inputPath: string;
  itemId?: string;
}

interface SilenceOutput {
  label: string;
  path: string;
  preview: boolean;
}

interface SilenceToolProps {
  refreshKey: number;
  onDone: () => void;
  /** Verilirse başlıkta "Araçlar'a dön" eylemi çizilir. */
  onClose?: () => void;
  /** Araç geçmişinden gelen form dolgusu; iş kendiliğinden başlamaz. */
  prefill?: ConversionJobRow | null;
}

const PRESETS: { id: SilencePreset; title: string; hint: string }[] = [
  { id: 'strict', title: 'Sıkı', hint: 'Kısa duraklamaları bile kırpar — tempolu sonuç.' },
  { id: 'normal', title: 'Normal', hint: 'Dengeli temizlik — çoğu kayıt için ideal.' },
  { id: 'loose', title: 'Gevşek', hint: 'Sadece bariz sessizlikleri kırpar — doğal akış.' },
];

export function SilenceTool({ refreshKey, onDone, onClose, prefill }: SilenceToolProps) {
  const notice = useNotice();
  const [sources, setSources] = useState<SilenceSource[]>([]);
  const [vaultLoaded, setVaultLoaded] = useState(false);
  const [selected, setSelected] = useState<SilenceSource | null>(null);
  const [preset, setPreset] = useState<SilencePreset>('normal');
  const [percent, setPercent] = useState(0);
  const [phase, setPhase] = useState('');
  const [busy, setBusy] = useState(false);
  const [ranPreview, setRanPreview] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [outputs, setOutputs] = useState<SilenceOutput[]>([]);
  const jobIdRef = useRef<string | null>(null);
  const appliedPrefillRef = useRef<string | null>(null);
  const installer = useComponentInstaller();

  useEffect(() => {
    void listItems()
      .then((items: Item[]) => {
        const next = toVaultSources(items);
        setSources(next);
        setSelected((prev) => prev && next.some((s) => s.inputPath === prev.inputPath) ? prev : null);
        setVaultLoaded(true);
      })
      .catch(() => {
        setSources([]);
        setVaultLoaded(true);
      });
  }, [refreshKey]);

  useEffect(() => {
    if (!prefill || prefill.job_kind !== 'silence' || !vaultLoaded) return;
    if (appliedPrefillRef.current === prefill.id) return;
    const input = prefill.inputs[0] ?? prefill.input_path;
    let live = true;
    void inspectExistingPaths([input]).then((existing) => {
      if (!live) return;
      appliedPrefillRef.current = prefill.id;
      if (existing === null) {
        setError('Kaynak dosyanın durumu okunamadı.');
        return;
      }
      if (!existing.has(input)) {
        setError(`Kaynak dosya artık yok: ${basenameOf(input)}.`);
        return;
      }
      setSelected({
        label: basenameOf(input),
        inputPath: input,
        itemId: sources.find((source) => source.inputPath === input)?.itemId,
      });
      const preset = prefill.settings.preset;
      if (preset === 'strict' || preset === 'normal' || preset === 'loose') {
        setPreset(preset);
      }
      setError(null);
      notice.push({ text: 'Geçmişten yüklendi; işlemi yeniden başlatabilirsin.', tone: 'info' });
    });
    return () => {
      live = false;
    };
  }, [prefill, vaultLoaded, sources, notice]);

  useSilenceProgress((e) => {
    if (e.jobId === jobIdRef.current) {
      setPercent(Math.round(e.percent));
      if (e.phase) setPhase(e.phase);
    }
  });

  const pickExternal = async (): Promise<void> => {
    try {
      const picked = await openDialog({ multiple: false });
      const path = typeof picked === 'string' ? picked : null;
      if (path) setSelected({ label: basenameOf(path), inputPath: path });
    } catch {
      /* vazgeçme sessiz */
    }
  };

  const run = async (preview: boolean): Promise<void> => {
    if (busy || !selected) return;
    const output = silenceOutputPath(selected.inputPath, preset, preview);
    setBusy(true);
    setError(null);
    setPercent(0);
    setPhase('hazırlanıyor');
    const jobId = crypto.randomUUID();
    jobIdRef.current = jobId;
    const startedAt = Date.now();
    const res = await startSilence(selected.inputPath, output, preset, preview, jobId);
    const durationMs = Date.now() - startedAt;
    if (!res.ok) {
      if (res.cancelled) {
        setPercent(0);
        setPhase('');
        setBusy(false);
        try {
          await recordConversionJob({
            id: res.jobId,
            inputPath: selected.inputPath,
            inputs: [selected.inputPath],
            outputPaths: [],
            target: 'mp4',
            sourceKind: 'video',
            status: 'cancelled',
            kind: 'silence',
            settings: { preset, preview },
            durationMs,
          });
        } catch {
          notice.push({ text: 'İş geçmişi yazılamadı.', tone: 'info' });
        }
        return;
      }
      const missing = parseMissingComponent(res.error);
      if (missing) {
        // Eksik bileşen: kurulum akışını aç; kurulunca AYNI işi (önizleme/tam) otomatik dene.
        setBusy(false);
        const outcome = await installer.request(missing.id, () => void run(preview));
        // İndirilemeyen bileşende diyalog açılmaz; dürüst metne düşülür.
        if (outcome === 'unavailable') setError(missingComponentText(missing));
        return;
      }
      const shown = describeError(res.error, 'Sessizlik kırpma başarısız.');
      setError(shown);
      setBusy(false);
      try {
        await recordConversionJob({
          id: res.jobId,
          inputPath: selected.inputPath,
          inputs: [selected.inputPath],
          outputPaths: [],
          target: 'mp4',
          sourceKind: 'video',
          status: 'error',
          error: shown,
          kind: 'silence',
          settings: { preset, preview },
          durationMs,
        });
      } catch {
        notice.push({ text: 'İş geçmişi yazılamadı.', tone: 'info' });
      }
      return;
    }
    setPercent(100);
    try {
      await recordConversionJob({
        id: res.jobId,
        inputPath: selected.inputPath,
        inputs: [selected.inputPath],
        outputPaths: [output],
        target: 'mp4',
        sourceKind: 'video',
        status: 'done',
        kind: 'silence',
        settings: { preset, preview },
        durationMs,
      });
    } catch {
      notice.push({ text: 'İş geçmişi yazılamadı.', tone: 'info' });
    }
    if (!preview && selected.itemId) {
      try {
        await updateItem(selected.itemId, { converted_path: output });
      } catch (e) {
        setError(typeof e === 'string' ? e : 'Vault kaydı güncellenemedi.');
        setBusy(false);
        return;
      }
    }
    if (preview) setRanPreview(true);
    setOutputs((prev) => [{ label: basenameOf(output), path: output, preview }, ...prev]);
    setBusy(false);
    onDone();
  };

  const output = selected ? silenceOutputPath(selected.inputPath, preset, false) : '';

  const cancel = (): void => {
    if (jobIdRef.current) void cancelMediaJob(jobIdRef.current);
  };

  return (
    <PageSurface
      icon={<Scissors />}
      title="Sessizlik Kırpma"
      description="Sessiz bölümleri otomatik temizle."
      width="5xl"
      actions={
        onClose ? (
          <Button variant="outline" size="sm" onClick={onClose}>
            <ArrowLeft /> Araçlar&apos;a dön
          </Button>
        ) : undefined
      }
    >
      <div className="grid gap-4 lg:grid-cols-[280px_1fr]">
        <section className="settings-card flex min-h-0 flex-col gap-2 p-3">
          <div className="flex items-center justify-between">
            <h3 className="text-micro font-medium text-muted-foreground">Kaynak</h3>
            <Button variant="ghost" size="sm" onClick={() => void pickExternal()}>
              <FilePlus2 /> Dosya seç
            </Button>
          </div>
          <ul className="flex max-h-96 flex-col gap-1 overflow-y-auto">
            {sources.length === 0 && (
              <li className="px-1 py-6 text-center text-xs text-muted-foreground">
                Henüz kaynak yok. İndirilenler otomatik listelenir, harici dosya seçebilirsin.
              </li>
            )}
            {sources.map((s) => {
              const active = selected?.inputPath === s.inputPath;
              return (
                <li key={`${s.itemId ?? 'ext'}:${s.inputPath}`}>
                  <button
                    type="button"
                    onClick={() => !busy && setSelected(s)}
                    disabled={busy}
                    aria-pressed={active}
                    className={`w-full truncate rounded-lg px-2.5 py-2 text-left text-sm transition disabled:opacity-60 ${
                      active ? 'bg-primary/10 text-foreground' : 'text-muted-foreground hover:text-foreground'
                    }`}
                  >
                    {s.label}
                  </button>
                </li>
              );
            })}
          </ul>
        </section>

        <section className="settings-card flex min-h-0 flex-col gap-3 p-4">
          {!selected ? (
            <p className="py-10 text-center text-sm text-muted-foreground">
              Sessizlikleri temizlemek için soldan bir kaynak seç.
            </p>
          ) : (
            <>
              <h3 className="text-micro font-medium text-muted-foreground">
                Hazırlık seviyesi
              </h3>
              <div className="grid gap-2 sm:grid-cols-3" role="radiogroup" aria-label="Sessizlik kırpma hazırlığı">
                {PRESETS.map((p) => {
                  const active = preset === p.id;
                  return (
                    <button
                      key={p.id}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      onClick={() => !busy && setPreset(p.id)}
                      disabled={busy}
                      className={`flex flex-col gap-1 rounded-xl border p-3 text-left transition disabled:opacity-60 ${
                        active ? 'border-primary/40 bg-primary/5' : 'border-border hover:border-primary/30'
                      }`}
                    >
                      <span className="font-display text-[15px]">{p.title}</span>
                      <span className="text-xs text-muted-foreground">{p.hint}</span>
                    </button>
                  );
                })}
              </div>
              <p className="truncate font-mono text-xs text-muted-foreground" title={output}>
                → {output}
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <Button variant="outline" onClick={() => void run(true)} disabled={busy}>
                  <Play /> {busy ? `${phase || 'çalışıyor'} · %${percent}` : '30sn önizle'}
                </Button>
                <Button onClick={() => void run(false)} disabled={busy}>
                  <Sparkles /> {busy ? `${phase || 'çalışıyor'} · %${percent}` : 'Temizle'}
                </Button>
                {busy && (
                  <Button variant="outline" size="sm" onClick={cancel}>
                    İptal
                  </Button>
                )}
                {error && (
                  <Button variant="outline" size="sm" onClick={() => void run(false)} disabled={busy}>
                    <RotateCcw /> Tekrar dene
                  </Button>
                )}
              </div>
              {busy && (
                <div className="h-1.5 overflow-hidden rounded bg-muted">
                  <div className="h-full rounded bg-primary transition-[width]" style={{ width: `${percent}%` }} />
                </div>
              )}
              {error && <p className="text-sm text-destructive">{error}</p>}
              {ranPreview && !busy && !error && (
                <p className="text-xs text-muted-foreground">
                  Önizleme hazır — ilk 30 saniyenin temizlenmiş hâli yukarıdaki listede. Beğendiysen Temizle ile tamamını üret.
                </p>
              )}
              {outputs.length > 0 && (
                <div className="flex flex-col gap-1 border-t border-border pt-3">
                  <h4 className="text-micro font-medium text-muted-foreground">
                    Bu oturumda üretilenler
                  </h4>
                  <ul className="flex flex-col gap-1">
                    {outputs.map((o) => (
                      <li key={o.path} className="flex min-w-0 items-center gap-2">
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-sm">{o.label}</p>
                          <p className="truncate font-mono text-xs text-muted-foreground">{o.path}</p>
                        </div>
                        {o.preview && (
                          <Badge variant="outline">önizleme</Badge>
                        )}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </>
          )}
        </section>
      </div>
    </PageSurface>
  );
}
