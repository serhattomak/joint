import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/*
 * Telefon sayfası gömülü tek HTML'dir; ayrı build/test koşucusu yok. Bu sözleşme
 * testi, "Telefona indir" akışının blob'a dönmesini ve doğrudan attachment
 * URL'sinin kaybolmasını yakalar.
 */
const html = readFileSync(new URL('../../src-tauri/src/phone_page.html', import.meta.url), 'utf8');

describe('telefon sayfası indirme sözleşmesi', () => {
  it('doğrudan attachment URL kullanır, blob üretmez', () => {
    expect(html).toContain('downloadUrl');
    expect(html).not.toMatch(/createObjectURL|new Blob/);
  });

  it('detay indirme bağlantısı downloadUrl ile kurulur', () => {
    expect(html).toMatch(/dl\.href = withToken\(d\.downloadUrl\)/);
  });
});
