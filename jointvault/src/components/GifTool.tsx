import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, FilePlus2, Film, RotateCcw, Sparkles } from 'lucide-react';
import { open as openDialog } from '@tauri-apps/plugin-dialog';
import { Button } from '@/components/ui/button';
import { PageSurface } from '@/components/ui/page-surface';
import { Select } from '@/components/ui/select';
import { TrimEditor } from '@/components/TrimEditor';
import { useNotice } from '@/components/ui/notice';
import { listItems, recordConversionJob, updateItem } from '@/lib/db/client';
import type { ConversionJobRow, Item } from '@/lib/db/types';
import { startGif, useGifProgress, type GifFormat } from '@/lib/gif';
import { basenameOf, gifOutputPath } from '@/lib/convert-path';
import { cancelMediaJob, inspectExistingPaths } from '@/lib/conversion-run';
import { useComponentInstaller } from '@/components/ComponentInstaller';
import { missingComponentText, parseMissingComponent } from '@/lib/components';
import { describeError } from '@/lib/errors';
import { toVaultSources } from '@/lib/vault-sources';

interface GifSource {
  label: string;
  inputPath: string;
  itemId?: string;
}

interface GifOutput {
  label: string;
  path: string;
}

interface GifToolProps {
  refreshKey: number;
  onDone: () => void;
  /** Verilirse başlıkta "Araçlar'a dön" eylemi çizilir. */
  onClose?: () => void;
  /** Araç geçmişinden gelen form dolgusu; iş kendiliğinden başlamaz. */
  prefill?: ConversionJobRow | null;
}

const WIDTHS = [320, 480, 640];
const FPSES = [10, 12, 15];
const MAX_SECS: Record<GifFormat, number> = { gif: 15, webm: 30 };

