import { describe, expect, it } from 'vitest';
import { renderArticleMarkdown } from './article-export';

describe('makaleyi Markdown dışa aktarma', () => {
  it('başlık, kaynak, tarih, etiketler ve gövdeyi taşır', () => {
    const md = renderArticleMarkdown({
      title: 'Deneme [1]',
      url: 'https://ornek.com/a',
      date: '2026-12-08T12:00:00.000Z',
      tags: ['tasarım', 'not'],
      content: 'Gövde metni.',
    });

    expect(md).toContain('# Deneme \\[1\\]');
    expect(md).toContain('- Kaynak: <https://ornek.com/a>');
    expect(md).toMatch(/- Tarih: \d{2}\.\d{2}\.\d{4}/);
    expect(md).toContain('- Etiketler: tasarım, not');
    expect(md.endsWith('Gövde metni.\n')).toBe(true);
  });

  it('etiketsiz makalede etiket satırı çizmez', () => {
    const md = renderArticleMarkdown({
      title: 'Başlık',
      url: 'https://ornek.com/b',
      date: '2026-12-08T12:00:00.000Z',
      tags: [],
      content: 'Metin.',
    });
    expect(md).not.toContain('Etiketler:');
  });

  it('gövde yoksa ayırıcı ve boş bölüm bırakmaz', () => {
    const md = renderArticleMarkdown({
      title: 'Başlık',
      url: 'https://ornek.com/c',
      date: '',
      tags: [],
      content: '   ',
    });
    expect(md).not.toContain('---');
    expect(md).toBe('# Başlık\n\n- Kaynak: <https://ornek.com/c>\n');
  });
});
