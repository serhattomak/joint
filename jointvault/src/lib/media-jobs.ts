/*
 * Medya işi geçmişi sözlüğü — tek tablo (`conversion_jobs`) hem Dönüştürücü
 * hem Araçlar işlerini taşır. Buradaki yardımcılar SAF'tır: SQL parçası, JSON
 * ayrıştırma, satır özeti ve süre biçimi testle çivilenir.
 */
import { basenameOf } from './convert-path';
import type { ConversionJobRow } from './db/types';

export type MediaJobKind =
  | 'convert'
  | 'pdf'
  | 'merge'
  | 'silence'
  | 'gif'
  | 'embed'
  | 'extract'
  | 'transcribe';

export const CONVERTER_JOB_KINDS: MediaJobKind[] = ['convert', 'pdf'];
export const TOOL_JOB_KINDS: MediaJobKind[] = [
  'merge',
  'silence',
  'gif',
  'embed',
  'extract',
  'transcribe',
];

const KIND_LABEL: Record<MediaJobKind, string> = {
  convert: 'Dönüştürme',
  pdf: 'PDF aracı',
  merge: 'Birleştirme',
  silence: 'Sessizlik',
  gif: 'GIF/WebM',
  embed: 'Altyazı gömme',
  extract: 'Altyazı çıkarma',
  transcribe: 'Altyazı üretimi',
};

export function jobKindLabel(kind: string): string {
  return KIND_LABEL[kind as MediaJobKind] ?? 'İş';
}

/** Geçmiş sorgusuna tür süzmesi ekler; parametre numarası çağıranın sırasına uyar. */
export function historyKindFilter(
  kinds: readonly string[] | undefined,
  firstParamIndex: number,
): { clause: string; params: string[] } {
  const list = (kinds ?? []).filter((kind): kind is string => Boolean(kind));
  if (list.length === 0) return { clause: '', params: [] };
  const placeholders = list.map((_, index) => `$${firstParamIndex + index}`);
  return {
    clause: ` WHERE job_kind IN (${placeholders.join(', ')})`,
    params: list,
  };
}

export function formatJobDuration(ms: number | null): string {
  if (ms == null || !Number.isFinite(ms) || ms <= 0) return '—';
  const totalSeconds = Math.round(ms / 1000);
  if (totalSeconds < 1) return '<1 sn';
  if (totalSeconds < 60) return `${totalSeconds} sn`;
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return seconds > 0 ? `${minutes} dk ${seconds} sn` : `${minutes} dk`;
}

export function parseJobSettings(raw: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

export function parseJobStringArray(raw: string): string[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((value): value is string => typeof value === 'string')
      : [];
  } catch {
    return [];
  }
}

interface SummaryRow {
  job_kind: string;
  target: string;
  inputs: string[];
  settings: Record<string, unknown>;
}

const QUALITY_LABEL: Record<string, string> = {
  compact: 'Küçük dosya',
  balanced: 'Dengeli',
  high: 'Yüksek kalite',
};

const PDF_TOOL_LABEL: Record<string, string> = {
  merge: 'Birleştir',
  split: 'Ayır',
  rotate: 'Döndür',
  compress: 'Sıkıştır',
  images_to_pdf: 'Görsellerden PDF',
};

const SILENCE_LABEL: Record<string, string> = {
  strict: 'Sıkı',
  normal: 'Normal',
  loose: 'Gevşek',
};

const trNumber = (value: unknown): string => {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '?';
  return String(value).replace('.', ',');
};

const str = (value: unknown): string => (typeof value === 'string' ? value : '');

