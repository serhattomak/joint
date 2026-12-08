/*
 * Tek makaleyi Markdown olarak dışa aktarma — saf katman.
 *
 * Dosya yazımı çağırandadır (`export_backup`); renderer yol göndermez.
 * Markdown kaçırma ve URL biçimi defter dışa aktarmasıyla aynı yardımcılardan
 * gelir: tek sözlük.
 */
import { escapeMarkdownText, markdownUrl } from './notebook-export';

export interface ArticleExportInput {
  title: string;
  url: string;
  date: string;
  tags: string[];
  content: string;
}

const trDate = (iso: string): string => {
  const value = iso.trim();
  if (!value) return '';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleDateString('tr-TR');
};

export function renderArticleMarkdown(input: ArticleExportInput): string {
  const title = input.title.trim() || input.url.trim() || 'Makale';
  const lines: string[] = [`# ${escapeMarkdownText(title)}`, ''];

  const meta: string[] = [];
  if (input.url.trim()) {
    const url = markdownUrl(input.url);
    meta.push(`- Kaynak: ${url.startsWith('<') ? url : `<${url}>`}`);
  }
  const date = trDate(input.date);
  if (date) meta.push(`- Tarih: ${date}`);
  const tags = input.tags.map((tag) => tag.trim()).filter(Boolean);
  if (tags.length > 0) {
    meta.push(`- Etiketler: ${tags.map(escapeMarkdownText).join(', ')}`);
  }
  if (meta.length > 0) lines.push(...meta, '');

  const content = input.content.trim();
  if (content) lines.push('---', '', content);

  return `${lines.join('\n').trimEnd()}\n`;
}
