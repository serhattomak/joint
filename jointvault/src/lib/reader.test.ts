import { describe, expect, it } from 'vitest';
import {
  appendQuoteToNote,
  formatQuoteBlock,
  readReaderFontSize,
  READER_FONT_CLASS,
  READER_FONT_KEY,
  writeReaderFontSize,
} from './reader';

function memoryStorage(): Pick<Storage, 'getItem' | 'setItem'> {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => void map.set(key, value),
  };
}

const source = { title: 'Başlık', url: 'https://ornek.com/yazi' };

describe('okuyucu alıntısı', () => {
  it('satırları > ile biçimler ve kaynağı ekler', () => {
    expect(formatQuoteBlock('bir\niki', source)).toBe(
      '> bir\n> iki\n\nKaynak: [Başlık](https://ornek.com/yazi)',
    );
  });

  it('boş satırı > olarak korur', () => {
    expect(formatQuoteBlock('bir\n\niki', source)).toContain('> bir\n>\n> iki');
  });

  it('başlıktaki köşeli parantezi kaçırır', () => {
    expect(formatQuoteBlock('alıntı', { title: 'A [1]', url: 'https://x' })).toContain(
      'Kaynak: [A \\[1\\]](https://x)',
    );
  });

  it('mevcut notu silmeden sonuna ekler', () => {
    expect(appendQuoteToNote('eski not', 'alıntı', source)).toBe(
      'eski not\n\n> alıntı\n\nKaynak: [Başlık](https://ornek.com/yazi)',
    );
    expect(appendQuoteToNote('', 'alıntı', source).startsWith('> alıntı')).toBe(true);
  });

  it('boş seçimde notu değiştirmez', () => {
    expect(appendQuoteToNote('eski not', '   ', source)).toBe('eski not');
  });
});

describe('okuyucu yazı boyutu', () => {
  it('dört kademe sınıf eşlemesi sunar', () => {
    expect(READER_FONT_CLASS).toEqual({
      s: 'text-xs',
      m: 'text-sm',
      l: 'text-base',
      xl: 'text-lg',
    });
  });

  it('seçimi kalıcı yazar ve okur', () => {
    const storage = memoryStorage();
    expect(readReaderFontSize(storage)).toBe('m');
    writeReaderFontSize('xl', storage);
    expect(storage.getItem(READER_FONT_KEY)).toBe('xl');
    expect(readReaderFontSize(storage)).toBe('xl');
  });

  it('bozuk değerde varsayılana döner', () => {
    const storage = memoryStorage();
    storage.setItem(READER_FONT_KEY, 'dev');
    expect(readReaderFontSize(storage)).toBe('m');
  });
});
