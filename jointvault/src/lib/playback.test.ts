import { describe, expect, it } from 'vitest';
import {
  clearPlaybackPosition,
  playbackKey,
  readPlaybackPosition,
  resolveStartTime,
  writePlaybackPosition,
} from './playback';

function memoryStorage(): Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => void map.set(key, value),
    removeItem: (key) => void map.delete(key),
  };
}

describe('oynatma konumu', () => {
  it('anahtar kayıt kimliğine bağlıdır', () => {
    expect(playbackKey('i-1')).toBe('jv-playback:i-1');
  });

  it('konumu yazar, okur ve sıfırda siler', () => {
    const storage = memoryStorage();
    writePlaybackPosition('i-1', 42.5, storage);
    expect(readPlaybackPosition('i-1', storage)).toBe(42.5);

    clearPlaybackPosition('i-1', storage);
    expect(readPlaybackPosition('i-1', storage)).toBeNull();

    writePlaybackPosition('i-1', 12, storage);
    writePlaybackPosition('i-1', 0, storage);
    expect(readPlaybackPosition('i-1', storage)).toBeNull();
  });

  it('bozuk değeri konum saymaz', () => {
    const storage = memoryStorage();
    storage.setItem('jv-playback:i-1', 'abc');
    expect(readPlaybackPosition('i-1', storage)).toBeNull();
    storage.setItem('jv-playback:i-1', '-3');
    expect(readPlaybackPosition('i-1', storage)).toBeNull();
  });

  it('son yüzde beşte baştan başlatır', () => {
    expect(resolveStartTime(94, 100)).toBe(94);
    expect(resolveStartTime(96, 100)).toBe(0);
    expect(resolveStartTime(42, 100, 50)).toBe(50);
    expect(resolveStartTime(70, 100, 12)).toBe(70);
    expect(resolveStartTime(null, 100, 12)).toBe(12);
    expect(resolveStartTime(42, 0)).toBe(42);
  });
});
