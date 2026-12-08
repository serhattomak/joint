/*
 * Altyazı izi yardımcıları.
 *
 * Tarayıcının `<track>` motoru SRT değil WebVTT ister (WebView2/Chromium).
 * Altyazı aracının ürettiği SRT metni burada istemcide VTT'ye çevrilir;
 * dosya erişimi Rust'taki dar `preview_media_read_text` kapısından geçer.
 */
import { extractSrtPath, transcriptSrtPath } from './convert-path';

/** Altyazı aracının ürettiği iki SRT çıktısı, tercih sırasıyla. */
export function subtitleCandidates(videoPath: string): string[] {
  return [transcriptSrtPath(videoPath), extractSrtPath(videoPath)];
}

const SRT_TIMESTAMP = /^\d{2}:\d{2}:\d{2},\d{3}\s+-->\s+\d{2}:\d{2}:\d{2},\d{3}/;

/** SRT → WebVTT. Cue yoksa `null`: çağıran sahte track çizmez. */
export function srtToVtt(srt: string): string | null {
  const normalized = srt.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trim();
  if (!normalized) return null;

  const cues: string[] = [];
  for (const block of normalized.split(/\n{2,}/)) {
    const lines = block.split('\n');
    const timestampIndex = lines.findIndex((line) => line.includes('-->'));
    if (timestampIndex < 0) continue;

    const timestamp = lines[timestampIndex].trim();
    if (!SRT_TIMESTAMP.test(timestamp)) continue;

    const text = lines
      .slice(timestampIndex + 1)
      .map((line) => line.trimEnd())
      .filter((line) => line.trim().length > 0);
    if (text.length === 0) continue;

    const vttTimestamp = timestamp.replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, '$1.$2');
    const cueId = lines.slice(0, timestampIndex).join('\n').trim();
    cues.push([cueId, vttTimestamp, ...text].filter(Boolean).join('\n'));
  }

  if (cues.length === 0) return null;
  return `WEBVTT\n\n${cues.join('\n\n')}\n`;
}
