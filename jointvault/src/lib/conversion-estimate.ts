/*
 * Çıktı boyutu tahmini — SAF ve kaba. Kaynak dosyanın boyutundan hedef
 * biçim/ayarlara oranla çarpar; gerçek boyut içeriğe göre değişir.
 * Arayüz her zaman "tahmini" der; burada kesinlik iddiası yok.
 */
import type { ConversionOptions, SourceFamily } from './conversion';

export interface EstimateInput {
  family: SourceFamily;
  target: string;
  sourceBytes: number | null;
  options: ConversionOptions;
}

const VIDEO_TARGET: Record<string, number> = {
  mp4: 0.8,
  mkv: 0.75,
  webm: 0.55,
  mov: 1.0,
  avi: 1.1,
  gif: 2.2,
  mp3: 0.08,
  m4a: 0.07,
  wav: 0.32,
};

const AUDIO_TARGET: Record<string, number> = {
  mp3: 0.55,
  m4a: 0.5,
  aac: 0.5,
  wav: 2.8,
  flac: 1.8,
  ogg: 0.45,
  opus: 0.42,
};

const IMAGE_TARGET: Record<string, number> = {
  png: 1.25,
  jpg: 0.35,
  webp: 0.28,
  bmp: 2.2,
  tiff: 1.9,
  gif: 1.5,
  pdf: 1.1,
};

const DOCUMENT_TARGET: Record<string, number> = {
  pdf: 0.9,
  docx: 0.85,
  odt: 0.85,
  rtf: 0.8,
  txt: 0.15,
  html: 0.35,
  md: 0.2,
};

const SPREADSHEET_TARGET: Record<string, number> = {
  pdf: 0.8,
  xlsx: 0.9,
  ods: 0.9,
  csv: 0.2,
  html: 0.4,
};

const PRESENTATION_TARGET: Record<string, number> = {
  pdf: 0.9,
  pptx: 0.95,
  odp: 0.95,
};

const PDF_SOURCE_TARGET: Record<string, number> = {
  docx: 0.5,
  xlsx: 0.5,
  pptx: 1.1,
  txt: 0.06,
  md: 0.08,
  html: 0.12,
  png: 1.6,
  jpg: 0.5,
  pdf: 0.55,
};

const QUALITY_FACTOR: Record<ConversionOptions['quality'], number> = {
  compact: 0.65,
  balanced: 1,
  high: 1.35,
};

const RESOLUTION_FACTOR: Record<ConversionOptions['resolution'], number> = {
  original: 1,
  '2160': 1.35,
  '1440': 1.05,
  '1080': 0.8,
  '720': 0.55,
  '480': 0.35,
  '360': 0.22,
};

const FPS_FACTOR: Record<ConversionOptions['fps'], number> = {
  original: 1,
  '60': 1.5,
  '50': 1.3,
  '30': 1,
  '25': 0.92,
  '24': 0.88,
  '15': 0.65,
};

const PDF_QUALITY_FACTOR: Record<ConversionOptions['pdf_quality'], number> = {
  screen: 0.65,
  ebook: 0.85,
  print: 1,
};

const DPI_FACTOR: Record<string, number> = { '72': 0.5, '150': 1, '300': 2.5 };

const bitrateFactor = (raw: string, base = 192): number => {
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) return 1;
  return value / base;
};

const sampleRateFactor = (options: ConversionOptions): number => {
  if (options.sample_rate === '48000') return 1;
  if (options.sample_rate === '44100') return 0.92;
  if (options.sample_rate === '22050') return 0.46;
  return 1;
};

const channelsFactor = (options: ConversionOptions): number => {
  if (options.channels === 'mono') return 0.6;
  if (options.channels === 'stereo') return 1.1;
  return 1;
};

const imageQualityFactor = (quality: number): number => {
  const clamped = Math.min(100, Math.max(40, quality));
  return 0.6 + ((clamped - 40) / 60) * 0.8;
};

export function estimateConversionBytes(input: EstimateInput): number | null {
  const { family, target, sourceBytes, options } = input;
  if (sourceBytes === null || !Number.isFinite(sourceBytes) || sourceBytes <= 0) {
    return null;
  }

  let factor: number | null = null;

  if (family === 'video') {
    factor = VIDEO_TARGET[target] ?? null;
    if (factor === null) return null;
    if (target === 'gif') {
      factor *= (options.gif_width / 480) * (options.gif_fps / 12);
    } else if (target === 'mp3' || target === 'm4a' || target === 'wav') {
      factor *= bitrateFactor(options.audio_bitrate) * sampleRateFactor(options) * channelsFactor(options);
    } else {
      factor *=
        QUALITY_FACTOR[options.quality] *
        RESOLUTION_FACTOR[options.resolution] *
        FPS_FACTOR[options.fps] *
        (options.mute ? 0.9 : 1) *
        (0.9 + bitrateFactor(options.audio_bitrate) * 0.1);
    }
  } else if (family === 'audio') {
    factor = AUDIO_TARGET[target] ?? null;
    if (factor === null) return null;
    factor *= bitrateFactor(options.audio_bitrate) * sampleRateFactor(options) * channelsFactor(options);
  } else if (family === 'image') {
    factor = IMAGE_TARGET[target] ?? null;
    if (factor === null) return null;
    if (target === 'jpg' || target === 'webp') {
      factor *= imageQualityFactor(options.image_quality);
    }
  } else if (family === 'document') {
    factor = DOCUMENT_TARGET[target] ?? null;
    if (factor === null) return null;
    if (target === 'pdf') factor *= PDF_QUALITY_FACTOR[options.pdf_quality];
  } else if (family === 'spreadsheet') {
    factor = SPREADSHEET_TARGET[target] ?? null;
    if (factor === null) return null;
    if (target === 'pdf') factor *= PDF_QUALITY_FACTOR[options.pdf_quality];
  } else if (family === 'presentation') {
    factor = PRESENTATION_TARGET[target] ?? null;
    if (factor === null) return null;
    if (target === 'pdf') factor *= PDF_QUALITY_FACTOR[options.pdf_quality];
  } else if (family === 'pdf') {
    factor = PDF_SOURCE_TARGET[target] ?? null;
    if (factor === null) return null;
    if (target === 'png' || target === 'jpg') {
      factor *= DPI_FACTOR[String(options.dpi)] ?? 1;
      if (target === 'jpg') factor *= imageQualityFactor(options.image_quality);
    }
  }

  if (factor === null || !Number.isFinite(factor)) return null;
  return Math.max(1024, Math.round(sourceBytes * factor));
}
