-- Rockmount Market Intelligence SQLite schema v2: Quantitative Multi-Factor Layer
-- Adds two narrow, extensible tables:
--   1. entity_aliases: normalizes cross-source product keywords, categories, NCM codes, brands, creators, shops.
--   2. market_factors: standard panel factor store (entity x factor x snapshot_date) for cross-sectional ranking and IC backtesting.

CREATE TABLE entity_aliases (
  entity_type TEXT NOT NULL CHECK (entity_type IN ('concept', 'brand', 'creator', 'shop', 'region')),
  alias_norm TEXT NOT NULL,
  entity_key TEXT NOT NULL,
  display_name TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'builtin',
  match_rule TEXT NOT NULL CHECK (match_rule IN ('exact', 'contains', 'ncm_prefix', 'category')),
  confidence REAL NOT NULL DEFAULT 1.0 CHECK (confidence >= 0 AND confidence <= 1),
  updated_at INTEGER NOT NULL,
  extra_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(extra_json)),
  PRIMARY KEY (entity_type, alias_norm, match_rule)
) STRICT;

CREATE INDEX idx_entity_aliases_key
  ON entity_aliases (entity_type, entity_key);

CREATE TABLE market_factors (
  entity_type TEXT NOT NULL CHECK (entity_type IN ('concept', 'product', 'brand', 'creator', 'shop', 'region')),
  entity_key TEXT NOT NULL,
  entity_label TEXT NOT NULL,
  factor_name TEXT NOT NULL,
  snapshot_date TEXT NOT NULL,
  raw_value REAL NOT NULL,
  zscore REAL,
  rank_pct REAL CHECK (rank_pct IS NULL OR (rank_pct >= 0 AND rank_pct <= 100)),
  sample_size INTEGER NOT NULL DEFAULT 1 CHECK (sample_size >= 0),
  direction INTEGER NOT NULL DEFAULT 1 CHECK (direction IN (-1, 1)),
  inputs_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(inputs_json)),
  computed_at INTEGER NOT NULL,
  PRIMARY KEY (entity_type, entity_key, factor_name, snapshot_date)
) STRICT;

CREATE INDEX idx_market_factors_cross_section
  ON market_factors (entity_type, factor_name, snapshot_date DESC, rank_pct DESC);

CREATE INDEX idx_market_factors_time_series
  ON market_factors (entity_type, entity_key, factor_name, snapshot_date DESC);

CREATE VIEW v_latest_factors AS
SELECT f.*
FROM market_factors f
JOIN (
  SELECT entity_type, entity_key, factor_name, MAX(snapshot_date) AS max_date
  FROM market_factors
  GROUP BY entity_type, entity_key, factor_name
) latest
  ON f.entity_type = latest.entity_type
 AND f.entity_key = latest.entity_key
 AND f.factor_name = latest.factor_name
 AND f.snapshot_date = latest.max_date;

CREATE VIEW v_latest_opportunity_board AS
SELECT
  entity_type,
  entity_key,
  entity_label,
  snapshot_date,
  raw_value AS composite_score,
  zscore,
  rank_pct,
  sample_size,
  inputs_json,
  computed_at
FROM v_latest_factors
WHERE factor_name = 'F_composite_opportunity'
ORDER BY snapshot_date DESC, raw_value DESC;
