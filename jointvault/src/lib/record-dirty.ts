/*
 * Kaydet düğmesinin kapısı — ItemRecord'taki `dirty` hesabının saf hâli.
 *
 * Neden ayrı modül: kapı bileşenin içinde gömülü kaldığında yalnız kategori
 * seçilince düğme kapılı kalıyordu (I-1); alanların tamamı burada tek yerde
 * sayılır ve test çiviler. UI null'ı boş dize tutar; eşitlik o yönü de emer.
 */

export interface RecordForm {
  title: string;
  note: string;
  /** Koleksiyon id; boş dize = yok (null ile eşittir). */
  collectionId: string;
  favorite: boolean;
  /** Kategori id; boş dize = kategori yok. */
  category: string;
}

const nil = (v: string): string | null => (v === '' ? null : v);

export function recordDirty(current: RecordForm, initial: RecordForm): boolean {
  return (
    current.title.trim() !== initial.title.trim() ||
    current.note.trim() !== initial.note.trim() ||
    nil(current.collectionId) !== nil(initial.collectionId) ||
    current.favorite !== initial.favorite ||
    nil(current.category) !== nil(initial.category)
  );
}
