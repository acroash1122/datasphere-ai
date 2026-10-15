-- =============================================================================
-- DataSphere AI — demo database seed (plan step 0.4, API_CONTRACT.md §5)
--
-- Creates the demo schema (customers, products, orders, order_items), fills it
-- with ~5k deterministic rows (setseed) and creates the read-only role
-- datasphere_ro (CONNECT + USAGE + SELECT only).
--
-- Idempotent: the four demo tables are dropped and recreated on every run, the
-- role is created once and its password/privileges are re-applied each run.
--
-- Run it in the target database (normally datasphere_demo):
--   npm run seed:demo                                  (preferred, see README)
--   psql -d datasphere_demo -v ro_password=secret -f scripts/demo-db/seed.sql
--
-- The datasphere_ro password comes from (first match wins):
--   1. psql variable  ro_password          (psql -v ro_password=...)
--   2. session GUC    datasphere.ro_password (seed.js sets it from DEMO_RO_PASSWORD)
--   3. default        'datasphere_ro_demo'  — DEMO ONLY, never use in production
-- =============================================================================

-- ── psql-only block (seed.js strips everything between these markers) ────────
-- psql-only:begin
\set ON_ERROR_STOP on
\if :{?ro_password}
SELECT set_config('datasphere.ro_password', :'ro_password', false) IS NOT NULL AS ro_password_from_psql_var;
\endif
-- psql-only:end

BEGIN;

-- Determinism: fixed seed, UTC timestamps, no parallel workers (parallel plans
-- would change the order in which random() is consumed).
SET LOCAL TimeZone = 'UTC';
SET LOCAL max_parallel_workers_per_gather = 0;
SELECT setseed(0.42);

-- ── Drop & recreate the demo schema ──────────────────────────────────────────
DROP TABLE IF EXISTS order_items, orders, products, customers CASCADE;

