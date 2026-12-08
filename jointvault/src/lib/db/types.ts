// Column names mirror schema.sql exactly. Timestamps are ISO strings.
// favorite is boolean in TS, stored as INTEGER 0/1 in SQLite (mapped in client.ts).
export interface Collection {
  id: string;
  name: string;
  /** Koleksiyon künyesi: açıklama, kapak ve elle sıra (göç 16). */
  description: string | null;
  cover_item_id: string | null;
  cover_url: string | null;
  position: number;
  user_id: string | null;
  created_at: string;
  updated_at: string;
}

/** Akıllı koleksiyon satırı: filter_json sürümlü ve doğrulanmış olarak çözülür. */
export interface SmartCollection {
  id: string;
  name: string;
  filter_json: string;
  created_at: string;
  updated_at: string;
}

export type DownloadStatus = 'none' | 'queued' | 'active' | 'paused' | 'done' | 'error';

export interface Item {
  id: string;
  url: string;
  title: string | null;
  note: string | null;
  platform: string;
  thumbnail: string | null;
  favorite: boolean;
  collection_id: string | null;
  user_id: string | null;
  local_path: string | null;
  download_status: DownloadStatus;
  download_error: string | null;
  converted_path: string | null;
  /** Yumuşak silme: NULL = arşivde, dolu = çöp kutusunda (göç 13). */
  deleted_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface Tag {
  id: string;
  name: string;
  user_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface Category {
  id: string;
  name: string;
  /** Üst kategorinin id'si; null ise bu bir kök (üst seviye) kategoridir. */
  parent_id: string | null;
  user_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface ItemChunkRow {
  id: string;
  item_id: string;
  chunk_type: 'meta' | 'note' | 'transcript' | 'article';
  chunk_text: string;
  start_seconds: number | null;
  end_seconds: number | null;
  embedding: string | null;
  created_at: string;
}

export interface HybridSearchResult {
  chunk: ItemChunkRow;
  item: Item;
  score: number;
  matchSource: 'fts' | 'vector' | 'both';
  fts_rank?: number;
  vector_sim?: number;
  combined_score?: number;
}

export interface ScrapedMedia {
  url: string;
  alt?: string | null;
  media_type: 'image' | 'video';
  caption?: string | null;
}

export type AnalysisStatus = 'pending' | 'running' | 'done' | 'partial' | 'error';

export interface RecipeText {
  title: string;
  ingredients: string[];
  steps: string[];
  notes: string;
}

export interface ItemAnalysis {
  id: string;
  item_id: string;
  status: AnalysisStatus;
  contains_recipe: boolean | null;
  confidence: number | null;
  language: string | null;
  summary: string | null;
  recipe: RecipeText | null;
  topics: string[];
  keywords: string[];
  visual_notes: string[] | null;
  transcript_source: string | null;
  transcript_path: string | null;
  model_versions: Record<string, string> | null;
  error_message: string | null;
  analyzed_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface ItemArticle {
  item_id: string;
  title: string | null;
  content_text: string;
  content_markdown: string | null;
  author: string | null;
  published_at: string | null;
  reading_time_mins: number;
  lead_image: string | null;
  images_json: string | null;
  videos_json: string | null;
  site_name: string | null;
  scraped_at: string;
}

export type ConversionStatus = 'done' | 'error' | 'cancelled';

/** Dönüşüm/araç işi geçmişi satırı (migration 10 + 17). */
export interface ConversionJobRow {
  id: string;
  input_path: string;
  output_paths: string[];
  target: string;
  source_kind: string;
  status: ConversionStatus;
  error_message: string | null;
  size_bytes: number | null;
  created_at: string;
  finished_at: string | null;
  /** Medya işi türü: convert | pdf | merge | silence | gif | embed | extract | transcribe */
  job_kind: string;
  /** Çok girdili işlerde tam kaynak listesi (boşsa input_path tek kaynaktır). */
  inputs: string[];
  settings: Record<string, unknown>;
  duration_ms: number | null;
}
