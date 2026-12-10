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

  it('dört sekmeyi ve Kütüphane Arşiv/Klasör segmentini taşır', () => {
    expect(html).toContain('id="tabInboxBtn"');
    expect(html).toContain('id="libraryModes"');
    expect(html).toContain('id="libArchiveBtn"');
    expect(html).toContain('>Klasör</button>');
    expect(html).toContain('id="panelInbox"');
  });

  it('iOS ipucunu yalnız iPhone/iPad UA eşleşmesinde çizer', () => {
    expect(html).toMatch(/const IS_IOS = \/iPhone\|iPad\/i\.test/);
    expect(html).toContain("Fotoğraflar'a: görsele uzun bas → Fotoğraflara Ekle.");
    expect(html).toContain("Fotoğraflar'a: oynat → paylaş → Videoyu Kaydet. İndir → Dosyalar.");
    expect(html).toContain('Dosyalar → İndirilenler.');
  });
});