CREATE TABLE customers (
  id         SERIAL PRIMARY KEY,
  name       TEXT        NOT NULL,
  email      TEXT        NOT NULL UNIQUE,
  city       TEXT        NOT NULL,
  region     TEXT        NOT NULL CHECK (region IN ('North', 'South', 'East', 'West')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE products (
  id       SERIAL PRIMARY KEY,
  name     TEXT          NOT NULL,
  category TEXT          NOT NULL,
  price    NUMERIC(10,2) NOT NULL CHECK (price >= 0)
);

CREATE TABLE orders (
  id          SERIAL PRIMARY KEY,
  customer_id INT           NOT NULL REFERENCES customers(id),
  order_date  DATE          NOT NULL,
  status      TEXT          NOT NULL CHECK (status IN ('completed', 'pending', 'cancelled', 'shipped')),
  total       NUMERIC(12,2) NOT NULL DEFAULT 0
);

CREATE TABLE order_items (
  id         SERIAL PRIMARY KEY,
  order_id   INT           NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  product_id INT           NOT NULL REFERENCES products(id),
  quantity   INT           NOT NULL CHECK (quantity > 0),
  unit_price NUMERIC(10,2) NOT NULL CHECK (unit_price >= 0)
);

CREATE INDEX idx_customers_region     ON customers (region);
CREATE INDEX idx_customers_city       ON customers (city);
CREATE INDEX idx_products_category    ON products (category);
CREATE INDEX idx_orders_customer_id   ON orders (customer_id);
CREATE INDEX idx_orders_order_date    ON orders (order_date);
CREATE INDEX idx_orders_status        ON orders (status);
CREATE INDEX idx_order_items_order_id ON order_items (order_id);
CREATE INDEX idx_order_items_product  ON order_items (product_id);

COMMENT ON TABLE  customers             IS 'Customers of the demo store';
COMMENT ON COLUMN customers.region      IS 'Sales region: North, South, East or West';
COMMENT ON TABLE  products              IS 'Product catalogue';
COMMENT ON COLUMN products.price        IS 'Current list price';
COMMENT ON TABLE  orders                IS 'One row per customer order';
COMMENT ON COLUMN orders.status         IS 'completed, pending, cancelled or shipped';
COMMENT ON COLUMN orders.total          IS 'Order revenue = SUM(order_items.quantity * order_items.unit_price)';
COMMENT ON TABLE  order_items           IS 'Line items of an order';
COMMENT ON COLUMN order_items.unit_price IS 'Price actually charged per unit (after discounts)';

-- ── Lookup data (temp, dropped at COMMIT) ────────────────────────────────────
-- Cities with a sampling weight; lo/hi are cumulative bounds in [0,1).
CREATE TEMP TABLE _cities ON COMMIT DROP AS
WITH c(city, region, w) AS (
  VALUES ('Islamabad',  'North', 9), ('Rawalpindi', 'North', 7), ('Peshawar',   'North', 7),
         ('Abbottabad', 'North', 3), ('Gilgit',     'North', 2),
         ('Lahore',     'East', 16), ('Faisalabad', 'East',  8), ('Sialkot',    'East',  4),
         ('Gujranwala', 'East',  4), ('Multan',     'East',  5),
         ('Karachi',    'South',18), ('Hyderabad',  'South', 6), ('Sukkur',     'South', 3),
         ('Larkana',    'South', 2),
         ('Quetta',     'West',  5), ('Gwadar',     'West',  2), ('Turbat',     'West',  1),
         ('Zhob',       'West',  1)
)
SELECT city, region,
       (sum(w) OVER (ORDER BY city) - w)::float8 / sum(w) OVER () AS lo,
        sum(w) OVER (ORDER BY city)::float8      / sum(w) OVER () AS hi
FROM c;

-- ── customers (300) ──────────────────────────────────────────────────────────
-- Inserted in created_at order so customer ids grow with sign-up date.
INSERT INTO customers (name, email, city, region, created_at)
WITH r AS MATERIALIZED (
  SELECT g, random() AS r_fn, random() AS r_ln, random() AS r_city,
         random() AS r_day, random() AS r_time
  FROM generate_series(1, 300) AS g
), n AS (
  SELECT r.*,
         (ARRAY['Ali','Ahmed','Usman','Bilal','Hamza','Hassan','Imran','Kashif','Faisal','Zain',
                'Omar','Saad','Fahad','Danish','Junaid','Asad','Waqas','Shoaib','Adeel','Haris',
                'Ayesha','Fatima','Zainab','Maryam','Hira','Sana','Mehwish','Amna','Iqra','Rabia',
                'Sadia','Nida','Kiran','Saba','Anum','Mahnoor','Laiba','Areeba','Hafsa','Komal'])[1 + floor(r_fn * 40)::int] AS fn,
         (ARRAY['Khan','Ahmed','Malik','Butt','Sheikh','Qureshi','Chaudhry','Siddiqui','Raza','Hussain',
                'Iqbal','Akhtar','Javed','Aslam','Mirza','Baig','Abbasi','Rana','Shah','Hashmi',
                'Bhatti','Awan','Gill','Cheema','Niazi','Kazmi','Zaidi','Farooqi','Ansari','Memon'])[1 + floor(r_ln * 30)::int] AS ln
  FROM r
)
SELECT n.fn || ' ' || n.ln,
       lower(n.fn || '.' || n.ln) || n.g || '@example.com',
       c.city, c.region,
       -- Sign-ups from 2023-01-01 to mid-2025, skewed towards earlier dates.
       TIMESTAMPTZ '2023-01-01 00:00:00+00'
         + make_interval(days => floor(power(n.r_day, 1.25) * 900)::int)
         + n.r_time * INTERVAL '1 day'
FROM n
JOIN _cities c ON n.r_city >= c.lo AND n.r_city < c.hi
ORDER BY 5, n.g;

-- ── products (40 across 6 categories) ────────────────────────────────────────
INSERT INTO products (name, category, price) VALUES
  ('Wireless Earbuds',            'Electronics',     59.99),
  ('Bluetooth Speaker',           'Electronics',     45.00),
  ('43-inch 4K Smart TV',         'Electronics',    489.00),
  ('14-inch Laptop',              'Electronics',    899.00),
  ('6.5-inch Smartphone',         'Electronics',    549.00),
  ('65W USB-C Charger',           'Electronics',     24.99),
  ('Smartwatch',                  'Electronics',    199.00),
  ('20000mAh Power Bank',         'Electronics',     34.99),
  ('Air Fryer',                   'Home & Kitchen',  89.99),
  ('Electric Kettle',             'Home & Kitchen',  29.99),
  ('Non-stick Cookware Set',      'Home & Kitchen',  79.00),
  ('Coffee Maker',                'Home & Kitchen',  64.50),
  ('Blender',                     'Home & Kitchen',  49.99),
  ('Cotton Bedsheet Set',         'Home & Kitchen',  39.99),
  ('LED Desk Lamp',               'Home & Kitchen',  22.50),
  ('Men''s Cotton T-Shirt',       'Clothing',        14.99),
  ('Women''s Lawn Suit',          'Clothing',        39.00),
  ('Denim Jeans',                 'Clothing',        34.99),
  ('Winter Jacket',               'Clothing',        89.00),
  ('Wool Shawl',                  'Clothing',        29.99),
  ('Kids'' Hoodie',               'Clothing',        24.99),
  ('Running Shoes',               'Sports',          69.99),
  ('Cricket Bat',                 'Sports',          54.99),
  ('Cricket Balls (Pack of 3)',   'Sports',          12.99),
  ('Yoga Mat',                    'Sports',          21.99),
  ('Dumbbell Set 10kg',           'Sports',          44.99),
  ('Badminton Racket',            'Sports',          27.50),
  ('Football',                    'Sports',          18.99),
  ('Data Science Handbook',       'Books',           32.00),
  ('SQL Step by Step',            'Books',           24.50),
  ('Python for Beginners',        'Books',           29.99),
  ('Urdu Poetry Collection',      'Books',           12.00),
  ('Children''s Story Book',      'Books',            8.99),
  ('Business Strategy Guide',     'Books',           27.99),
  ('Face Moisturizer',            'Beauty',          18.50),
  ('Herbal Shampoo',              'Beauty',           9.99),
  ('Perfume 50ml',                'Beauty',          44.00),
  ('Lipstick Set',                'Beauty',          16.99),
  ('Sunscreen SPF 50',            'Beauty',          14.50),
  ('Beard Grooming Kit',          'Beauty',          26.99);

-- ── orders (~1500, 2024-01-01 .. 2025-12-31) ─────────────────────────────────
-- Orders per month = base * seasonal factor * yearly growth (2025 is ~20% up),
-- so monthly trends show a clear Nov/Dec peak and a mid-year dip.
CREATE TEMP TABLE _month_plan ON COMMIT DROP AS
SELECT m::date AS month_start,
       (m + INTERVAL '1 month')::date - m::date AS days_in_month,
       round(55.4
             * (ARRAY[0.85, 0.80, 0.95, 1.00, 1.05, 0.90, 0.85, 0.95, 1.00, 1.10, 1.35, 1.50])[extract(month FROM m)::int]
             * CASE WHEN extract(year FROM m) = 2025 THEN 1.2 ELSE 1.0 END)::int AS n_orders
FROM generate_series(DATE '2024-01-01', DATE '2025-12-01', INTERVAL '1 month') AS m;

INSERT INTO orders (customer_id, order_date, status, total)
WITH o AS MATERIALIZED (
  SELECT mp.month_start + floor(random() * mp.days_in_month)::int AS order_date,
         random() AS r_cust, random() AS r_status
  FROM _month_plan mp
  CROSS JOIN LATERAL generate_series(1, mp.n_orders) AS i
)
SELECT
  -- Only customers who had signed up by the order date; older customers
  -- (lower ids) order a little more often.
  1 + floor(power(o.r_cust, 1.3)
            * (SELECT count(*) FROM customers c
               WHERE c.created_at < (o.order_date + 1)::timestamptz))::int,
  o.order_date,
  CASE
    WHEN o.r_status < 0.07 THEN 'cancelled'
    WHEN o.order_date >= DATE '2025-12-17' THEN CASE WHEN o.r_status < 0.55 THEN 'pending' ELSE 'shipped' END
    WHEN o.order_date >= DATE '2025-12-01' THEN CASE WHEN o.r_status < 0.20 THEN 'pending'
                                                     WHEN o.r_status < 0.60 THEN 'shipped' ELSE 'completed' END
    WHEN o.r_status < 0.08 THEN 'shipped'
    WHEN o.r_status < 0.09 THEN 'pending'
    ELSE 'completed'
  END,
  0
FROM o
ORDER BY o.order_date, o.r_cust;

-- ── order_items (~3300) ──────────────────────────────────────────────────────
-- Product popularity: cheaper items sell more often; each category has its
-- own seasonality (electronics in Nov/Dec, sports in summer, books in Sep...).
CREATE TEMP TABLE _product_weights ON COMMIT DROP AS
SELECT id AS product_id, category, price,
       (0.6 + random()) / greatest(1.0, sqrt(price / 40.0)::float8) AS base_weight
FROM (SELECT * FROM products ORDER BY id) p;

CREATE TEMP TABLE _cat_season ON COMMIT DROP AS
SELECT cat.category, mon.month,
       CASE cat.category
         WHEN 'Electronics'    THEN CASE mon.month WHEN 11 THEN 1.8 WHEN 12 THEN 1.6 ELSE 1.0 END
         WHEN 'Clothing'       THEN CASE WHEN mon.month IN (12, 1)     THEN 1.4
                                         WHEN mon.month IN (10, 11)    THEN 1.2
                                         WHEN mon.month IN (6, 7)      THEN 0.8 ELSE 1.0 END
         WHEN 'Sports'         THEN CASE WHEN mon.month BETWEEN 4 AND 8 THEN 1.4
                                         WHEN mon.month IN (12, 1, 2)  THEN 0.7 ELSE 1.0 END
         WHEN 'Home & Kitchen' THEN CASE mon.month WHEN 12 THEN 1.2 ELSE 1.0 END
         WHEN 'Books'          THEN CASE mon.month WHEN 9 THEN 1.5 WHEN 1 THEN 1.2 ELSE 1.0 END
         WHEN 'Beauty'         THEN CASE mon.month WHEN 2 THEN 1.4 WHEN 12 THEN 1.3 ELSE 1.0 END
         ELSE 1.0
       END::float8 AS factor
FROM (SELECT DISTINCT category FROM products) cat
CROSS JOIN generate_series(1, 12) AS mon(month);

CREATE TEMP TABLE _order_sizes ON COMMIT DROP AS
WITH r AS MATERIALIZED (
  SELECT id, order_date, random() AS r_n FROM (SELECT * FROM orders ORDER BY id) o
)
SELECT id AS order_id, order_date, extract(month FROM order_date)::int AS month,
       CASE WHEN r_n < 0.35 THEN 1 WHEN r_n < 0.65 THEN 2 WHEN r_n < 0.85 THEN 3
            WHEN r_n < 0.95 THEN 4 ELSE 5 END AS n_items
FROM r;

INSERT INTO order_items (order_id, product_id, quantity, unit_price)
WITH picked AS MATERIALIZED (
  SELECT os.order_id, os.order_date, p.product_id, p.category, p.price,
         random() AS r_qty, random() AS r_disc
  FROM (SELECT * FROM _order_sizes ORDER BY order_id) os
  -- Weighted sampling without replacement (Efraimidis–Spirakis): the n
  -- smallest -ln(U)/w keys win, so each order gets n distinct products.
  CROSS JOIN LATERAL (
    SELECT pw.product_id, pw.category, pw.price
    FROM _product_weights pw
    JOIN _cat_season cs ON cs.category = pw.category AND cs.month = os.month
    ORDER BY -ln(1.0 - random()) / (pw.base_weight * cs.factor), pw.product_id
    LIMIT os.n_items
  ) p
)
SELECT order_id, product_id,
       CASE
         WHEN category = 'Electronics' THEN CASE WHEN r_qty < 0.9 THEN 1 ELSE 2 END
         WHEN category = 'Books'       THEN 1 + floor(power(r_qty, 2) * 3)::int
         ELSE                               1 + floor(power(r_qty, 2.2) * 4)::int
       END,
       -- 2024 prices were ~5% lower; ~12% of lines carry a 15% promo discount.
       round(price
             * CASE WHEN order_date < DATE '2025-01-01' THEN 0.95 ELSE 1.00 END
             * CASE WHEN r_disc < 0.12 THEN 0.85 ELSE 1.00 END, 2)
FROM picked
ORDER BY order_id, product_id;

-- orders.total = SUM(quantity * unit_price) of its items.
UPDATE orders o
SET total = s.total
FROM (SELECT order_id, sum(quantity * unit_price)::numeric(12,2) AS total
      FROM order_items GROUP BY order_id) s
WHERE s.order_id = o.id;

-- ── Read-only role datasphere_ro ─────────────────────────────────────────────
DO $$
DECLARE
  pw TEXT := COALESCE(NULLIF(current_setting('datasphere.ro_password', true), ''), 'datasphere_ro_demo');
  attrs CONSTANT TEXT := 'LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS';
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'datasphere_ro') THEN
    EXECUTE format('CREATE ROLE datasphere_ro %s PASSWORD %L', attrs, pw);
  ELSE
    EXECUTE format('ALTER ROLE datasphere_ro %s PASSWORD %L', attrs, pw);
  END IF;

  -- Database level: CONNECT only. No CREATE / TEMP for anyone but the owner.
  EXECUTE format('REVOKE ALL ON DATABASE %I FROM datasphere_ro', current_database());
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO datasphere_ro', current_database());
  EXECUTE format('REVOKE CREATE, TEMPORARY ON DATABASE %I FROM PUBLIC', current_database());

  -- Extra layer: sessions of datasphere_ro in this DB start read-only.
  EXECUTE format('ALTER ROLE datasphere_ro IN DATABASE %I SET default_transaction_read_only = on',
                 current_database());
END
$$;

-- Do not leave the password in the session.
DO $$ BEGIN PERFORM set_config('datasphere.ro_password', '', false); END $$;

-- Schema level: USAGE only; nobody but the owner may create objects in public.
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
REVOKE ALL    ON SCHEMA public FROM datasphere_ro;
GRANT  USAGE  ON SCHEMA public TO   datasphere_ro;

-- Table level: SELECT only (sequences: nothing, they are only needed to write).
REVOKE ALL    ON ALL TABLES    IN SCHEMA public FROM datasphere_ro;
REVOKE ALL    ON ALL SEQUENCES IN SCHEMA public FROM datasphere_ro;
GRANT  SELECT ON ALL TABLES    IN SCHEMA public TO   datasphere_ro;

-- Future tables created by the seeding role are SELECT-only for datasphere_ro too.
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL    ON TABLES    FROM datasphere_ro;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL    ON SEQUENCES FROM datasphere_ro;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT  SELECT ON TABLES    TO   datasphere_ro;

-- Second lock behind the validator's function allowlist: server-administration and
-- string-SQL functions that PostgreSQL grants to PUBLIC by default. pg_catalog is per
-- database, so this only affects datasphere_demo; superusers are unaffected.
DO $$
DECLARE fn regprocedure;
BEGIN
  FOR fn IN
    SELECT p.oid::regprocedure FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'pg_catalog'
      AND (p.proname IN ('pg_cancel_backend', 'pg_terminate_backend', 'pg_notify', 'ts_stat',
                         'ts_rewrite', 'txid_current', 'pg_current_xact_id', 'set_config',
                         'pg_log_backend_memory_contexts')
           OR p.proname LIKE 'pg\_advisory%' OR p.proname LIKE 'pg\_try\_advisory%'
           OR p.proname LIKE '%xml%')
  LOOP
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', fn);
  END LOOP;
END $$;

COMMIT;

ANALYZE customers;
ANALYZE products;
ANALYZE orders;
ANALYZE order_items;
