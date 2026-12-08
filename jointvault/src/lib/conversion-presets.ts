/*
 * Dönüştürücü presetleri — localStorage'da yaşar (`jv-convert-presets`).
 * Veritabanına yazılmaz: preset bir arayüz tercihidir, arşiv verisi değil.
 * Buradaki fonksiyonlar SAF'tır; bozuk kayıt uygulamayı düşürmez.
 */
import { applyConversionOptions, type ConversionOptions } from './conversion';

export const PRESET_STORAGE_KEY = 'jv-convert-presets';
export const PRESET_NAME_MAX = 40;

export interface ConversionPreset {
  id: string;
  name: string;
  target: string;
  options: ConversionOptions;
}

export interface PresetStorage {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
}

export function sanitizePresetName(name: string): string {
  return name.replace(/\s+/g, ' ').trim().slice(0, PRESET_NAME_MAX);
}

const folded = (name: string): string =>
  sanitizePresetName(name).toLocaleLowerCase('tr-TR');

export function isPresetNameTaken(
  presets: ConversionPreset[],
  name: string,
  exceptId?: string,
): boolean {
  const target = folded(name);
  if (!target) return false;
  return presets.some(
    (preset) => preset.id !== exceptId && folded(preset.name) === target,
  );
}

export function newPreset(
  name: string,
  target: string,
  options: ConversionOptions,
  id: string = crypto.randomUUID(),
): ConversionPreset | null {
  const clean = sanitizePresetName(name);
  if (!clean || !target.trim()) return null;
  return {
    id,
    name: clean,
    target,
    options: applyConversionOptions(options as unknown as Record<string, unknown>),
  };
}

/** Aynı kimlik varsa değiştirir, yoksa sona ekler. */
export function addPreset(
  presets: ConversionPreset[],
  preset: ConversionPreset,
): ConversionPreset[] {
  const index = presets.findIndex((item) => item.id === preset.id);
  if (index >= 0) {
    const next = [...presets];
    next[index] = preset;
    return next;
  }
  return [...presets, preset];
}

export function renamePreset(
  presets: ConversionPreset[],
  id: string,
  name: string,
): ConversionPreset[] {
  const clean = sanitizePresetName(name);
  if (!clean) return presets;
  return presets.map((preset) => (preset.id === id ? { ...preset, name: clean } : preset));
}

export function removePreset(presets: ConversionPreset[], id: string): ConversionPreset[] {
  return presets.filter((preset) => preset.id !== id);
}

function parsePreset(raw: unknown): ConversionPreset | null {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const id = typeof record.id === 'string' ? record.id.trim() : '';
  const name = sanitizePresetName(typeof record.name === 'string' ? record.name : '');
  const target = typeof record.target === 'string' ? record.target.trim() : '';
  const options =
    record.options !== null &&
    typeof record.options === 'object' &&
    !Array.isArray(record.options)
      ? (record.options as Record<string, unknown>)
      : null;
  if (!id || !name || !target || !options) return null;
  return { id, name, target, options: applyConversionOptions(options) };
}

/** Depodaki ham JSON'u doğrulanmış listeye çevirir; bozuk kayıtlar düşer. */
export function parsePresets(raw: string | null): ConversionPreset[] {
  if (!raw) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const out: ConversionPreset[] = [];
  const ids = new Set<string>();
  const names = new Set<string>();
  for (const item of parsed) {
    const preset = parsePreset(item);
    if (!preset || ids.has(preset.id) || names.has(folded(preset.name))) continue;
    ids.add(preset.id);
    names.add(folded(preset.name));
    out.push(preset);
  }
  return out;
}

export function readPresets(storage: PresetStorage): ConversionPreset[] {
  try {
    return parsePresets(storage.getItem(PRESET_STORAGE_KEY));
  } catch {
    return [];
  }
}

export function writePresets(storage: PresetStorage, presets: ConversionPreset[]): void {
  storage.setItem(PRESET_STORAGE_KEY, JSON.stringify(presets));
}