/** Geçmiş satırında gösterilen tek satırlık ayar özeti. */
export function jobSettingsSummary(row: SummaryRow): string {
  const { job_kind: kind, inputs, settings } = row;
  const parts: string[] = [];

  if (kind === 'convert') {
    const quality = str(settings.quality);
    if (QUALITY_LABEL[quality]) parts.push(QUALITY_LABEL[quality]);
    const resolution = str(settings.resolution);
    if (resolution && resolution !== 'original') parts.push(`${resolution}p`);
    const bitrate = str(settings.audio_bitrate);
    if (bitrate) parts.push(`${bitrate} kbps`);
    const trimStart = str(settings.trim_start);
    const trimEnd = str(settings.trim_end);
    if (trimStart || trimEnd) parts.push(`kırpma ${trimStart || '0'}–${trimEnd || 'son'}`);
    const pageRange = str(settings.page_range);
    if (pageRange) parts.push(`sayfa ${pageRange}`);
    return parts.join(' · ');
  }

  if (kind === 'pdf') {
    const tool = str(settings.tool);
    if (PDF_TOOL_LABEL[tool]) parts.push(PDF_TOOL_LABEL[tool]);
    const pageRange = str(settings.page_range);
    if (pageRange) parts.push(`sayfa ${pageRange}`);
    return parts.join(' · ');
  }

  if (kind === 'merge') {
    return `${inputs.length} dosya`;
  }

  if (kind === 'silence') {
    const preset = str(settings.preset);
    if (SILENCE_LABEL[preset]) parts.push(SILENCE_LABEL[preset]);
    if (settings.preview === true) parts.push('önizleme');
    return parts.join(' · ');
  }

  if (kind === 'gif') {
    const format = str(settings.format);
    if (format) parts.push(format.toUpperCase());
    if (typeof settings.from === 'number' && typeof settings.to === 'number') {
      parts.push(`${trNumber(settings.from)}–${trNumber(settings.to)} sn`);
    }
    if (typeof settings.width === 'number') parts.push(`${settings.width} px`);
    if (typeof settings.fps === 'number') parts.push(`${settings.fps} fps`);
    return parts.join(' · ');
  }

  if (kind === 'embed') {
    const srt = str(settings.srt_path);
    return srt ? `Altyazı: ${basenameOf(srt)}` : 'Altyazı gömme';
  }

  if (kind === 'extract') {
    const stream = settings.stream_index;
    return typeof stream === 'number' && stream > 0 ? `Akış ${stream}` : 'Altyazı çıkarma';
  }

  if (kind === 'transcribe') {
    const model = str(settings.model);
    const language = str(settings.language);
    if (model) parts.push(model);
    if (language) parts.push(language === 'auto' ? 'Otomatik dil' : language.toUpperCase());
    return parts.join(' · ');
  }

  return '';
}

export interface HistoryRowView {
  sourceLabel: string;
  output: string | null;
  outputMissing: boolean;
  inputMissing: boolean;
  meta: string;
}

/**
 * Geçmiş satırının metinleri. `existing` null ise dosya durumu okunamamıştır:
 * "silinmiş" damgası basılmaz, yol olduğu gibi gösterilir.
 */
export function historyRowView(
  row: ConversionJobRow,
  existing: Set<string> | null,
): HistoryRowView {
  const inputs = row.inputs.length > 0 ? row.inputs : [row.input_path];
  const outputs = row.output_paths;
  const output = outputs[0] ?? null;
  const inputMissing = existing !== null && inputs.some((path) => !existing.has(path));
  const missingOutput = existing !== null ? outputs.find((path) => !existing.has(path)) : undefined;
  const outputMissing = missingOutput !== undefined;
  const sourceLabel =
    inputs.length > 1
      ? `${inputs.length} dosya · ${basenameOf(inputs[0])}`
      : basenameOf(row.input_path);

  let meta: string;
  if (row.status === 'error' && row.error_message) {
    meta = row.error_message;
  } else if (outputMissing) {
    meta = `çıktı silinmiş: ${basenameOf(missingOutput ?? '')}`;
  } else if (outputs.length > 1) {
    meta = `→ ${outputs.length} çıktı`;
  } else if (output) {
    meta = `→ ${basenameOf(output)}`;
  } else if (inputMissing) {
    meta = `kaynak silinmiş: ${basenameOf(inputs[0])}`;
  } else {
    meta = row.input_path;
  }

  return { sourceLabel, output, outputMissing, inputMissing, meta };
}
