/*
 * Okuyucu tercihleri ve alıntı → not çekirdeği.
 *
 * Yazı boyutu tercihi `jv-reader-font` anahtarında yaşar; P1-5 "varsayılana
 * dön" yalnız `jv-*` anahtarlarını sildiği için aynı sözleşmeye uyar.
 * Alıntı mevcut notu silmez: `> satır` bloğu + `Kaynak:` satırı ekler.
 */

export type ReaderFontSize = 's' | 'm' | 'l' | 'xl';

export const READER_FONT_KEY = 'jv-reader-font';

export const READER_FONT_CLASS: Record<ReaderFontSize, string> = {
  s: 'text-xs',
  m: 'text-sm',
  l: 'text-base',
  xl: 'text-lg',
};

type ReadStorage = Pick<Storage, 'getItem'>;
type WriteStorage = Pick<Storage, 'setItem'>;

function readStorage(): ReadStorage | null {
  return typeof window === 'undefined' ? null : window.localStorage;
}

function writeStorage(): WriteStorage | null {
  return typeof window === 'undefined' ? null : window.localStorage;
}

export function readReaderFontSize(
  storage: ReadStorage | null = readStorage(),
): ReaderFontSize {
  const value = storage?.getItem(READER_FONT_KEY);
  return value === 's' || value === 'l' || value === 'xl' ? value : 'm';
}

export function writeReaderFontSize(
  size: ReaderFontSize,
  storage: WriteStorage | null = writeStorage(),
): void {
  storage?.setItem(READER_FONT_KEY, size);
}

function escapeMarkdownTitle(title: string): string {
  return title.replace(/\\/g, '\\\\').replace(/\[/g, '\\[').replace(/\]/g, '\\]');
}

function markdownUrl(url: string): string {
  return url
    .trim()
    .replace(/ /g, '%20')
    .replace(/\(/g, '%28')
    .replace(/\)/g, '%29');
}

export function formatQuoteBlock(
  selection: string,
  source: { title: string; url: string },
): string {
  const lines = selection
    .replace(/\r\n?/g, '\n')
    .trim()
    .split('\n')
    .map((line) => (line.trim().length > 0 ? `> ${line.trimEnd()}` : '>'));
  const title = escapeMarkdownTitle(source.title.trim() || source.url.trim());
  return `${lines.join('\n')}\n\nKaynak: [${title}](${markdownUrl(source.url)})`;
}

export function appendQuoteToNote(
  note: string,
  selection: string,
  source: { title: string; url: string },
): string {
  const existing = note.replace(/\r\n?/g, '\n').trimEnd();
  if (!selection.trim()) return existing;
  const block = formatQuoteBlock(selection, source);
  return existing ? `${existing}\n\n${block}` : block;
}
