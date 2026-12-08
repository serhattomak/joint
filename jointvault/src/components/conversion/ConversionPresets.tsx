import { useEffect, useState } from 'react';
import { Bookmark, Check, Pencil, Trash2, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { ConfirmDialog } from '@/components/ui/alert-dialog';
import type { ConversionOptions } from '@/lib/conversion';
import {
  addPreset,
  isPresetNameTaken,
  newPreset,
  readPresets,
  removePreset,
  renamePreset,
  sanitizePresetName,
  writePresets,
  type ConversionPreset,
} from '@/lib/conversion-presets';

interface ConversionPresetsProps {
  target: string;
  options: ConversionOptions;
  /** Seçili kaynakların ortak hedef kimlikleri; preset hedefi bunlardan biri olmalı. */
  allowedTargets: string[];
  disabled: boolean;
  onApply: (target: string, options: ConversionOptions) => void;
}

/*
 * Adlandırılmış dönüşüm ayarları. Kart içinde kart yok: bu blok yalnız
 * hairline satırlar ve satır içi form kullanır. Kayıt localStorage'da yaşar.
 */
export function ConversionPresets({
  target,
  options,
  allowedTargets,
  disabled,
  onApply,
}: ConversionPresetsProps) {
  const [presets, setPresets] = useState<ConversionPreset[]>([]);
  const [saving, setSaving] = useState(false);
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [managing, setManaging] = useState(false);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameName, setRenameName] = useState('');
  const [deleteTarget, setDeleteTarget] = useState<ConversionPreset | null>(null);

  useEffect(() => {
    setPresets(readPresets(window.localStorage));
  }, []);

  const commit = (next: ConversionPreset[]): void => {
    setPresets(next);
    try {
      writePresets(window.localStorage, next);
    } catch {
      setError('Presetler kaydedilemedi.');
    }
  };

  const startSave = (): void => {
    setSaving(true);
    setManaging(false);
    setError(null);
    setName('');
  };

  const save = (): void => {
    const clean = sanitizePresetName(name);
    if (!clean) {
      setError('Preset adı gerekli.');
      return;
    }
    if (isPresetNameTaken(presets, clean)) {
      setError('Bu ad zaten var.');
      return;
    }
    const preset = newPreset(clean, target, options);
    if (!preset) {
      setError('Preset oluşturulamadı.');
      return;
    }
    commit(addPreset(presets, preset));
    setSaving(false);
    setError(null);
  };

  const apply = (id: string): void => {
    const preset = presets.find((item) => item.id === id);
    if (!preset) return;
    if (!allowedTargets.includes(preset.target)) {
      setError('Bu preset seçili kaynaklara uygulanamaz.');
      return;
    }
    setError(null);
    onApply(preset.target, preset.options);
  };

  const startRename = (preset: ConversionPreset): void => {
    setRenamingId(preset.id);
    setRenameName(preset.name);
    setError(null);
  };

  const saveRename = (preset: ConversionPreset): void => {
    const clean = sanitizePresetName(renameName);
    if (!clean) {
      setError('Preset adı gerekli.');
      return;
    }
    if (isPresetNameTaken(presets, clean, preset.id)) {
      setError('Bu ad zaten var.');
      return;
    }
    commit(renamePreset(presets, preset.id, clean));
    setRenamingId(null);
    setError(null);
  };

  return (
    <div className="flex flex-col gap-2 border-b border-border/70 pb-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="flex items-center gap-1.5 text-micro font-medium">
          <Bookmark className="size-3.5 text-muted-foreground" aria-hidden />
          Preset
        </span>
        <Select
          label="Kaydedilmiş dönüşüm ayarı"
          className="w-44"
          size="sm"
          value=""
          placeholder={presets.length > 0 ? 'Preset seç' : 'Henüz preset yok'}
          disabled={disabled || presets.length === 0}
          options={presets.map((preset) => ({
            value: preset.id,
            label: preset.name,
            hint: `.${preset.target}`,
          }))}
          onValueChange={apply}
        />
        <Button variant="ghost" size="xs" onClick={startSave} disabled={disabled}>
          Kaydet
        </Button>
        <Button
          variant="ghost"
          size="xs"
          onClick={() => {
            setManaging((value) => !value);
            setSaving(false);
            setError(null);
          }}
          disabled={disabled || presets.length === 0}
        >
          {managing ? 'Kapat' : 'Yönet'}
        </Button>
      </div>

      {saving && (
        <div className="flex flex-wrap items-center gap-2">
          <Input
            value={name}
            onChange={(event) => setName(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') save();
              if (event.key === 'Escape') setSaving(false);
            }}
            placeholder="Preset adı"
            aria-label="Preset adı"
            maxLength={40}
            autoFocus
            className="w-56"
          />
          <Button size="sm" onClick={save}>
            <Check /> Kaydet
          </Button>
          <Button variant="ghost" size="sm" onClick={() => setSaving(false)}>
            <X /> Vazgeç
          </Button>
        </div>
      )}

      {managing && (
        <ul className="flex flex-col divide-y divide-border/70">
          {presets.map((preset) => (
            <li key={preset.id} className="flex min-w-0 items-center gap-2 py-1.5">
              {renamingId === preset.id ? (
                <>
                  <Input
                    value={renameName}
                    onChange={(event) => setRenameName(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') saveRename(preset);
                      if (event.key === 'Escape') setRenamingId(null);
                    }}
                    aria-label={`${preset.name} için yeni ad`}
                    maxLength={40}
                    autoFocus
                    className="h-7 w-56"
                  />
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    onClick={() => saveRename(preset)}
                    aria-label="Yeni adı kaydet"
                  >
                    <Check />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    onClick={() => setRenamingId(null)}
                    aria-label="Yeniden adlandırmadan vazgeç"
                  >
                    <X />
                  </Button>
                </>
              ) : (
                <>
                  <span className="min-w-0 flex-1 truncate text-sm">{preset.name}</span>
                  <span className="shrink-0 font-mono text-2xs text-muted-foreground">
                    .{preset.target}
                  </span>
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    onClick={() => startRename(preset)}
                    aria-label={`${preset.name} presetini yeniden adlandır`}
                  >
                    <Pencil />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    onClick={() => setDeleteTarget(preset)}
                    aria-label={`${preset.name} presetini sil`}
                  >
                    <Trash2 />
                  </Button>
                </>
              )}
            </li>
          ))}
        </ul>
      )}

      {error && <p className="text-2xs text-destructive">{error}</p>}

      <ConfirmDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null);
        }}
        title="Preset silinsin mi?"
        description={
          deleteTarget ? `"${deleteTarget.name}" ayar kaydı silinir; dosyalara dokunulmaz.` : ''
        }
        confirmLabel="Sil"
        onConfirm={() => {
          if (deleteTarget) commit(removePreset(presets, deleteTarget.id));
          setDeleteTarget(null);
        }}
      />
    </div>
  );
}
