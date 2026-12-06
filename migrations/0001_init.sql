-- 新美业积分系统：初始数据库结构
-- 金额与积分一律以“分”（1/100 元）为单位存整数，避免小数误差。
-- 时间一律为毫秒时间戳。

CREATE TABLE stores (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL
);

CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE staff (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  password_salt TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('owner', 'cashier')),
  store_id TEXT REFERENCES stores(id),
  active INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL
);

CREATE TABLE members (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  phone TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  debt INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('member', 'staff')),
  subject_id INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX sessions_expiry ON sessions(expires_at);

CREATE TABLE entry_codes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL,
  store_id TEXT NOT NULL REFERENCES stores(id),
  amount INTEGER NOT NULL,
  created_by INTEGER NOT NULL REFERENCES staff(id),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at INTEGER,
  consumption_id INTEGER
);
CREATE INDEX entry_codes_lookup ON entry_codes(code, used_at, expires_at);

CREATE TABLE consumptions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  member_id INTEGER NOT NULL REFERENCES members(id),
  store_id TEXT NOT NULL REFERENCES stores(id),
  amount INTEGER NOT NULL,
  pool TEXT NOT NULL CHECK (pool IN ('small', 'medium', 'large')),
  queue_key TEXT NOT NULL,
  entry_code_id INTEGER,
  created_by INTEGER REFERENCES staff(id),
  created_at INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked')),
  revoked_at INTEGER,
  revoked_by INTEGER,
  note TEXT
);
CREATE INDEX consumptions_member ON consumptions(member_id, created_at);
CREATE INDEX consumptions_store ON consumptions(store_id, created_at);

-- 排队位置：每笔消费一个。seq 越小越靠前；管理员插队即把 seq 调到最小。
CREATE TABLE positions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  consumption_id INTEGER NOT NULL UNIQUE REFERENCES consumptions(id),
  member_id INTEGER NOT NULL REFERENCES members(id),
  queue_key TEXT NOT NULL,
  seq REAL NOT NULL,
  cap INTEGER NOT NULL,
  received INTEGER NOT NULL DEFAULT 0,
  contributions INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done', 'revoked')),
  created_at INTEGER NOT NULL,
  finished_at INTEGER
);
CREATE INDEX positions_queue ON positions(queue_key, status, seq);
CREATE INDEX positions_member ON positions(member_id, status);

-- 返现流水：某笔消费给某个排队位置返了多少（kind=self 本人自返、rebate 排队返现，都计入笔数；carry 为结转不计笔数）
CREATE TABLE rebates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  from_consumption_id INTEGER NOT NULL REFERENCES consumptions(id),
  to_position_id INTEGER NOT NULL REFERENCES positions(id),
  amount INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('self', 'rebate', 'carry')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'reversed')),
  created_at INTEGER NOT NULL
);
CREATE INDEX rebates_from ON rebates(from_consumption_id);
CREATE INDEX rebates_to ON rebates(to_position_id);

-- 积分批次：每次入账一批，带各自的过期时间；扣减时先扣最早过期的。
CREATE TABLE point_lots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  member_id INTEGER NOT NULL REFERENCES members(id),
  amount INTEGER NOT NULL,
  remaining INTEGER NOT NULL,
  source TEXT NOT NULL,
  ref_id INTEGER,
  created_at INTEGER NOT NULL,
  expires_at INTEGER
);
CREATE INDEX point_lots_member ON point_lots(member_id, remaining);

-- 积分明细（给客户和后台看的流水）
CREATE TABLE point_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  member_id INTEGER NOT NULL REFERENCES members(id),
  delta INTEGER NOT NULL,
  kind TEXT NOT NULL,
  note TEXT,
  ref_id INTEGER,
  created_by INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX point_events_member ON point_events(member_id, created_at);

CREATE TABLE products (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  brand TEXT NOT NULL DEFAULT '',
  points INTEGER NOT NULL,
  image TEXT NOT NULL DEFAULT '',
  tag TEXT NOT NULL DEFAULT '',
  sort INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL
);

CREATE TABLE redemptions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  member_id INTEGER NOT NULL REFERENCES members(id),
  kind TEXT NOT NULL CHECK (kind IN ('product', 'cash')),
  product_id INTEGER,
  title TEXT NOT NULL,
  points INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'redeemed', 'expired', 'cancelled')),
  created_at INTEGER NOT NULL,
  expires_at INTEGER,
  handled_at INTEGER,
  handled_by INTEGER,
  store_id TEXT
);
CREATE INDEX redemptions_member ON redemptions(member_id, created_at);
CREATE INDEX redemptions_pending ON redemptions(status, expires_at);

-- 并发保护：同一 key 的写操作带版本号，版本冲突时整批回滚后重试
CREATE TABLE guards (
  key TEXT NOT NULL,
  ver INTEGER NOT NULL,
  PRIMARY KEY (key, ver)
);

-- 防暴力尝试计数
CREATE TABLE attempts (
  key TEXT PRIMARY KEY,
  count INTEGER NOT NULL,
  reset_at INTEGER NOT NULL
);

-- 初始数据
INSERT INTO stores (id, name, created_at) VALUES ('main', '新美业', 0);

INSERT INTO settings (key, value) VALUES
  ('rebate', '{"ratio":0.2,"maxContributions":4,"capRate":0.8,"carryOverflow":true,"selfRebate":true,"smallMax":10000,"mediumMax":50000,"queueScope":"store"}'),
  ('validity', '{"pointsDays":30,"redemptionDays":30,"entryCodeMinutes":10}'),
  ('contact', '{"phone":"","address":"","hours":"09:00 - 21:00"}'),
  ('frontend', '{"homeHeroImage":"./assets/generated/home-hero-new-beauty.png"}');

INSERT INTO products (name, brand, points, image, tag, sort, created_at) VALUES
  ('瑞幸咖啡券', '瑞幸咖啡', 19900, './assets/generated/coupon-luckin-customer.png', 'COFFEE', 1, 0),
  ('蜜雪冰城饮品券', '蜜雪冰城', 9900, './assets/generated/coupon-mixue-customer.png', 'DRINK', 2, 0),
  ('麦当劳餐饮券', '麦当劳', 29900, './assets/generated/coupon-mcdonalds-customer.png', 'MEAL', 3, 0),
  ('超市购物卡', '商超权益', 59900, './assets/generated/coupon-market-customer.png', 'CARD', 4, 0);
