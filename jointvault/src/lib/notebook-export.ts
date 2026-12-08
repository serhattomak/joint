/*
 * Defter dışa aktarma çekirdeği — saf katman.
 *
 * Sayfa verisinden Markdown ve HTML üretir; dosya yazımı çağıran taraftadır
 * (`export_backup` Tauri komutu). Yeni paket yok: iki biçim de elle üretilir.
 *
 * Güvenlik: HTML çıktısında kullanıcı içeriği HAM geçmez — her alan
 * `escapeHtml`'den geçer ve yalnız `http(s)` URL'ler bağlantı/görsel olur.
 * Markdown'da başlık köşeli parantezleri kaçırılır; http(s) olmayan URL
 * bağlantıya çevrilmez.
 */

export interface NotebookExportItem {
  title: string | null;
  url: string;
  note: string | null;
  platform: string;
  createdAt: string;
  tags: string[];
  images: string[];
  /** Okunabilir defterin gövdesi (sayfada görünen tam metin). */
  content?: string | null;
  author?: string | null;
}

export interface NotebookExportInput {
  title: string;
  summary: string | null;
  items: NotebookExportItem[];
  generatedAt: string;
}

const isHttpUrl = (url: string): boolean => /^https?:\/\//i.test(url.trim());

const trDate = (iso: string): string => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString('tr-TR');
};

const itemTitle = (item: NotebookExportItem): string => item.title?.trim() || item.url;

export const escapeMarkdownText = (value: string): string =>
  value
    .replace(/\r\n?/g, ' ')
    .replace(/\n/g, ' ')
    .replace(/\\/g, '\\\\')
    .replace(/\[/g, '\\[')
    .replace(/\]/g, '\\]')
    .replace(/</g, '\\<')
    .replace(/>/g, '\\>')
    .replace(/&/g, '\\&');

/**
 * Yerel görsel yolu taşınabilir değildir: dışa aktarmada yalnız dosya adı
 * yazılır (DESIGN · Değerler). Bu aynı zamanda kullanıcı adının sızmasını
 * engeller.
 */
const imageLabel = (url: string): string => {
  const trimmed = url.trim();
  return isHttpUrl(trimmed) ? trimmed : trimmed.split(/[\\/]/).pop() || trimmed;
};

const escapeHtml = (value: string): string =>
  value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

/**
 * Markdown bağlantı hedefi: boşluk ve açılı ayraç yüzde kodlanır; parantez
 * içeren URL `<...>` içine alınır ki hedef erken kapanmasın.
 */
export const markdownUrl = (url: string): string => {
  const encoded = url
    .trim()
    .replace(/ /g, '%20')
    .replace(/</g, '%3C')
    .replace(/>/g, '%3E');
  return /[()]/.test(encoded) ? `<${encoded}>` : encoded;
};

const summaryText = (summary: string | null): string => (summary ?? '').trim();

/** Gövde metni markdown'da düz metindir: yalnız HTML açılışını etkisizleştirir. */
const contentText = (content: string | null | undefined): string =>
  (content ?? '')
    .trim()
    .replace(/\r\n?/g, '\n')
    .replace(/</g, '\\<')
    .replace(/>/g, '\\>');

export function renderNotebookMarkdown(input: NotebookExportInput): string {
  const lines: string[] = [];
  lines.push(`# ${input.title}`);
  lines.push('');
  lines.push(`> ${trDate(input.generatedAt)} · ${input.items.length} kayıt`);

  const summary = summaryText(input.summary);
  if (summary) {
    lines.push('');
    lines.push(summary);
  }

  lines.push('');
  lines.push('## Kayıtlar');

  for (const item of input.items) {
    const title = itemTitle(item);
    lines.push('');
    if (isHttpUrl(item.url)) {
      lines.push(`### [${escapeMarkdownText(title)}](${markdownUrl(item.url)})`);
    } else {
      lines.push(`### ${escapeMarkdownText(title)}`);
      lines.push(`- Bağlantı: ${item.url}`);
    }
    lines.push(`- Platform: ${item.platform}`);
    lines.push(`- Tarih: ${trDate(item.createdAt)}`);
    if (item.author?.trim()) lines.push(`- Yazar: ${item.author.trim()}`);
    if (item.tags.length > 0) lines.push(`- Etiketler: ${item.tags.join(', ')}`);
    if (item.note?.trim()) {
      const note = item.note.trim().replace(/\r\n?/g, '\n').replace(/\n/g, '\n  ');
      lines.push(`- Not: ${note}`);
    }
    if (item.images.length > 0) lines.push(`- Görseller: ${item.images.map(imageLabel).join(', ')}`);

    const content = contentText(item.content);
    if (content) {
      lines.push('');
      lines.push(content);
    }
  }

  return `${lines.join('\n')}\n`;
}

