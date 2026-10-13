# Demo database (`datasphere_demo`)

A small, seeded PostgreSQL store database plus a read-only login role
`datasphere_ro`. Every test, evaluation (`pg_test.jsonl`) and the live demo run
against it (plan step 0.4, `docs/API_CONTRACT.md` §5).

## Run it

From `backend/`:

```bash
npm run seed:demo            # = node scripts/demo-db/seed.js
```

The script creates the database if it is missing, runs `seed.sql`, then verifies
the result and exits non-zero if any check fails. Settings come from environment
variables (all optional):

| Variable | Default | Meaning |
|---|---|---|
| `DEMO_DB_HOST` | `localhost` | PostgreSQL host |
| `DEMO_DB_PORT` | `5433` | PostgreSQL port |
| `DEMO_DB_ADMIN_USER` | `postgres` | Role that creates the DB, tables and `datasphere_ro` (needs `CREATEDB` + `CREATEROLE`, normally a superuser) |
| `DEMO_DB_ADMIN_PASS` | *(none)* | Its password |
| `DEMO_DB_NAME` | `datasphere_demo` | Database to create / reseed |
| `DEMO_RO_PASSWORD` | `datasphere_ro_demo` | Password set for `datasphere_ro` |

PowerShell example:

```powershell
$env:DEMO_DB_PORT = '5432'; $env:DEMO_DB_ADMIN_PASS = '<admin password>'; $env:DEMO_RO_PASSWORD = '<ro password>'
npm run seed:demo
```

Without Node, run the SQL directly in an existing database:

```bash
createdb -p 5433 -U postgres datasphere_demo
psql -p 5433 -U postgres -d datasphere_demo -v ro_password='<ro password>' -f scripts/demo-db/seed.sql
```

> **The default password `datasphere_ro_demo` is for local demos only.** Set
> `DEMO_RO_PASSWORD` (or `-v ro_password=`) to anything else on a shared machine.
> Neither script ever prints a password.

Expected output (abridged):

```
Row counts:
  customers      300
  products        40
  orders        1499
  order_items   3222
  total         5061
...
PASS: 13/13 checks passed.
```

## What it creates

```
customers   (id SERIAL PK, name, email UNIQUE, city, region, created_at TIMESTAMPTZ)
products    (id SERIAL PK, name, category, price NUMERIC(10,2))
orders      (id SERIAL PK, customer_id → customers.id, order_date DATE, status, total NUMERIC(12,2))
order_items (id SERIAL PK, order_id → orders.id, product_id → products.id, quantity INT, unit_price NUMERIC(10,2))
```

Indexes on every FK column plus `orders(order_date)`, `orders(status)`,
`customers(region)`, `customers(city)` and `products(category)`. Tables and key
columns carry `COMMENT`s, which the schema extractor and the LLM can use.

The data (about 5,000 rows) is **deterministic** (`setseed(0.42)`): every run
produces exactly the same rows, so the gold answers in `pg_test.jsonl` stay valid.

- **customers** — 300 people in 18 Pakistani cities, mapped to regions
  North (Islamabad, Rawalpindi, Peshawar, Abbottabad, Gilgit), East (Lahore,
  Faisalabad, Multan, Sialkot, Gujranwala), South (Karachi, Hyderabad, Sukkur,
  Larkana) and West (Quetta, Gwadar, Turbat, Zhob). Sign-ups run from 2023-01-01
  to mid-2025. Emails use `@example.com`.
- **products** — 40 items across 6 categories: Electronics, Home & Kitchen,
  Clothing, Sports, Books, Beauty.
- **orders** — ~1,500 orders from 2024-01-01 to 2025-12-31. Volume is seasonal
  (a dip around Feb/Jun–Jul, a peak in Nov–Dec) and 2025 is ~20% above 2024, so
  monthly trends are visible. A customer only orders after signing up.
  Statuses: `completed` (most), `cancelled` (~7%), and `pending` / `shipped`
  concentrated in December 2025 (orders still in flight).
- **order_items** — ~3,200 lines, 1–5 distinct products per order. Cheaper
  products sell more often and each category has its own season (electronics in
  Nov/Dec, sports in summer, books in September...). 2024 prices are ~5% lower
  than 2025 and ~12% of lines carry a 15% discount, so `unit_price` can differ
  from `products.price`.
- **`orders.total` = `SUM(quantity * unit_price)`** of the order's items (checked
  by the seeder). Cancelled orders keep their items and total; revenue questions
  should normally filter `status <> 'cancelled'`.

Re-running is safe: the four demo tables are dropped and recreated each time.
Nothing else in the database is touched.

## Read-only guarantee (`datasphere_ro`)

`datasphere_ro` is the role you enter in DataSphere's *Add connection* form. It has:

| Level | Granted | Explicitly removed |
|---|---|---|
| Role | `LOGIN` | `SUPERUSER`, `CREATEDB`, `CREATEROLE`, `REPLICATION`, `BYPASSRLS` |
| Database | `CONNECT` | everything else; `CREATE` and `TEMPORARY` are also revoked from `PUBLIC` |
| Schema `public` | `USAGE` | `CREATE` (revoked from `PUBLIC` too) |
| Tables | `SELECT` on all tables | `INSERT`, `UPDATE`, `DELETE`, `TRUNCATE`, ...; no sequence privileges |
| Future tables | `SELECT` (default privileges) | — |

On top of that, its sessions in this database start read-only
(`ALTER ROLE datasphere_ro IN DATABASE datasphere_demo SET default_transaction_read_only = on`).

This is one layer of the plan's defence in depth. The others are the validator, a
`BEGIN READ ONLY` transaction that always ends in `ROLLBACK`, and `statement_timeout`.
The seeder proves the role layer on every run:

- a `SELECT` with a join succeeds;
- the session reports `transaction_read_only = on`;
- `has_table_privilege` reports no write privilege on any table, so DataSphere
  shows no `privilege_warning` for this connection;
- an `INSERT` in a default session fails with `25006` (read-only transaction);
- inside an explicit `BEGIN READ WRITE`, `INSERT`, `UPDATE`, `DELETE` and
  `CREATE TABLE` still fail with `42501` (permission denied). So even a client
  that switches the read-only setting off cannot write.

`datasphere_ro` is a cluster-wide role. The seeder creates it once and re-applies
its password and privileges on each run. It is never dropped, because it may hold
grants in other databases.
