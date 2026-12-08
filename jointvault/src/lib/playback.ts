/*
 * Kayıt bazlı oynatma konumu — localStorage.
 *
 * Anahtar başına tek kayıt: `jv-playback:<id>`. P1-5 "varsayılana dön"
 * yalnız `jv-*` anahtarlarını sildiği için bu tercih de aynı sözleşmeye uyar.
 * Değer saniyedir; 0/bozuk değer "konum yok" demektir.
 */

export const PLAYBACK_KEY_PREFIX = 'jv-playback:';

type ReadStorage = Pick<Storage, 'getItem'>;
type WriteStorage = Pick<Storage, 'setItem' | 'removeItem'>;

function readStorage(): ReadStorage | null {
  return typeof window === 'undefined' ? null : window.localStorage;
}

function writeStorage(): WriteStorage | null {
  return typeof window === 'undefined' ? null : window.localStorage;
}

export function playbackKey(itemId: string): string {
  return `${PLAYBACK_KEY_PREFIX}${itemId}`;
}

export function readPlaybackPosition(
  itemId: string,
  storage: ReadStorage | null = readStorage(),
): number | null {
  if (!storage) return null;
  const raw = storage.getItem(playbackKey(itemId));
  if (raw === null) return null;
  const seconds = Number(raw);
  return Number.isFinite(seconds) && seconds > 0 ? seconds : null;
}

export function writePlaybackPosition(
  itemId: string,
  seconds: number,
  storage: WriteStorage | null = writeStorage(),
): void {
  if (!storage) return;
  if (!Number.isFinite(seconds) || seconds <= 0) {
    storage.removeItem(playbackKey(itemId));
    return;
  }
  storage.setItem(playbackKey(itemId), String(seconds));
}

export function clearPlaybackPosition(
  itemId: string,
  storage: WriteStorage | null = writeStorage(),
): void {
  storage?.removeItem(playbackKey(itemId));
}

/**
 * Açılışta nereden devam edileceğini söyler.
 * Açık bir `initialTime` (ör. gömülü oynatıcıdan sinema moduna geçiş) ile
 * kayıtlı konumdan **daha ileri olanı** seçilir: sinema kapanırken yazılan
 * konum, arkada duraklamış gömülü oynatıcının eski saniyesini ezmelidir.
 * Son %5'te kalan kayıt baştan başlar.
 */
export function resolveStartTime(
  stored: number | null,
  duration: number,
  initialTime = 0,
): number {
  const explicit = Number.isFinite(initialTime) && initialTime > 0 ? initialTime : null;
  const resumed = stored !== null && Number.isFinite(stored) && stored > 0 ? stored : null;
  const candidate =
    explicit !== null && resumed !== null
      ? Math.max(explicit, resumed)
      : (explicit ?? resumed);
  if (candidate === null) return 0;
  if (Number.isFinite(duration) && duration > 0 && candidate >= duration * 0.95) {
    return 0;
  }
  return candidate;
}