const STYLE = `
  :root { color-scheme: light; }
  * { box-sizing: border-box; }
  body {
    margin: 0; padding: 2rem 1.25rem 4rem;
    font-family: Georgia, 'Times New Roman', serif;
    font-size: 15px; line-height: 1.65; color: #1d1d1f; background: #fff;
  }
  main { max-width: 46rem; margin: 0 auto; }
  h1 { font-size: 1.9rem; line-height: 1.2; margin: 0 0 .35rem; }
  .meta { color: #6e6e73; font-size: .82rem; margin: 0 0 1.4rem; }
  .summary { font-size: 1.02rem; margin: 0 0 2rem; white-space: pre-wrap; }
  h2 { font-size: 1.25rem; margin: 2rem 0 1rem; border-bottom: 1px solid #e0e0e5; padding-bottom: .35rem; }
  article { margin: 0 0 2rem; break-inside: avoid; }
  article h3 { font-size: 1.05rem; line-height: 1.35; margin: 0 0 .4rem; }
  article a { color: #0b57d0; text-decoration: none; }
  .facts { margin: 0 0 .55rem; color: #6e6e73; font-size: .8rem; }
  .facts span + span::before { content: ' · '; }
  .content { margin: 0 0 .8rem; white-space: pre-wrap; }
  .note { margin: 0 0 .7rem; white-space: pre-wrap; }
  .tags { display: flex; flex-wrap: wrap; gap: .3rem; margin: 0 0 .7rem; padding: 0; list-style: none; }
  .tags li { border: 1px solid #e0e0e5; border-radius: 4px; padding: .05rem .35rem; font-size: .74rem; color: #6e6e73; }
  .images { display: flex; flex-wrap: wrap; gap: .5rem; }
  .images img { max-width: 16rem; max-height: 11rem; object-fit: cover; border: 1px solid #e0e0e5; border-radius: 6px; }
  .path { font-family: Consolas, monospace; font-size: .78rem; color: #6e6e73; }
  @page { size: A4; margin: 18mm; }
  @media print {
    body { padding: 0; }
    main { max-width: none; }
    article a { color: inherit; }
    .images img { max-width: 9rem; max-height: 7rem; }
  }
`;

export function renderNotebookHtml(input: NotebookExportInput): string {
  const e = escapeHtml;
  const summary = summaryText(input.summary);

  const articles = input.items
    .map((item) => {
      const title = itemTitle(item);
      const heading = isHttpUrl(item.url)
        ? `<a href="${e(item.url.trim())}">${e(title)}</a>`
        : `${e(title)} <span class="path">${e(item.url)}</span>`;
      const facts = [
        `<span>${e(item.platform)}</span>`,
        `<span>${e(trDate(item.createdAt))}</span>`,
        ...(item.author?.trim() ? [`<span>${e(item.author.trim())}</span>`] : []),
      ];
      const tags =
        item.tags.length > 0
          ? `<ul class="tags">${item.tags.map((tag) => `<li>${e(tag)}</li>`).join('')}</ul>`
          : '';
      const content = item.content?.trim()
        ? `<p class="content">${e(item.content.trim())}</p>`
        : '';
      const note = item.note?.trim() ? `<p class="note">${e(item.note.trim())}</p>` : '';
      const images = item.images
        .map((url) =>
          isHttpUrl(url)
            ? `<img src="${e(url.trim())}" alt="" loading="lazy">`
            : `<span class="path">${e(imageLabel(url))}</span>`,
        )
        .join('');
      const imageBlock = images ? `<div class="images">${images}</div>` : '';

      return `<article>
  <h3>${heading}</h3>
  <p class="facts">${facts.join('')}</p>
  ${tags}
  ${content}
  ${note}
  ${imageBlock}
</article>`;
    })
    .join('\n');

  return `<!doctype html>
<html lang="tr">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${e(input.title)}</title>
<style>${STYLE}</style>
</head>
<body>
<main>
<h1>${e(input.title)}</h1>
<p class="meta">${e(trDate(input.generatedAt))} · ${input.items.length} kayıt</p>
${summary ? `<p class="summary">${e(summary)}</p>` : ''}
<h2>Kayıtlar</h2>
${articles}
</main>
</body>
</html>
`;
}

const TR_ASCII: Record<string, string> = {
  ç: 'c',
  ğ: 'g',
  ı: 'i',
  İ: 'i',
  ö: 'o',
  ş: 's',
  ü: 'u',
  â: 'a',
  î: 'i',
  û: 'u',
};

/** Dosya adı: Türkçe karakterler ASCII'ye iner, boşluk/noktalama tek tire olur. */
export function slugify(value: string, fallback = 'defter'): string {
  const lowered = value.toLocaleLowerCase('tr-TR');
  const ascii = Array.from(lowered, (ch) => TR_ASCII[ch] ?? ch).join('');
  const slug = ascii
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug || fallback;
}
