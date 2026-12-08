import { describe, expect, it } from 'vitest';
import { statsCutoffIso, weeklySeries } from './stats-series';

/*
 * Haftalık seri Pazartesi başlar; son kova içinde bulunulan kısmi haftadır.
 * Gün kovaları DB'den gelir, haftalara saf katmanda toplanır.
 */

const now = new Date('2026-12-08T15:30:00.000Z'); // Salı

describe('statsCutoffIso', () => {
  it('8 haftanın ilk Pazartesi’sinin UTC gece yarısını verir', () => {
    expect(statsCutoffIso(now)).toBe('2026-10-19T00:00:00.000Z');
  });

  it('12 hafta isteğe bağlıdır', () => {
    expect(statsCutoffIso(now, 12)).toBe('2026-09-21T00:00:00.000Z');
  });
});

describe('weeklySeries', () => {
  it('günleri haftalara toplar, aralık dışını ve geleceği yok sayar', () => {
    const series = weeklySeries(
      [
        { day: '2026-10-19', value: 2 },
        { day: '2026-10-25', value: 1 },
        { day: '2026-10-26', value: 3 },
        { day: '2026-12-08', value: 4 },
        { day: '2026-12-09', value: 9 },
        { day: '2026-10-18', value: 7 },
      ],
      [{ day: '2026-12-07', value: 5 }],
      now,
    );

    expect(series).toHaveLength(8);
    expect(series[0]).toEqual({ label: '19 Eki', added: 3, downloaded: 0 });
    expect(series[1]).toEqual({ label: '26 Eki', added: 3, downloaded: 0 });
    expect(series[7]).toEqual({ label: '7 Ara', added: 4, downloaded: 5 });
  });

  it('boş girdide sıfırlarla sekiz kova döndürür', () => {
    const series = weeklySeries([], [], now);
    expect(series).toHaveLength(8);
    expect(series.every((point) => point.added === 0 && point.downloaded === 0)).toBe(true);
  });
});
