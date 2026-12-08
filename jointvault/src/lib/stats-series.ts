/*
 * İstatistik haftalık serisi — saf katman.
 *
 * DB gün kovaları döndürür (substr(created_at,1,10)); burada Pazartesi
 * başlangıçlı haftalara toplanır. Son kova içinde bulunulan kısmi haftadır.
 * Zaman dilimi UTC'dir: kayıtlar ISO/UTC yazılır, etiket de UTC günüdür.
 */

export interface DayCount {
  day: string;
  value: number;
}

export interface WeeklyPoint {
  label: string;
  added: number;
  downloaded: number;
}

const DAY_MS = 86_400_000;
const MONTHS = ['Oca', 'Şub', 'Mar', 'Nis', 'May', 'Haz', 'Tem', 'Ağu', 'Eyl', 'Eki', 'Kas', 'Ara'];

const dayStart = (date: Date): number =>
  Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());

/** İçinde bulunulan haftanın Pazartesi'si (UTC gece yarısı). */
const mondayStart = (date: Date): number => {
  const start = dayStart(date);
  const weekday = new Date(start).getUTCDay(); // 0 = Pazar
  return start - ((weekday + 6) % 7) * DAY_MS;
};

export function statsCutoffIso(now: Date, weeks = 8): string {
  const start = mondayStart(now) - (weeks - 1) * 7 * DAY_MS;
  return new Date(start).toISOString();
}

export function weeklySeries(
  added: readonly DayCount[],
  downloaded: readonly DayCount[],
  now: Date,
  weeks = 8,
): WeeklyPoint[] {
  const start = mondayStart(now) - (weeks - 1) * 7 * DAY_MS;
  const today = dayStart(now);
  const points: WeeklyPoint[] = Array.from({ length: weeks }, (_, index) => {
    const week = new Date(start + index * 7 * DAY_MS);
    return {
      label: `${week.getUTCDate()} ${MONTHS[week.getUTCMonth()]}`,
      added: 0,
      downloaded: 0,
    };
  });

  const bucket = (rows: readonly DayCount[], key: 'added' | 'downloaded'): void => {
    for (const row of rows) {
      const day = Date.parse(`${row.day}T00:00:00.000Z`);
      if (!Number.isFinite(day) || day < start || day > today) continue;
      const index = Math.floor((day - start) / (7 * DAY_MS));
      const point = points[index];
      if (point) point[key] += row.value;
    }
  };

  bucket(added, 'added');
  bucket(downloaded, 'downloaded');
  return points;
}
