import { describe, expect, it } from 'vitest';
import { defaultOptions } from './conversion';
import {
  addPreset,
  isPresetNameTaken,
  newPreset,
  parsePresets,
  readPresets,
  removePreset,
  renamePreset,
  sanitizePresetName,
  writePresets,
  PRESET_STORAGE_KEY,
  type ConversionPreset,
  type PresetStorage,
} from './conversion-presets';

const presets: ConversionPreset[] = [
  {
    id: 'p1',
    name: 'Sosyal video',
    target: 'mp4',
    options: { ...defaultOptions(), quality: 'compact', resolution: '720' },
  },
];

describe('sanitizePresetName', () => {
  it('boşluğu toparlar, boş adı reddeder', () => {
    expect(sanitizePresetName('  Sosyal   medya ')).toBe('Sosyal medya');
    expect(sanitizePresetName('   ')).toBe('');
  });

  it('adı 40 karakterle sınırlar', () => {
    expect(sanitizePresetName('a'.repeat(60))).toHaveLength(40);
  });
});

describe('newPreset', () => {
  it('boş adla preset üretmez', () => {
    expect(newPreset('  ', 'mp4', defaultOptions(), 'p1')).toBeNull();
  });

  it('geçerli adı ve ayarları taşır', () => {
    const preset = newPreset('  Kısa klip ', 'gif', defaultOptions(), 'p1');
    expect(preset).toMatchObject({ id: 'p1', name: 'Kısa klip', target: 'gif' });
    expect(preset?.options.quality).toBe('balanced');
  });
});

describe('preset listesi', () => {
  it('aynı kimliği değiştirir, yenisini ekler', () => {
    const next = addPreset(presets, {
      ...presets[0],
      options: { ...presets[0].options, quality: 'high' },
    });
    expect(next).toHaveLength(1);
    expect(next[0].options.quality).toBe('high');

    const added = addPreset(next, { ...presets[0], id: 'p2', name: 'Başka' });
    expect(added.map((preset) => preset.id)).toEqual(['p1', 'p2']);
  });

  it('adı yeniden adlandırır ve kaydı siler', () => {
    expect(renamePreset(presets, 'p1', '  Yeni ad ')[0].name).toBe('Yeni ad');
    expect(removePreset(presets, 'p1')).toEqual([]);
  });

  it('aynı adı başka kayıtta kullanılmış sayar', () => {
    expect(isPresetNameTaken(presets, ' sosyal video ')).toBe(true);
    expect(isPresetNameTaken(presets, 'Sosyal video', 'p1')).toBe(false);
  });
});

describe('parsePresets', () => {
  it('bozuk JSON ve eksik alanları güvenle düşürür', () => {
    expect(parsePresets('bozuk')).toEqual([]);
    expect(parsePresets('[]')).toEqual([]);
    expect(
      parsePresets(
        JSON.stringify([
          { id: 'p1', name: 'Sağlam', target: 'mp4', options: { quality: 'high' } },
          { id: 'p2', name: '   ', target: 'mp4', options: {} },
          { id: '', name: 'Kimliksiz', target: 'mp4', options: {} },
          { id: 'p3', name: 'Sağlam', target: 'mp4', options: {} },
        ]),
      ),
    ).toEqual([
      {
        id: 'p1',
        name: 'Sağlam',
        target: 'mp4',
        options: { ...defaultOptions(), quality: 'high' },
      },
    ]);
  });

  it('yanlış tip/enum ayarları varsayılana indirger', () => {
    const [preset] = parsePresets(
      JSON.stringify([
        {
          id: 'p1',
          name: 'Bozuk ayar',
          target: 'mp4',
          options: { quality: 'uydurma', resolution: 1080, gif_width: 99999, mute: 'evet' },
        },
      ]),
    );
    expect(preset.options.quality).toBe('balanced');
    expect(preset.options.resolution).toBe('original');
    expect(preset.options.gif_width).toBe(960);
    expect(preset.options.mute).toBe(false);
  });
});

describe('storage turu', () => {
  const fakeStorage = (): PresetStorage & { value: string | null } => {
    const state = {
      value: null as string | null,
      getItem(key: string) {
        return key === PRESET_STORAGE_KEY ? state.value : null;
      },
      setItem(key: string, value: string) {
        if (key === PRESET_STORAGE_KEY) state.value = value;
      },
    };
    return state;
  };

  it('yazar ve geri okur', () => {
    const storage = fakeStorage();
    writePresets(storage, presets);
    expect(readPresets(storage)).toEqual(presets);
  });

  it('bozuk kaydı boş listeye indirger', () => {
    const storage = fakeStorage();
    storage.value = '{bozuk';
    expect(readPresets(storage)).toEqual([]);
  });
});
