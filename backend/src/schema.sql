-- Last-Mile Delivery Tracker - SQLite schema

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  email TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK(role IN ('customer','agent','admin')),
  phone TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);

-- Zones are logical delivery regions (e.g. "North Delhi", "Gurugram Central")
CREATE TABLE IF NOT EXISTS zones (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT UNIQUE NOT NULL,
  created_at TEXT DEFAULT (datetime('now'))
);

-- Areas (pincodes / locality strings) mapped to a zone. Used for zone detection.
CREATE TABLE IF NOT EXISTS zone_areas (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  zone_id INTEGER NOT NULL REFERENCES zones(id) ON DELETE CASCADE,
  pincode TEXT,
  area_name TEXT,
  UNIQUE(pincode)
);

-- Rate cards: intra-zone (same zone) and inter-zone (between two zones), separate for B2B/B2C.
-- For intra-zone rows, zone_to_id = zone_from_id.
-- A special zone_from_id/zone_to_id = NULL pair (order_type-only) acts as the DEFAULT inter-zone rate
-- used when no specific zone-pair rate has been configured by the admin.
CREATE TABLE IF NOT EXISTS rate_cards (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_type TEXT NOT NULL CHECK(order_type IN ('B2B','B2C')),
  scope TEXT NOT NULL CHECK(scope IN ('intra','inter')),
  zone_from_id INTEGER REFERENCES zones(id) ON DELETE CASCADE,
  zone_to_id INTEGER REFERENCES zones(id) ON DELETE CASCADE,
  base_charge REAL NOT NULL DEFAULT 0,   -- flat charge per shipment
  per_kg_rate REAL NOT NULL DEFAULT 0,   -- charge per kg of billed weight
  is_default INTEGER NOT NULL DEFAULT 0, -- 1 = fallback inter-zone rate for the order_type
  created_at TEXT DEFAULT (datetime('now'))
);

-- COD surcharge configuration per order type
CREATE TABLE IF NOT EXISTS cod_surcharges (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_type TEXT NOT NULL UNIQUE CHECK(order_type IN ('B2B','B2C')),
  surcharge_amount REAL NOT NULL DEFAULT 0
);

-- Delivery agents (1:1 with a user of role 'agent')
CREATE TABLE IF NOT EXISTS agents (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER UNIQUE NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  zone_id INTEGER REFERENCES zones(id),
  status TEXT NOT NULL DEFAULT 'available' CHECK(status IN ('available','busy','offline')),
  current_lat REAL,
  current_lng REAL,
  updated_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_number TEXT UNIQUE NOT NULL,
  customer_id INTEGER NOT NULL REFERENCES users(id),
  created_by INTEGER REFERENCES users(id), -- admin id if created on behalf of customer

  pickup_address TEXT NOT NULL,
  pickup_pincode TEXT,
  pickup_zone_id INTEGER REFERENCES zones(id),

  drop_address TEXT NOT NULL,
  drop_pincode TEXT,
  drop_zone_id INTEGER REFERENCES zones(id),

  length_cm REAL NOT NULL,
  breadth_cm REAL NOT NULL,
  height_cm REAL NOT NULL,
  actual_weight_kg REAL NOT NULL,
  volumetric_weight_kg REAL NOT NULL,
  billed_weight_kg REAL NOT NULL,

  order_type TEXT NOT NULL CHECK(order_type IN ('B2B','B2C')),
  payment_type TEXT NOT NULL CHECK(payment_type IN ('Prepaid','COD')),

  base_charge REAL NOT NULL,
  weight_charge REAL NOT NULL,
  cod_surcharge REAL NOT NULL DEFAULT 0,
  total_charge REAL NOT NULL,

  status TEXT NOT NULL DEFAULT 'Created' CHECK(status IN
    ('Created','Assigned','Picked Up','In Transit','Out for Delivery','Delivered','Failed','Rescheduled','Cancelled')),

  agent_id INTEGER REFERENCES agents(id),
  scheduled_date TEXT,

  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now'))
);

-- Immutable append-only status history. Every status change (incl. creation & reassignment) is logged.
CREATE TABLE IF NOT EXISTS order_status_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  status TEXT NOT NULL,
  actor_id INTEGER REFERENCES users(id),
  actor_role TEXT,
  note TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS reschedules (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  old_scheduled_date TEXT,
  new_scheduled_date TEXT NOT NULL,
  requested_by INTEGER REFERENCES users(id),
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER REFERENCES orders(id) ON DELETE CASCADE,
  customer_id INTEGER REFERENCES users(id),
  channel TEXT NOT NULL DEFAULT 'email',
  subject TEXT,
  body TEXT,
  status TEXT NOT NULL DEFAULT 'sent', -- 'sent' | 'skipped' | 'failed'
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(status);
CREATE INDEX IF NOT EXISTS idx_orders_customer ON orders(customer_id);
CREATE INDEX IF NOT EXISTS idx_orders_agent ON orders(agent_id);
CREATE INDEX IF NOT EXISTS idx_history_order ON order_status_history(order_id);
