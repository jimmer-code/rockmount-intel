-- Rockmount Market Intelligence SQLite schema v1
-- Canonical normalized store for Brazil public market data + private cross-analysis.
-- All ingestion tables use natural composite unique keys so repeated runs are idempotent.

CREATE TABLE schema_migrations (
  version INTEGER PRIMARY KEY,
  checksum TEXT NOT NULL UNIQUE,
  applied_at INTEGER NOT NULL
) STRICT;

CREATE TABLE fetch_runs (
  run_id TEXT PRIMARY KEY,
  source TEXT NOT NULL,
  scope_key TEXT NOT NULL DEFAULT 'default',
  snapshot_date TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('running', 'ok', 'partial', 'blocked', 'error')),
  started_at INTEGER NOT NULL,
  finished_at INTEGER,
  items_fetched INTEGER NOT NULL DEFAULT 0 CHECK (items_fetched >= 0),
  items_upserted INTEGER NOT NULL DEFAULT 0 CHECK (items_upserted >= 0),
  http_status INTEGER,
  error_code TEXT,
  error_detail TEXT,
  meta_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(meta_json))
) STRICT;

CREATE INDEX idx_fetch_runs_source_started
  ON fetch_runs (source, started_at DESC);

CREATE TABLE geo_regions (
  ibge_code TEXT PRIMARY KEY,
  level TEXT NOT NULL CHECK (level IN ('country', 'region', 'state', 'municipality')),
  uf TEXT,
  name TEXT NOT NULL,
  name_norm TEXT NOT NULL,
  parent_code TEXT,
  population INTEGER CHECK (population IS NULL OR population >= 0),
  gdp_per_capita_brl REAL CHECK (gdp_per_capita_brl IS NULL OR gdp_per_capita_brl >= 0),
  avg_income_brl REAL CHECK (avg_income_brl IS NULL OR avg_income_brl >= 0),
  income_tier TEXT CHECK (income_tier IS NULL OR income_tier IN ('A', 'B', 'C', 'D', 'E')),
  source TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  extra_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(extra_json))
) STRICT;

CREATE INDEX idx_geo_regions_uf_level
  ON geo_regions (uf, level, name_norm);

CREATE TABLE geo_cep_cache (
  cep TEXT PRIMARY KEY CHECK (length(cep) = 8 AND cep GLOB '[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]'),
  uf TEXT NOT NULL,
  municipality TEXT NOT NULL,
  ibge_code TEXT,
  neighborhood TEXT,
  street TEXT,
  lat REAL,
  lng REAL,
  source TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  extra_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(extra_json))
) STRICT;

CREATE INDEX idx_geo_cep_uf_muni
  ON geo_cep_cache (uf, municipality);

CREATE TABLE macro_series (
  source TEXT NOT NULL,
  series_key TEXT NOT NULL,
  period TEXT NOT NULL,
  region_key TEXT NOT NULL DEFAULT 'BR',
  value REAL NOT NULL,
  unit TEXT NOT NULL,
  fetched_at INTEGER NOT NULL,
  extra_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(extra_json)),
  PRIMARY KEY (source, series_key, period, region_key)
) STRICT;

CREATE INDEX idx_macro_series_key_period
  ON macro_series (series_key, period DESC);

CREATE TABLE market_items (
  source TEXT NOT NULL,
  item_type TEXT NOT NULL CHECK (item_type IN (
    'product', 'ad', 'hashtag', 'keyword', 'complaint', 'brand_reputation', 'regulation'
  )),
  external_id TEXT NOT NULL,
  snapshot_date TEXT NOT NULL,
  title TEXT NOT NULL,
  category TEXT,
  brand TEXT,
  url TEXT,
  region TEXT NOT NULL DEFAULT 'BR',
  rank INTEGER CHECK (rank IS NULL OR rank >= 0),
  price_brl REAL CHECK (price_brl IS NULL OR price_brl >= 0),
  metric_value REAL,
  metric_unit TEXT,
  status_label TEXT,
  published_at TEXT,
  fetched_at INTEGER NOT NULL,
  extra_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(extra_json)),
  PRIMARY KEY (source, item_type, external_id, snapshot_date)
) STRICT;

CREATE INDEX idx_market_items_source_date_rank
  ON market_items (source, item_type, snapshot_date DESC, rank);

CREATE INDEX idx_market_items_category_date
  ON market_items (category, snapshot_date DESC);

CREATE TABLE market_signals (
  source TEXT NOT NULL,
  signal_type TEXT NOT NULL CHECK (signal_type IN (
    'rising_query', 'viral_hashtag', 'top_ad_hook', 'complaint_theme', 'price_move', 'import_surge', 'regulatory_note'
  )),
  signal_key TEXT NOT NULL,
  snapshot_date TEXT NOT NULL,
  title TEXT NOT NULL,
  category TEXT,
  region TEXT NOT NULL DEFAULT 'BR',
  score REAL,
  volume REAL,
  url TEXT,
  summary TEXT,
  fetched_at INTEGER NOT NULL,
  extra_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(extra_json)),
  PRIMARY KEY (source, signal_type, signal_key, snapshot_date)
) STRICT;

CREATE INDEX idx_market_signals_type_date
  ON market_signals (signal_type, snapshot_date DESC, score DESC);

CREATE VIEW v_latest_market_items AS
SELECT m.*
FROM market_items m
JOIN (
  SELECT source, item_type, external_id, MAX(snapshot_date) AS max_date
  FROM market_items
  GROUP BY source, item_type, external_id
) latest
  ON m.source = latest.source
 AND m.item_type = latest.item_type
 AND m.external_id = latest.external_id
 AND m.snapshot_date = latest.max_date;

CREATE VIEW v_source_health AS
SELECT
  source,
  status AS last_status,
  snapshot_date AS last_snapshot_date,
  started_at AS last_started_at,
  finished_at AS last_finished_at,
  items_fetched AS last_items_fetched,
  items_upserted AS last_items_upserted,
  http_status AS last_http_status,
  error_code AS last_error_code,
  error_detail AS last_error_detail
FROM (
  SELECT
    r.*,
    ROW_NUMBER() OVER (PARTITION BY r.source ORDER BY r.started_at DESC, r.run_id DESC) AS rn
  FROM fetch_runs r
)
WHERE rn = 1;
