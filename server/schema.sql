CREATE TABLE IF NOT EXISTS branches (
  id BIGSERIAL PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS assets (
  id BIGSERIAL PRIMARY KEY,
  branch_id BIGINT NOT NULL REFERENCES branches(id),
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  category TEXT NOT NULL,
  photo_url TEXT NOT NULL DEFAULT '',
  quantity_initial INTEGER NOT NULL CHECK (quantity_initial > 0),
  asset_value_per_unit NUMERIC(14, 2) NOT NULL DEFAULT 0 CHECK (asset_value_per_unit >= 0),
  condition TEXT NOT NULL,
  notes TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (branch_id, code)
);

CREATE TABLE IF NOT EXISTS auction_entries (
  id BIGSERIAL PRIMARY KEY,
  asset_id BIGINT NOT NULL REFERENCES assets(id),
  quantity_listed INTEGER NOT NULL CHECK (quantity_listed > 0),
  unit_price NUMERIC(14, 2) NOT NULL CHECK (unit_price >= 0),
  total_price NUMERIC(14, 2) NOT NULL CHECK (total_price >= 0),
  auction_date DATE NOT NULL,
  notes TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS sales (
  id BIGSERIAL PRIMARY KEY,
  auction_entry_id BIGINT NOT NULL REFERENCES auction_entries(id),
  quantity_sold INTEGER NOT NULL CHECK (quantity_sold > 0),
  unit_price NUMERIC(14, 2) NOT NULL CHECK (unit_price >= 0),
  total_price NUMERIC(14, 2) NOT NULL CHECK (total_price >= 0),
  sale_date DATE NOT NULL,
  notes TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE sales ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ;
UPDATE sales SET updated_at = created_at WHERE updated_at IS NULL;
ALTER TABLE sales ALTER COLUMN updated_at SET DEFAULT NOW();
ALTER TABLE sales ALTER COLUMN updated_at SET NOT NULL;

CREATE INDEX IF NOT EXISTS assets_branch_id_idx ON assets(branch_id);
CREATE INDEX IF NOT EXISTS auction_entries_asset_id_idx ON auction_entries(asset_id);
CREATE INDEX IF NOT EXISTS sales_auction_entry_id_idx ON sales(auction_entry_id);
CREATE INDEX IF NOT EXISTS sales_sale_date_idx ON sales(sale_date);
