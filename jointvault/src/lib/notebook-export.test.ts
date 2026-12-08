import { describe, expect, it } from 'vitest';
import { renderNotebookHtml, renderNotebookMarkdown, slugify } from './notebook-export';

/*
 * Dışa aktarma çekirdeği: sayfa verisi → Markdown/HTML. Saf katman; Tauri'ye
 * dokunmaz. HTML çıktısı XSS'e kapalıdır — her alan escape edilir, kullanıcı
 * içeriği ham HTML olarak geçmez.
 */

describe('renderNotebookMarkdown', () => {
  it('markdown başlık, özet, kayıt ve linkleri taşır', () => {
    const md = renderNotebookMarkdown({
      title: 'Yemek › Tatlı',
      summary: 'Sütlü tatlılar.',
      generatedAt: '2026-12-08T10:00:00Z',
      items: [
        {
          title: 'Sütlaç [tarif]',
          url: 'https://example.com/a',
          note: 'fırında',
          platform: 'youtube',
          createdAt: '2026-12-01T10:00:00Z',
          tags: ['tatlı'],
          images: [],
          author: 'aşçı',
          content: 'Sütlü tarifin tam metni.',
        },
      ],
    });
    expect(md).toContain('# Yemek › Tatlı');
    expect(md).toContain('Sütlü tatlılar.');
    expect(md).toContain('[Sütlaç \\[tarif\\]](https://example.com/a)');
    expect(md).toContain('- Etiketler: tatlı');
    expect(md).toContain('- Yazar: aşçı');
    expect(md).toContain('Sütlü tarifin tam metni.');
  });

  it('markdown başlıkta HTML ve satır sonunu etkisizleştirir', () => {
    const md = renderNotebookMarkdown({
      title: 'Defter',
      summary: null,
      generatedAt: '2026-12-08T10:00:00Z',
      items: [
        {
          title: '<b>x</b>\n# y',
          url: 'https://example.com/d',
          note: null,
          platform: 'other',
          createdAt: '2026-12-01T10:00:00Z',
          tags: [],
          images: [],
          content: 'gövde <b>x</b>',
        },
      ],
    });
    expect(md).toContain('\\<b\\>x\\</b\\> # y');
    expect(md).toContain('gövde \\<b\\>x\\</b\\>');
    expect(md).not.toContain('<b>x</b>');
    // Satır sonu başlığı bölmez: tek satır link olur.
    expect(md).not.toContain('\n# y]');
  });

  it('notu satır sonlarıyla korur, görselleri listeler', () => {
    const md = renderNotebookMarkdown({
      title: 'Defter',
      summary: null,
      generatedAt: '2026-12-08T10:00:00Z',
      items: [
        {
          title: null,
          url: 'https://example.com/b',
          note: 'birinci satır\nikinci satır',
          platform: 'other',
          createdAt: '2026-12-01T10:00:00Z',
          tags: [],
          images: ['https://example.com/x.jpg', 'C:\\resim\\y.png'],
        },
      ],
    });
    expect(md).toContain('birinci satır\n  ikinci satır');
    expect(md).toContain('- Görseller: https://example.com/x.jpg, y.png');
    expect(md).not.toContain('C:\\resim');
    // Başlık yoksa URL başlık olur.
    expect(md).toContain('(https://example.com/b)');
  });

  it('http(s) olmayan URL bağlantıya çevrilmez', () => {
    const md = renderNotebookMarkdown({
      title: 'Defter',
      summary: null,
      generatedAt: '2026-12-08T10:00:00Z',
      items: [
        {
          title: 'Tehlikeli',
          url: 'javascript:alert(1)',
          note: null,
          platform: 'other',
          createdAt: '2026-12-01T10:00:00Z',
          tags: [],
          images: [],
        },
      ],
    });
    expect(md).not.toContain('(javascript:');
    expect(md).toContain('javascript:alert(1)');
  });
});

describe('renderNotebookHtml', () => {
  it('özel karakterleri escape eder', () => {
    const html = renderNotebookHtml({
      title: '<script>alert(1)</script>',
      summary: null,
      generatedAt: '2026-12-08T10:00:00Z',
      items: [
        {
          title: '<b>x</b>',
          url: 'https://example.com/?a=1&b=2',
          note: null,
          platform: 'other',
          createdAt: '2026-12-01T10:00:00Z',
          tags: [],
          images: [],
        },
      ],
    });
    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).toContain('&lt;script&gt;');
    expect(html).toContain('&amp;b=2');
    expect(html).not.toContain('<b>x</b>');
  });

  it('yalnız http(s) görselleri gömer, yerel yolu metin yazar', () => {
    const html = renderNotebookHtml({
      title: 'Defter',
      summary: 'Özet',
      generatedAt: '2026-12-08T10:00:00Z',
      items: [
        {
          title: 'Kayıt',
          url: 'https://example.com/c',
          note: '<img src=x onerror=alert(1)>',
          platform: 'instagram',
          createdAt: '2026-12-01T10:00:00Z',
          tags: ['a&b'],
          images: ['https://example.com/a.jpg', 'C:\\resim\\x.png'],
          author: 'yazar & editör',
          content: 'Gövde metni <b>değil</b>.',
        },
      ],
    });
    expect(html).toContain('<img src="https://example.com/a.jpg"');
    expect(html).not.toContain('<img src="C:');
    expect(html).toContain('x.png');
    expect(html).not.toContain('C:\\resim');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(html).toContain('a&amp;b');
    expect(html).toContain('yazar &amp; editör');
    expect(html).toContain('Gövde metni &lt;b&gt;değil&lt;/b&gt;.');
  });

  it('javascript: URL href olarak yazılmaz', () => {
    const html = renderNotebookHtml({
      title: 'Defter',
      summary: null,
      generatedAt: '2026-12-08T10:00:00Z',
      items: [
        {
          title: 'Tehlikeli',
          url: 'javascript:alert(1)',
          note: null,
          platform: 'other',
          createdAt: '2026-12-01T10:00:00Z',
          tags: [],
          images: [],
        },
      ],
    });
    expect(html).not.toContain('href="javascript:');
  });
});

describe('slugify', () => {
  it('Türkçe karakterleri ASCIIye indirir', () => {
    expect(slugify('Yemek › Tatlı')).toBe('yemek-tatli');
    expect(slugify('Çöğüş İşi — İstanbul')).toBe('cogus-isi-istanbul');
  });

  it('boşluk ve noktalama yerine tek tire koyar', () => {
    expect(slugify('  a   b -- c  ')).toBe('a-b-c');
    expect(slugify('...')).toBe('defter');
    expect(slugify('', 'makale')).toBe('makale');
  });
});