export function GifTool({ refreshKey, onDone, onClose, prefill }: GifToolProps) {
  const notice = useNotice();
  const [sources, setSources] = useState<GifSource[]>([]);
  const [vaultLoaded, setVaultLoaded] = useState(false);
  const [selected, setSelected] = useState<GifSource | null>(null);
  const [format, setFormat] = useState<GifFormat>('gif');
  const [width, setWidth] = useState(480);
  const [fps, setFps] = useState(12);
  const [from, setFrom] = useState(0);
  const [to, setTo] = useState(0);
  const [percent, setPercent] = useState(0);
  const [phase, setPhase] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [outputs, setOutputs] = useState<GifOutput[]>([]);
  const jobIdRef = useRef<string | null>(null);
  const appliedPrefillRef = useRef<string | null>(null);
  const installer = useComponentInstaller();

  useEffect(() => {
    void listItems()
      .then((items: Item[]) => {
        const next = toVaultSources(items);
        setSources(next);
        setSelected((prev) => (prev && next.some((s) => s.inputPath === prev.inputPath) ? prev : null));
        setVaultLoaded(true);
      })
      .catch(() => {
        setSources([]);
        setVaultLoaded(true);
      });
  }, [refreshKey]);

  useEffect(() => {
    if (!prefill || prefill.job_kind !== 'gif' || !vaultLoaded) return;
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
      const format = prefill.settings.format;
      if (format === 'gif' || format === 'webm') setFormat(format);
      const width = prefill.settings.width;
      if (typeof width === 'number' && Number.isFinite(width)) setWidth(width);
      const fps = prefill.settings.fps;
      if (typeof fps === 'number' && Number.isFinite(fps)) setFps(fps);
      const from = prefill.settings.from;
      if (typeof from === 'number' && Number.isFinite(from)) setFrom(from);
      const to = prefill.settings.to;
      if (typeof to === 'number' && Number.isFinite(to)) setTo(to);
      setError(null);
      notice.push({ text: 'Geçmişten yüklendi; üretimi yeniden başlatabilirsin.', tone: 'info' });
    });
    return () => {
      live = false;
    };
  }, [prefill, vaultLoaded, sources, notice]);

  useGifProgress((e) => {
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

  const segLen = to - from;
  const limit = MAX_SECS[format];
  const overLimit = segLen > limit;

  const run = async (): Promise<void> => {
    if (busy || !selected) return;
    if (!(to > from)) {
      setError('Önce zaman çizelgesinden bir aralık seç (bitiş başlangıçtan büyük olmalı).');
      return;
    }
    if (overLimit) {
      const label = format === 'gif' ? 'GIF' : 'WebM';
      setError(`${label} en fazla ${limit} saniyelik bölümden üretilebilir (seçili: ${segLen.toFixed(1)} sn). Aralığı kısalt.`);
      return;
    }
    const output = gifOutputPath(selected.inputPath, format);
    setBusy(true);
    setError(null);
    setPercent(0);
    setPhase('hazırlanıyor');
    const jobId = crypto.randomUUID();
    jobIdRef.current = jobId;
    const startedAt = Date.now();
    const res = await startGif(selected.inputPath, output, { format, from, to, width, fps }, jobId);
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
            target: format,
            sourceKind: 'video',
            status: 'cancelled',
            kind: 'gif',
            settings: { format, from, to, width, fps },
            durationMs,
          });
        } catch {
          notice.push({ text: 'İş geçmişi yazılamadı.', tone: 'info' });
        }
        return;
      }
      const missing = parseMissingComponent(res.error);
      if (missing) {
        // Eksik bileşen: kurulum akışını aç; kurulunca üretimi otomatik yeniden dene.
        setBusy(false);
        const outcome = await installer.request(missing.id, () => void run());
        // İndirilemeyen bileşende diyalog açılmaz; dürüst metne düşülür.
        if (outcome === 'unavailable') setError(missingComponentText(missing));
        return;
      }
      const shown = describeError(res.error, 'GIF/WebM üretimi başarısız.');
      setError(shown);
      setBusy(false);
      try {
        await recordConversionJob({
          id: res.jobId,
          inputPath: selected.inputPath,
          inputs: [selected.inputPath],
          outputPaths: [],
          target: format,
          sourceKind: 'video',
          status: 'error',
          error: shown,
          kind: 'gif',
          settings: { format, from, to, width, fps },
          durationMs,
        });
      } catch {
        notice.push({ text: 'İş geçmişi yazılamadı.', tone: 'info' });
      }
      return;
    }
    setPercent(100);
    if (selected.itemId) {
      try {
        await updateItem(selected.itemId, { converted_path: output });
      } catch (e) {
        setError(typeof e === 'string' ? e : 'Vault kaydı güncellenemedi.');
        setBusy(false);
        return;
      }
    }
    try {
      await recordConversionJob({
        id: res.jobId,
        inputPath: selected.inputPath,
        inputs: [selected.inputPath],
        outputPaths: [output],
        target: format,
        sourceKind: 'video',
        status: 'done',
        kind: 'gif',
        settings: { format, from, to, width, fps },
        durationMs,
      });
    } catch {
      notice.push({ text: 'İş geçmişi yazılamadı.', tone: 'info' });
    }
    setOutputs((prev) => [{ label: basenameOf(output), path: output }, ...prev]);
    setBusy(false);
    onDone();
  };

  const output = selected ? gifOutputPath(selected.inputPath, format) : '';

  const cancel = (): void => {
    if (jobIdRef.current) void cancelMediaJob(jobIdRef.current);
  };

  return (
    <PageSurface
      icon={<Film />}
      title="GIF / WebM"
      description="Kısa kliplerden paylaşımlık döngüler yap."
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
              Döngü yapmak için soldan bir kaynak seç.
            </p>
          ) : (
            <>
              <TrimEditor
                inputPath={selected.inputPath}
                from={from}
                to={to}
                onFromChange={setFrom}
                onToChange={setTo}
                disabled={busy}
              />
              <h3 className="text-micro font-medium text-muted-foreground">Biçim</h3>
              <div className="grid gap-2 sm:grid-cols-2" role="radiogroup" aria-label="Çıktı biçimi">
                {(['gif', 'webm'] as GifFormat[]).map((f) => {
                  const active = format === f;
                  return (
                    <button
                      key={f}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      onClick={() => !busy && setFormat(f)}
                      disabled={busy}
                      className={`flex flex-col gap-1 rounded-xl border p-3 text-left transition disabled:opacity-60 ${
                        active ? 'border-primary/40 bg-primary/5' : 'border-border hover:border-primary/30'
                      }`}
                    >
                      <span className="font-display text-[15px]">{f === 'gif' ? 'GIF' : 'WebM'}</span>
                      <span className="text-xs text-muted-foreground">
                        {f === 'gif' ? 'Paletli, her yerde oynar — en fazla 15 sn.' : 'Küçük VP9 video — en fazla 30 sn.'}
                      </span>
                    </button>
                  );
                })}
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <span className="flex items-center gap-2 text-sm text-muted-foreground">
                  Genişlik
                  <Select
                    label="Çıktı genişliği"
                    className="w-24"
                    size="sm"
                    disabled={busy}
                    value={String(width)}
                    onValueChange={(v) => setWidth(Number(v))}
                    options={WIDTHS.map((w) => ({ value: String(w), label: `${w}px` }))}
                  />
                </span>
                <span className="flex items-center gap-2 text-sm text-muted-foreground">
                  Kare hızı
                  <Select
                    label="Saniyedeki kare sayısı"
                    className="w-24"
                    size="sm"
                    disabled={busy}
                    value={String(fps)}
                    onValueChange={(v) => setFps(Number(v))}
                    options={FPSES.map((f) => ({ value: String(f), label: `${f} fps` }))}
                  />
                </span>
                <span className="text-xs tabular-nums text-muted-foreground">
                  Seçim: {segLen.toFixed(1)} sn / en fazla {limit} sn
                </span>
              </div>
              {overLimit && (
                <p className="text-sm text-destructive">
                  Seçili bölüm {limit} saniyeden uzun — {format === 'gif' ? 'GIF' : 'WebM'} için aralığı kısalt.
                </p>
              )}
              <p className="truncate font-mono text-xs text-muted-foreground" title={output}>
                → {output}
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <Button onClick={() => void run()} disabled={busy || overLimit}>
                  <Sparkles /> {busy ? `${phase || 'üretiliyor'} · %${percent}` : 'Üret'}
                </Button>
                {busy && (
                  <Button variant="outline" size="sm" onClick={cancel}>
                    İptal
                  </Button>
                )}
                {error && (
                  <Button variant="outline" size="sm" onClick={() => void run()} disabled={busy}>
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
              {outputs.length > 0 && (
                <div className="flex flex-col gap-1 border-t border-border pt-3">
                  <h4 className="text-micro font-medium text-muted-foreground">
                    Bu oturumda üretilenler
                  </h4>
                  <ul className="flex flex-col gap-1">
                    {outputs.map((o) => (
                      <li key={o.path} className="min-w-0">
                        <p className="truncate text-sm">{o.label}</p>
                        <p className="truncate font-mono text-xs text-muted-foreground">{o.path}</p>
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
