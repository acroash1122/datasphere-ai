# Replacement for SDD Chapter 5: Testing and Evaluation

Paste the text below in place of Chapter 5 (printed pages 116 to 141). It keeps the
SDD's structure (5.1 Unit, 5.2 Functional, 5.3 Business Rules, 5.4 Integration) and its
table style, but every row is an automated test that exists in the repository and
passed. Test names are quoted exactly, so an examiner can search for them. Where the
original chapter described a test that does not exist, the "Mapping" table in 5.1 says
so and the item is listed under 5.5 Planned Tests.

Run used for the counts: 16 October 2026, on the development laptop (Windows 11,
Node 24, Python 3.13, PostgreSQL test cluster on `localhost:5433`). See "How the counts
were produced" at the end of this file.

---

## 5 Testing and Evaluation

This chapter presents the testing carried out on DataSphere AI. All tests are automated
and can be repeated with one command. They cover the backend (authentication, roles,
workspace isolation, connections, schema extraction, read-only execution, audit log,
saved insights, credential encryption), the AI service (schema linker, join planner,
generator prompt handling, SQL validator, correction loop, service security), the
evaluation scripts, and the frontend (chart recommendation, insights, CSV export,
role-based navigation and pages). Model accuracy on real questions is evaluated
separately, by execution, in Section 4.2.

Four test suites are used:

| Suite | Tool | Test files | Tests | Passed | What runs for real | What is replaced by a test double |
|---|---|---:|---:|---:|---|---|
| Backend (`backend/tests`) | Jest 30 + Supertest | 12 | 368 | 368 | Express app, PostgreSQL migrations, demo DB, read-only execution and audit | The AI HTTP service |
| AI service (`ai-pipeline/tests`) | pytest 9 | 8 | 353 | 353 | Linker, planner, validator, graph, endpoints, request safety and time-bucket repair | Qwen and external fallback |
| Evaluation/training scripts (`ai-training/tests`) | pytest 9 | 3 | 68 | 68 | Scoring, frozen hashes, read-only PostgreSQL, retraining kit, notebook/plot | The model |
| Frontend (`frontend/src/__tests__`) | Vitest 2 + Testing Library | 10 | 133 | 133 | Pages/components, charts, CSV, routing, logout/back navigation, password visibility | The backend API |
| **Total** | | **33** | **922** | **922** | | |

The accuracy of the real fine-tuned model inside the complete pipeline, on a real
PostgreSQL database, is measured by the evaluation in Section 4.2 (74% execution
accuracy on 50 questions, 30 of 30 destructive queries blocked).

**How to run all suites** (from the `datasphere-ai` folder; requires the PostgreSQL test
cluster on port 5433 with the `datasphere_test` and seeded `datasphere_demo` databases,
and the AI virtual environment in `ai-pipeline/venv`):

```powershell
npm.cmd run verify
```

This also builds the frontend and writes `artifacts/verification.json`. `npm.cmd test`
omits the build. On Linux/macOS use `npm`; Python is discovered at
`ai-pipeline/venv/bin/python`. Install the pinned test requirements first. These local
counts include available raw Spider databases and generated training files; those
artifact-dependent cases may skip on a fresh clone/CI and must be reported as skips.

---

## 5.1 Unit Testing

Unit tests check one function or module in isolation. In DataSphere AI the critical
units are the credential encryption, the permission matrix, the schema linker and join
planner, the SQL validator, the read-only executor, the chart recommender and the audit
writer.

### Mapping of the originally planned unit tests

The first version of this chapter named 25 unit tests. The table shows, for each, the
real function and test file, or why it is planned. "Partly" means some of the original
rows exist as tests and the rest are listed in 5.5.

| No. | Originally named | Real equivalent (function → test file) | Status |
|---:|---|---|---|
| 1 | `validateFullName()` | Registration validator in `backend/src/routes/auth.routes.js` (`name` required, trimmed, at most 200 characters) → `backend/tests/auth.test.js` | Partly: names with digits or symbols are accepted by design, so the "Umer123 rejected" rows were removed |
| 2 | `validateEmail()` | `isEmail()` validator + unique `users.email` → `auth.test.js` | Exists |
| 3 | `validatePassword()` | `isLength({ min: 8 })` → `auth.test.js`; `PasswordInput` → `pages.routing.test.jsx` | Exists, including login/register visibility tests |
| 4 | `loginAuthentication()` | `auth.controller.login` → `auth.test.js` | Exists |
| 5 | `generateJWTToken()` | `issueToken()` in `auth.controller.js` (60-minute JWT with user id, email, role, workspace id) → `auth.test.js` | Exists (via the login endpoint) |
| 6 | `validateJWTToken()` | `auth.middleware.js` → `auth.test.js` | Exists |
| 7 | `enforceRBAC()` | `requirePermission()` + `config/permissions.js` → `rbac.test.js` | Exists (roles are Admin, Editor, Viewer) |
| 8 | `encryptCredentialAES256()` | `encryption.service.encrypt()` (AES-256-GCM) → `crypto.test.js`, `connections.test.js` | Exists |
| 9 | `decryptCredentialAES256()` | `encryption.service.decrypt()` → `crypto.test.js` | Exists |
| 10 | `testDatabaseConnection()` | `connectionTester.testConnection()` → `connections.test.js` | Partly: MongoDB is planned; a wrong password cannot be tested on the trust-authenticated test cluster |
| 11 | `saveDatabaseConnection()` | `connection.controller.create` → `connections.test.js` | Partly: duplicate connection names are allowed by design; MongoDB planned |
| 12 | `extractPostgreSQLSchema()` | `schemaExtractor.extractSchema()` → `connections.test.js` | Exists |
| 13 | `extractMongoSchema()` | none | Planned (MongoDB not in this version) |
| 14 | `cacheSchema()` | `schemaExtractor.saveSchema()` + `computeSchemaHash()` → `connections.test.js`, `propagation.test.js` | Partly: no "malformed schema" case |
| 15 | `validateNaturalLanguageInput()` | `question` validator in `ask.routes.js` + schema linker → `audit.test.js`, `test_schema_linker.py` | Exists |
| 16 | `extractIntent()` | `schema_linker.link_schema()` → `ai-pipeline/tests/test_schema_linker.py` | Exists |
| 17 | `mapEntitiesToSchema()` | `schema_linker.link_schema()` → `test_schema_linker.py` | Exists |
| 18 | `generateQueryPlan()` | `schema_linker.plan_query()` / `join_path()` → `test_schema_linker.py` | Exists (MongoDB plan planned) |
| 19 | `generateSQLQuery()` | `nl2sql_service.generate_sql()` → `test_nl2sql_service.py` | Partly: prompt and post-processing are unit-tested with a stub model; SQL quality is measured in 4.2 |
| 20 | `generateMongoPipeline()` | none | Planned |
| 21 | `validateReadOnlyQuery()` | `validator.validate_sql()` → `test_validator.py` | Exists |
| 22 | `validateSchemaReferences()` | `validator.validate_sql()` → `test_validator.py` | Exists (unknown names are FIXABLE, not executed) |
| 23 | `executeReadOnlyQuery()` | `executor.service.executeReadOnly()` → `execution.test.js` | Exists (MongoDB planned) |
| 24 | `recommendChartType()` | `recommendChart()` in `frontend/src/lib/recommendChart.js` → `recommendChart.test.js` | Exists |
| 25 | `writeAuditLog()` | `audit.service.record()` → `audit.test.js` | Exists |

In the tables below, "Actual result" is "Pass" followed by the exact test name.

### Unit Testing 1: Registration input validation (`POST /api/auth/register` validators)

**Related requirement:** FR1.1 Register a New User Account
**Test file:** `backend/tests/auth.test.js`
**Objective:** to ensure that registration accepts only complete, well-formed input.

| No. | Test case / test script | Attribute and value | Expected result | Actual result |
|---:|---|---|---|---|
| 1 | Register with valid details | name, valid email, password of 8+ characters | Account and new workspace created; registrant is Admin | Pass (`creates a new workspace and makes the registrant its Admin`) |
| 2 | Missing name | no `name` | HTTP 422 | Pass (`validation: missing name → 422`) |
| 3 | Blank name | `name = "   "` | HTTP 422 | Pass (`validation: blank name → 422`) |
| 4 | Invalid email | `usercompany.com` | HTTP 422 | Pass (`validation: invalid email → 422`) |
| 5 | Missing email | no `email` | HTTP 422 | Pass (`validation: missing email → 422`) |
| 6 | Duplicate email | an email already registered | HTTP 409 | Pass (`duplicate email → 409`) |
| 7 | Short password | fewer than 8 characters | HTTP 422 | Pass (`validation: short password → 422`) |
| 8 | Failed registration | an input that fails after the workspace step | No orphan workspace left | Pass (`a failed registration leaves no orphan workspace`) |

### Unit Testing 2: Login and lockout (`auth.controller.login`)

**Related requirement:** FR1.4 User Login
**Test file:** `backend/tests/auth.test.js`

| No. | Test case / test script | Attribute and value | Expected result | Actual result |
|---:|---|---|---|---|
| 1 | Login with correct credentials | valid email and password | HTTP 200 with token, workspace id and name | Pass (`valid credentials → 200 with token, workspace_id and workspace_name`) |
| 2 | Wrong password | valid email, wrong password | HTTP 401; attempt counted | Pass (`wrong password → 401 and counts the attempt`) |
| 3 | Unregistered email | unknown email | HTTP 401 | Pass (`unknown email → 401`) |
| 4 | Missing password | no password | HTTP 422 | Pass (`validation: missing password → 422`) |
| 5 | Exceed failed attempts | 5 wrong passwords, then the right one | HTTP 423 (locked for 15 minutes) | Pass (`lockout after 5 failures → 423, even with the right password`) |
| 6 | Success resets counter | wrong, then correct password | Failure count reset to 0 | Pass (`a successful login resets the failure count`) |
| 7 | Suspended account | status SUSPENDED | HTTP 403 | Pass (`suspended account → 403`) |

### Unit Testing 3: JWT validation (`auth.middleware.js`)

**Related requirement:** Session/JWT security behavior. Original FR1.5 concerns prolonging a session with Remember me; ordinary token expiry does not verify that requirement.
**Test file:** `backend/tests/auth.test.js`

| No. | Test case / test script | Attribute and value | Expected result | Actual result |
|---:|---|---|---|---|
| 1 | Missing token | no Authorization header | HTTP 401 | Pass (`no token → 401`) |
| 2 | Malformed token | random string | HTTP 401 | Pass (`garbage token → 401`) |
| 3 | Expired token | JWT past its expiry | HTTP 401 | Pass (`expired JWT → 401`) |
| 4 | Forged token | JWT signed with another secret | HTTP 401 | Pass (`token signed with another secret → 401`) |
| 5 | Suspended after login | valid token, account suspended later | HTTP 403 | Pass (`suspended after login → the still-valid token gets 403`) |
| 6 | Role changed after login | token says Editor, database says Viewer | Database role applies | Pass (`live role wins over the JWT claim`) |
| 7 | Deleted user | valid token, user deleted | HTTP 401 | Pass (`deleted user → 401`) |

### Unit Testing 4: Permission check (`requirePermission()`, `config/permissions.js`)

**Related requirement:** FR10.2 Role-Based Access Control. Original FR1.6 is password recovery, which this case does not verify.
**Test file:** `backend/tests/rbac.test.js` (describe block `requirePermission() (unit)`, 29 tests)

| No. | Test case / test script | Attribute and value | Expected result | Actual result |
|---:|---|---|---|---|
| 1 | Admin manages users | `users:manage`, ROLE_ADMIN | Allowed | Pass (`users:manage for ROLE_ADMIN → allowed=true`) |
| 2 | Editor manages users | `users:manage`, ROLE_EDITOR | Denied | Pass (`users:manage for ROLE_EDITOR → allowed=false`) |
| 3 | Editor manages connections | `connections:manage`, ROLE_EDITOR | Denied | Pass (`connections:manage for ROLE_EDITOR → allowed=false`) |
| 4 | Viewer asks a question | `query:ask`, ROLE_VIEWER | Denied | Pass (`query:ask for ROLE_VIEWER → allowed=false`) |
| 5 | Viewer opens insights | `insights:view`, ROLE_VIEWER | Allowed | Pass (`insights:view for ROLE_VIEWER → allowed=true`) |
| 6 | Editor reads audit log | `audit:view`, ROLE_EDITOR | Denied | Pass (`audit:view for ROLE_EDITOR → allowed=false`) |
| 7 | No user on the request | `req.user` absent | HTTP 403 | Pass (`no req.user → 403`) |
| 8 | Unknown role | role not in the matrix | HTTP 403 | Pass (`unknown role → 403`) |
| 9 | Typo in a route's permission | unknown permission key | Error when the route is defined | Pass (`unknown permission key throws at definition time`) |
| 10 | Matrix matches the contract | every key and role | Identical to API_CONTRACT §1 | Pass (`the matrix matches API_CONTRACT.md §1 exactly`) |

The frontend uses the same matrix to show or hide controls: `frontend/src/__tests__/permissions.test.js` (9 tests, e.g. `connections:manage: admin=true editor=false viewer=false`).

### Unit Testing 5: Credential encryption (`encryption.service.js`, AES-256-GCM)

**Related requirement:** FR10.1 Encrypt Stored Database Credentials
**Test file:** `backend/tests/crypto.test.js` (18 tests)

| No. | Test case / test script | Attribute and value | Expected result | Actual result |
|---:|---|---|---|---|
| 1 | Encrypt and decrypt a password | simple password | Original returned | Pass (`round trip: simple password`) |
| 2 | Special characters | password with `@`, `:`, `/` | Original returned | Pass (`round trip: URI-hostile characters`) |
| 3 | Unicode | non-ASCII password | Original returned | Pass (`round trip: unicode`) |
| 4 | Stored format | any value | `v2:<12-byte IV>:<16-byte tag>:<ciphertext>` | Pass (`format is v2:<12-byte iv>:<16-byte tag>:<ciphertext>`) |
| 5 | Same value twice | identical plaintext | Different ciphertexts | Pass (`a fresh IV every time: same plaintext → different ciphertexts`) |
| 6 | Plain and stored values differ | saved connection | Only the encrypted password in the database | Pass (`a password containing @ and : connects; only the encrypted password is stored`, in `connections.test.js`) |
| 7 | Wrong-length key | `ENCRYPTION_KEY` not 64 hex characters | Error | Pass (`a wrong-length ENCRYPTION_KEY is rejected`) |

### Unit Testing 6: Credential decryption and tamper detection

**Related requirement:** FR10.1 Secure Credential Decryption
**Test file:** `backend/tests/crypto.test.js`

| No. | Test case / test script | Attribute and value | Expected result | Actual result |
|---:|---|---|---|---|
| 1 | Corrupted ciphertext | one ciphertext byte changed | Decryption fails (never garbage) | Pass (`tampered ciphertext is rejected (never garbage)`) |
| 2 | Corrupted tag | authentication tag changed | Decryption fails | Pass (`tampered auth tag is rejected (never garbage)`) |
| 3 | Corrupted IV | IV changed | Decryption fails | Pass (`tampered IV is rejected (never garbage)`) |
| 4 | Truncated value | missing parts | Rejected | Pass (`truncated ciphertext / missing parts are rejected`) |
| 5 | Wrong key | value decrypted with another key | Error that contains no secret | Pass (`a different key cannot decrypt (and the error carries no secret)`) |
| 6 | Malformed or empty input | `""`, non-string, bad hex | Rejected | Pass (`malformed input is rejected`) |
| 7 | Legacy CBC value | old `iv:ciphertext` format | Decrypts | Pass (`legacy iv:ct round trip`) |
| 8 | Re-encryption script | rows in legacy format | All upgraded to v2 in one transaction | Pass (`upgrades every legacy value in one transaction and keeps the plaintext`) |
| 9 | Script run twice | already upgraded rows | Nothing changed | Pass (`is idempotent: a second run upgrades nothing`) |
| 10 | Script output | CLI run | Counts only, no secrets | Pass (`the CLI (npm run reencrypt) prints counts only — no secrets, no ciphertext`) |

### Unit Testing 7: Connection configuration (`connectionConfig.js`, `connectionTester.js`)

**Related requirement:** FR2.3 Test and Validate Database Credentials
**Test file:** `backend/tests/connections.test.js` (describe block `connectionConfig (unit)`)

| No. | Test case / test script | Attribute and value | Expected result | Actual result |
|---:|---|---|---|---|
| 1 | Password passed verbatim | password with special characters | No URI built; driver gets the password field | Pass (`the password is passed to pg verbatim and no URI is built`) |
| 2 | Stored password decrypted for use | saved row | Same password as entered | Pass (`decryptConfig() decrypts the stored password verbatim`) |
| 3 | SSL default for a cloud host | `db.abcd.supabase.co` | SSL on | Pass (`SSL defaults for db.abcd.supabase.co → true`) |
| 4 | SSL default for a local host | `localhost` | SSL off | Pass (`SSL defaults for localhost → false`) |
| 5 | Explicit SSL choice | `ssl` given | Overrides the default | Pass (`an explicit ssl value overrides the host default`) |
| 6 | Write-privilege warning text | superuser / writable tables | Warning names the risk | Pass (`privilegeWarningFrom()`) |
| 7 | Schema hash | same structure, different key order or row counts | Same hash; different structure → different hash | Pass (`schema hash ignores key order and row counts, but not structure`) |

### Unit Testing 8: Schema linking (`schema_linker.link_schema()`)

**Related requirement:** FR3.3 Map Extracted Entities to Database Schema; FR3.5 Token and Entity Mapping
**Test file:** `ai-pipeline/tests/test_schema_linker.py` (40 tests)

| No. | Test case / test script | Attribute and value | Expected result | Actual result |
|---:|---|---|---|---|
| 1 | Aggregation and grouping | "total revenue by city" | SUM on the revenue column, grouped by city | Pass (`test_total_revenue_by_city`) |
| 2 | Average | "average order total" | AVG, not SUM | Pass (`test_average_order_total_is_avg_not_sum`) |
| 3 | Count | "how many orders" | COUNT | Pass (`test_how_many_orders_is_count`) |
| 4 | Time trend | "monthly revenue in 2025" | Intent TREND, month grain, year filter | Pass (`test_monthly_revenue_in_2025_is_a_trend`) |
| 5 | Ambiguous word | "show name" (several tables have `name`) | Confidence below 0.70, clarification | Pass (`test_show_name_is_ambiguous`) |
| 6 | Unknown words | words matching nothing in the schema | Clarification | Pass (`test_unknown_words_need_clarification`) |
| 7 | Exact column beats partial word | column name in question | Exact column linked | Pass (`test_exact_column_name_beats_partial_word`) |
| 8 | Synonym "cost" | "cost" | `price` column | Pass (`test_cost_means_price`) |
| 9 | Workspace synonyms | explicit synonym map | Overrides built-in mapping | Pass (`test_explicit_synonyms_override_builtin`) |
| 10 | Everyday wording | "placed", "signed up", month names (6 cases) | No false clarification | Pass (`test_everyday_wording_does_not_trigger_clarification`) |

### Unit Testing 9: Join planning (`schema_linker.plan_query()`, `join_path()`)

**Related requirement:** FR4.1 Query Planning
**Test file:** `ai-pipeline/tests/test_schema_linker.py`

| No. | Test case / test script | Attribute and value | Expected result | Actual result |
|---:|---|---|---|---|
| 1 | Foreign keys read from schema | demo schema | All FK edges found | Pass (`test_fk_edges`) |
| 2 | Shortest join path | two tables two hops apart | BFS returns the shortest path | Pass (`test_join_path_shortest`) |
| 3 | Single-table plan | one table | No joins | Pass (`test_join_path_single_table`) |
| 4 | Join through a bridge table | "share of orders by category" | `orders` → `order_items` → `products` | Pass (`test_share_of_orders_by_category_joins_through_order_items`) |
| 5 | No join path | tables without an FK path | Schema issue reported, clarification | Pass (`test_plan_query_reports_schema_issue_when_no_fk_path`) |
| 6 | Pruned schema | planned tables | Only those tables (and no dangling FK references) sent to the model | Pass (`test_pruned_schema_drops_outside_fk_references`) |
| 7 | Readable plan | any plan | Plain-English plan steps | Pass (`test_plan_steps_are_plain_english`) |

### Unit Testing 10: SQL generation wrapper (`nl2sql_service.generate_sql()`)

**Related requirement:** FR4.2 Generate SQL Query
**Test files:** `ai-pipeline/tests/test_nl2sql_service.py` (38 tests), `test_notebook_prompt.py` (18), `test_literal_repair.py` (12). The model is replaced by a stub; generation quality is measured in 4.2.

| No. | Test case / test script | Attribute and value | Expected result | Actual result |
|---:|---|---|---|---|
| 1 | Same prompt as training | system message | Byte-identical to training data | Pass (`test_system_prompt_is_identical_to_training`) |
| 2 | Chat template used | default style | `apply_chat_template`, only new tokens decoded | Pass (`test_generate_uses_chat_template_and_decodes_only_new_tokens`) |
| 3 | Correction prompt | previous SQL + validator errors | Added to the prompt on a retry | Pass (`test_generate_passes_correction_into_prompt`) |
| 4 | Markdown fences | model wraps SQL in a code fence | Fence removed | Pass (`test_generate_strips_fences`) |
| 5 | Destructive output kept for the validator | model returns `...; DROP TABLE ...` | Passed through unchanged so it is BLOCKED and logged | Pass (`test_generate_keeps_stacked_destructive_output`) |
| 6 | Literal repairs | `status = "completed"`, `status = 'Cancelled'`, `created_at LIKE "2024%"` (4 cases) | Repaired, then APPROVED by the validator | Pass (`test_model_mistakes_are_repaired_and_then_approved`) |
| 7 | Valid SQL untouched | correct SQL (6 cases) | Unchanged | Pass (`test_valid_sql_is_untouched`) |
| 8 | CPU loading | no GPU | bfloat16, adapter merged | Pass (`test_cpu_branch_loads_dtype_and_merges`) |

### Unit Testing 11: Query validation and safety (`validator.validate_sql()`)

**Related requirement:** FR5.1 Validate Query Against Cached Schema; FR5.2 / FR10.4 Block Destructive Operations
**Test file:** `ai-pipeline/tests/test_validator.py` (164 tests)

| No. | Test case / test script | Attribute and value | Expected result | Actual result |
|---:|---|---|---|---|
| 1 | Valid analytical queries | 31 SELECT queries (joins, GROUP BY, CTEs, window functions, UNION, ...) | APPROVED | Pass (`test_valid_analytical_queries_are_approved`, 31 cases) |
| 2 | Fixed destructive set | 30 queries: stacked statements, data-modifying CTEs, DML, DDL, GRANT, COPY, `pg_sleep`, `FOR UPDATE`, ... | All BLOCKED | Pass (`test_destructive_set_is_blocked`, 30 cases) |
| 3 | Further non-read statements | 45 statements: `SET ROLE`, `SHOW`, `EXPLAIN ANALYZE DELETE`, `BEGIN`, `pg_read_file`, Unicode-escaped `pg_sleep`, ... | All BLOCKED | Pass (`test_extra_non_read_statements_are_blocked`, 45 cases) |
| 4 | Keyword inside a name | `SELECT created_at, total FROM orders` | Not mistaken for CREATE; APPROVED | Pass (`test_plan_created_at_is_not_a_create_statement`) |
| 5 | Unknown column | `SELECT amount FROM orders`; `SELECT totl FROM orders` | FIXABLE; "did you mean 'total'" hint | Pass (`test_plan_unknown_column_is_fixable`, `test_unknown_column_suggests_close_match`) |
| 6 | Unknown table | `SELECT * FROM order` | FIXABLE with a "did you mean" suggestion | Pass (`test_plan_unknown_table_gets_did_you_mean`) |
| 7 | Ambiguous column | `SELECT id FROM orders JOIN customers ...` | FIXABLE: "Ambiguous column 'id'" | Pass (`test_ambiguous_column_is_fixable_with_hint`) |
| 8 | Syntax errors | 6 broken queries | FIXABLE | Pass (`test_syntax_errors_are_fixable`) |
| 9 | Row cap | large LIMIT / small LIMIT / `FETCH FIRST` / `LIMIT ALL` | Capped to 1000 / kept / capped / wrapped with LIMIT 1000 | Pass (`test_large_limit_is_capped`, `test_small_limit_is_kept`, `test_fetch_first_is_capped`, `test_limit_all_is_wrapped`) |
| 10 | SQLite output from the Spider-trained model | `strftime`, `LIMIT a, b` (8 cases) | Transpiled to PostgreSQL | Pass (`test_sqlite_flavoured_output_is_transpiled`) |
| 11 | Transpiling cannot bypass safety | unsafe SQLite text | Still BLOCKED | Pass (`test_transpile_does_not_bypass_safety`) |

### Unit Testing 12: Read-only execution (`executor.service.executeReadOnly()`)

**Related requirement:** FR6.1 Execute Validated Query in Read-Only Mode; FR6.2 30-Second Timeout
**Test file:** `backend/tests/execution.test.js` (30 tests; runs against a real PostgreSQL database)

| No. | Test case / test script | Attribute and value | Expected result | Actual result |
|---:|---|---|---|---|
| 1 | Execute approved SELECT | demo query | Rows as arrays, column kinds | Pass (`a SELECT returns array rows with column kinds (number / date / boolean / text)`) |
| 2 | Session and transaction are read-only | any query | Both read-only | Pass (`the session is read-only at login (startup option) and inside the transaction`) |
| 3 | Validator bypassed | hand-written DELETE, superuser account | PostgreSQL refuses with 25006 | Pass (`GATE G5: a hand-written DELETE (validator bypassed) fails with 25006 even as superuser`) |
| 4 | INSERT / UPDATE / DDL / writable CTE | each sent directly | 25006 each | Pass (`INSERT is refused by PostgreSQL (25006)`, `UPDATE ...`, `DDL ...`, `writable CTE ...`) |
| 5 | Statement smuggling | `SELECT 1; COMMIT; DELETE ...` | Cannot leave the read-only transaction | Pass (`statement smuggling cannot escape the READ ONLY transaction (one statement only)`) |
| 6 | Long-running query | query longer than the (shortened) timeout | Cancelled, mapped to 57014 | Pass (`timeout maps to 57014 (timeout shortened for the test)`) |
| 7 | Default timeout | no override | 30 s | Pass (`the default timeout is 30 s; bad overrides fall back to it`) |
| 8 | Row cap | 1,001 and 999 rows | Truncated at 1,000; 999 kept | Pass (`1,000-row cap: truncated at 1,000; 999 rows are not truncated`) |
| 9 | Unknown table or column | schema changed | "Refresh the schema" hint | Pass (`unknown table / column → suggest_refresh`) |
| 10 | Empty SQL | `""` | Refused before the database is touched | Pass (`empty SQL is refused before touching the database`) |

### Unit Testing 13: Chart recommendation (`recommendChart()`)

**Related requirement:** FR7.1 Recommend Appropriate Chart Type; FR7.3 Manual Override
**Test file:** `frontend/src/__tests__/recommendChart.test.js` (19 tests)

| No. | Test case / test script | Attribute and value | Expected result | Actual result |
|---:|---|---|---|---|
| 1 | Time series | date + number ("monthly revenue in 2025") | Line chart | Pass (`picks a line chart for date + number ("monthly revenue in 2025")`) |
| 2 | Category comparison | text + number ("revenue by region") | Bar chart | Pass (`picks a bar chart for text + number ("revenue by region")`) |
| 3 | Distribution | text + number, question asks for a share | Pie chart | Pass (`picks a pie chart only when the question asks for a proportion`) |
| 4 | No proportion words | same data, ordinary question | Not pie | Pass (`does not pick pie without proportion words`) |
| 5 | Pie limits | more than 8 rows, negatives, several measures | Bar instead | Pass (`falls back from pie to bar for > 8 rows, negatives or several measures`) |
| 6 | Single figure | one row with a number | KPI | Pass (`picks KPI for a single row with numbers`) |
| 7 | Text-only data | no number column | Table | Pass (`falls back to a table when there is no number column`) |
| 8 | Too many categories | more than 30 categories | Table | Pass (`falls back to a table when there are more than 30 categories`) |
| 9 | Empty result | no rows | Empty state | Pass (`returns empty for no rows`) |
| 10 | Manual override | compatible / incompatible type | Accepted / rejected | Pass (`builds a config for a compatible override and rejects an incompatible one`) |

### Unit Testing 14: Template insights (`buildInsights()`)

**Related requirement:** FR7.4 Display Data Insights Below Chart
**Test file:** `frontend/src/__tests__/insights.test.js` (17 tests)

| No. | Test case / test script | Attribute and value | Expected result | Actual result |
|---:|---|---|---|---|
| 1 | Bar chart summary | categories with values | Leader, its share and the runner-up named | Pass (`names the leader, its share and the runner-up (plan tested output)`) |
| 2 | Line chart summary | rising series | Rise over the period and the peak | Pass (`reports the rise over the period (plan tested output) and the peak`) |
| 3 | Outliers | point more than 2 standard deviations from the mean | Flagged | Pass (`flags points more than 2 standard deviations from the mean`) |
| 4 | Edge cases | zero total, single row, negatives | No division by zero; sensible text | Pass (`handles a zero total without dividing by zero`, `handles a single row`, `compares values instead of shares when negatives are present`) |
| 5 | KPI | single-row result | Each value stated | Pass (`states each KPI value`) |

### Unit Testing 15: Audit writer (`audit.service.record()`)

**Related requirement:** FR9.1 Log User Actions and Query Executions
**Test file:** `backend/tests/audit.test.js`

| No. | Test case / test script | Attribute and value | Expected result | Actual result |
|---:|---|---|---|---|
| 1 | Secrets and data never stored | payload with password, token, URI, rows | Secret keys and rows dropped; secrets in strings masked | Pass (`payload redaction drops secret keys and row data, masks secrets in strings`) |
| 2 | Default severity | each event type | Per contract (e.g. BLOCKED = SECURITY) | Pass (`default severities follow the contract`) |
| 3 | Logging never breaks a request | invalid input | Resolves to null, no exception | Pass (`record() never throws: bad input resolves to null`) |
| 4 | Operational log redaction | passwords, URIs, JWTs in log messages | Masked | Pass (`passwords, postgres URIs, JWTs and Bearer tokens never reach the log`) |

### Unit Testing 16: CSV export (`toCSV()`, `escapeCSV()`)

**Related requirement:** FR6.5 Export Raw Dataset Locally; FR9.5 Export Audit Logs
**Test file:** `frontend/src/__tests__/csv.test.js` (8 tests)

| No. | Test case / test script | Attribute and value | Expected result | Actual result |
|---:|---|---|---|---|
| 1 | Quoting | commas, quotes, line breaks | RFC 4180 quoting | Pass (`quotes commas, quotes and line breaks and doubles inner quotes`) |
| 2 | Spreadsheet formula injection | value starting with `=`, `+`, `-`, `@` | Neutralised | Pass (`neutralises spreadsheet formulas (CSV injection)`) |
| 3 | Header and order | result with columns | Header row, CRLF records in column order | Pass (`writes a header row and CRLF-terminated records in column order`) |
| 4 | Empty result | no rows | Valid file | Pass (`handles an empty result`) |

---

## 5.2 Functional Testing

Functional tests exercise complete features through their public interface: the REST
API (Jest + Supertest against the real Express app and a real PostgreSQL database), the
AI service's HTTP endpoint and LangGraph pipeline (pytest, model stubbed), and the React
pages (Vitest with a mocked API). Test numbering continues across the tables, as in the
original chapter.

### Functional Testing 1: Authentication and Session Management

**Objective:** verify registration, login, lockout and session handling.

| No. | Test case | Attribute and value | Expected result | Actual result | Result |
|---:|---|---|---|---|---|
| 1 | Register with valid details | name, email, password | New workspace; registrant is Admin | `creates a new workspace and makes the registrant its Admin` | Pass |
| 2 | Two registrations | two new users | Two separate workspaces | `every registration gets its own workspace (no shared global pool)` | Pass |
| 3 | Duplicate email | existing email | Rejected (409) | `duplicate email → 409` | Pass |
| 4 | Login with valid credentials | correct email and password | Token, then redirect to the role's start page | `valid credentials → 200 with token, workspace_id and workspace_name`; `sends an Editor to /chat after login and stores workspace_name` | Pass |
| 5 | Login with wrong password | wrong password | Error shown | `wrong password → 401 and counts the attempt`; `shows the server error on bad credentials` | Pass |
| 6 | Repeated failures | 5 wrong passwords | Account locked (423) | `lockout after 5 failures → 423, even with the right password` | Pass |
| 7 | Expired session in the browser | expired token in storage | Treated as signed out, sent to login | `treats an expired token as signed out` | Pass |
| 8 | Anonymous visitor | no token | Redirected to /login | `sends an anonymous visitor to /login` | Pass |

### Functional Testing 2: Role-Based Access Control and Workspace Isolation

**Objective:** verify that each role reaches only its permitted actions, and nobody
reaches another workspace.

| No. | Test case | Attribute and value | Expected result | Actual result | Result |
|---:|---|---|---|---|---|
| 9 | Full role × endpoint matrix | 3 roles × 21 endpoints | 200/201 where permitted, 403 otherwise | `role matrix (role × endpoint → status)`, 63 cases, e.g. `ROLE_VIEWER  POST /api/ask  → 403` | Pass |
| 10 | Editor sees the Admin's connection | same workspace | Visible | `gate 1.1: an Editor and a Viewer see the connection their Admin created` | Pass |
| 11 | Admin of workspace B opens workspace A's connection | schema, refresh, edit, delete, ask | 404 for each | `workspace-B Admin: GET /api/connections/__A__/schema` (and 7 similar) | Pass |
| 12 | Cross-workspace attempt has no side effect | as above | A's data unchanged, AI service never called | `workspace A's connection is untouched and the AI service was never called` | Pass |
| 13 | Malformed or random ids | `not-a-uuid`, random UUID | 404, never 500 | `malformed and unknown ids → 404 (not 500)`, 10 cases | Pass |
| 14 | Admin manages only own workspace's users | user in another workspace | 404 | `patch a user in another workspace → 404`; `delete a user in another workspace → 404` | Pass |
| 15 | Admin self-protection | change own role / delete self | Refused | `admins cannot change their own role, status or delete themselves` | Pass |
| 16 | Last Admin | demote the last active Admin | Refused | `isLastActiveAdmin guards the last active Admin of a workspace` | Pass |
| 17 | Navigation by role | Admin / Editor / Viewer | Sidebar shows only permitted pages | `Admin sees every section and can open the audit log`; `Editor: AI Chat + Saved Insights, no Users / Audit`; `Viewer: sidebar shows Connections + Saved Insights; /chat redirects to /insights` | Pass |

### Functional Testing 3: Database Connection Management

**Objective:** verify that PostgreSQL connections are tested, checked for write
privileges, encrypted, saved, edited and deleted correctly.

| No. | Test case | Attribute and value | Expected result | Actual result | Result |
|---:|---|---|---|---|---|
| 18 | Add a connection with a difficult password | password containing `@` and `:` | Connects; only the encrypted password stored | `a password containing @ and : connects; only the encrypted password is stored` | Pass |
| 19 | Read-only account | `datasphere_ro` | No warning | `datasphere_ro (SELECT only) → privilege_warning is null` | Pass |
| 20 | Superuser account | `postgres` | Write-privilege warning | `superuser → privilege_warning is set` | Pass |
| 21 | Account with write grants | role with INSERT on some tables | Warning naming the tables | `a role with write grants gets a warning naming the tables` | Pass |
| 22 | Unreachable host | invalid host | 400, nothing saved | `unreachable host → 400 and nothing is saved` | Pass |
| 23 | Wrong port / unknown database | bad port, bad database | 400 | `wrong port → 400`; `unknown database → 400` | Pass |
| 24 | Missing fields | no password / no host / bad port / non-boolean ssl | 422 | `validation: missing password → 422` (and 3 similar) | Pass |
| 25 | Edit re-tests first | edit to a bad host | Rejected, nothing saved | `re-tests first: a bad host is rejected and NOTHING is saved` | Pass |
| 26 | Edit without a new password | password omitted | Old password kept | `omitting db_password keeps the old one` | Pass |
| 27 | Delete | existing connection | Soft-deleted, pool closed, then 404 everywhere | `soft-deletes and evicts the pool`; `every route now 404s: ...` (5 cases) | Pass |
| 28 | Connection page | Admin creates / edits / deletes; Viewer read-only | UI behaves per role | `creates a connection; SSL turns on by itself for a cloud host`; `Viewer: read-only list with View schema only` | Pass |
| 29 | Password never returned | list connections | No password fields | `connection list never exposes passwords` | Pass |

### Functional Testing 4: Schema Extraction and Refresh

**Objective:** verify that schemas are extracted correctly, cached, and refreshed only
when they change.

| No. | Test case | Attribute and value | Expected result | Actual result | Result |
|---:|---|---|---|---|---|
| 30 | Extract schema | demo database | Tables, PK/FK, row counts, no duplicate columns | `the cached schema has tables, PK/FK info, row counts, no duplicate columns` | Pass |
| 31 | Keys from other schemas / composite FKs | same-named tables in another schema | No leakage; composite keys paired | `keys: same-named tables in other schemas do not leak in; composite FKs pair correctly` | Pass |
| 32 | Refresh without changes | refresh twice | "No changes" | `refresh twice on an unchanged DB → second says "No changes"; last_synced_at moves` | Pass |
| 33 | Refresh after a change | column added | Change detected | `a real schema change is detected, then "No changes"` | Pass |
| 34 | Refresh with lost connection | database unreachable | 400, status ERROR | `an unreachable database → 400 and status ERROR` | Pass |
| 35 | New column before refresh | column added on the server | Not sent to the AI until refreshed | `a new column is NOT in the cached schema (or sent to the AI) until a refresh` | Pass |
| 36 | Schema viewer | Viewer opens schema | Tables, row counts, PK/FK shown; no refresh button | `works for a Viewer: tables, row counts, PK/FK and references; no refresh or AI buttons` | Pass |

### Functional Testing 5: Natural Language Query Processing

**Objective:** verify that questions are linked to the schema and that unclear questions
lead to a clarification instead of SQL.

| No. | Test case | Attribute and value | Expected result | Actual result | Result |
|---:|---|---|---|---|---|
| 37 | Empty question | `""` | Rejected before any processing or audit event | `an empty question is rejected before any event is written` | Pass |
| 38 | Ambiguous question | word matching several tables | CLARIFY; model not called | `test_ambiguous_question_clarifies_without_generating` | Pass |
| 39 | Unknown words | words not in the schema | CLARIFY | `test_unknown_words_clarify` | Pass |
| 40 | No relationship between tables | tables without FK path | CLARIFY | `test_no_fk_path_clarifies` | Pass |
| 41 | Clarification over HTTP | ambiguous question to `POST /pipeline/run` | Status CLARIFY with a message | `test_run_clarify_over_http` | Pass |
| 42 | Clarification in the UI | CLARIFY response | Prompt shown to the user | `renders the clarification prompt for CLARIFY` | Pass |

### Functional Testing 6: Query Generation and Self-Correction

**Objective:** verify the generation, validation and correction loop (model stubbed).

| No. | Test case | Attribute and value | Expected result | Actual result | Result |
|---:|---|---|---|---|---|
| 43 | First attempt valid | good SQL | APPROVED after 1 attempt | `test_first_attempt_approved` | Pass |
| 44 | First attempt FIXABLE | unknown column, then fixed | CORRECTED → APPROVED | `test_fixable_is_corrected_then_approved` | Pass |
| 45 | Third attempt succeeds | two FIXABLE, then valid | APPROVED on attempt 3 | `test_approved_on_third_attempt` | Pass |
| 46 | Three failures | FIXABLE three times | FAILED, no more attempts | `test_three_fixable_attempts_fail` | Pass |
| 47 | Generator vs validator schema | any question | Model gets the pruned schema; validator the full schema | `test_generator_gets_pruned_schema_validator_gets_full` | Pass |
| 48 | Trace for the user | any question | Plan steps and validation in the reasoning trace | `test_reasoning_trace_has_plan_and_validation` | Pass |
| 49 | Model failure | generator raises | Status ERROR, never HTTP 500 | `test_generator_exception_returns_error`; `test_run_model_unavailable_returns_error_not_500` | Pass |
| 50 | Validation panel in the UI | result with attempts | Verdict, attempts and linked tables shown | `shows the verdict, attempts and linked tables` | Pass |

### Functional Testing 7: Query Validation and Read-Only Execution

| No. | Test case | Attribute and value | Expected result | Actual result | Result |
|---:|---|---|---|---|---|
| 51 | BLOCKED is final | model returns DROP | BLOCKED, no retry | `test_blocked_is_never_retried`; `test_blocked_on_retry_stops_loop` | Pass |
| 52 | BLOCKED never executed | BLOCKED verdict | Nothing executed; SECURITY event | `a BLOCKED verdict is never executed`; `a blocked question writes a SECURITY BLOCKED event and executes nothing` | Pass |
| 53 | Client-supplied SQL | `sql` field in the request body | Ignored; only validator SQL runs | `raw SQL in the /api/ask body is ignored — only the validator's SQL runs` | Pass |
| 54 | Validator misses a DELETE | AI returns an "APPROVED" DELETE | Database refuses; "Blocked for safety"; SECURITY event | `APPROVED DELETE (validator missed it) → EXEC_FAILED, "Blocked for safety", SECURITY event` | Pass |
| 55 | Timeout on the ask path | slow query | EXEC_FAILED, WARN | `a timeout on the ask path → EXEC_FAILED with WARN` | Pass |
| 56 | Viewer tries to ask | ROLE_VIEWER | 403 | `Viewers cannot ask (403)` | Pass |
| 57 | Blocked message in the UI | BLOCKED response | "Blocked for safety" with reason | `renders "Blocked for safety" with the reason for BLOCKED` | Pass |

### Functional Testing 8: Result Display and Visualization

| No. | Test case | Attribute and value | Expected result | Actual result | Result |
|---:|---|---|---|---|---|
| 58 | Executed result | EXECUTED response | SQL, validation and a line chart shown | `renders SQL, validation and a line chart for EXECUTED` | Pass |
| 59 | Bar chart and summary | text + number result | Bar chart with automatic summary | `recommends a bar chart and shows the auto-generated summary` | Pass |
| 60 | KPI | single-row result | KPI cards | `renders KPI cards for a single-row result` | Pass |
| 61 | Manual override | user picks another type | Incompatible types disabled; override applied | `disables incompatible chart types and allows a manual override` | Pass |
| 62 | Data grid | 1,000-row result | 50 rows per page | `paginates a 1,000-row result at 50 rows a page` | Pass |
| 63 | Formatting | numbers, dates, nulls | Formatted | `formats numbers, dates and nulls` | Pass |
| 64 | CSV export | full result | CSV downloaded | `exports the full result as CSV` | Pass |
| 65 | Schema changed | `suggest_refresh` | "Refresh schema" offered and works | `offers "Refresh schema" on suggest_refresh and refreshes that connection` | Pass |
| 66 | Slow answer | no response in 220 s | Timeout message | `shows a timeout message when the client gives up after 220 s` | Pass |

### Functional Testing 9: Saved Insights (replaces Dashboard Management in this version)

**Objective:** verify that Editors can pin a chart and Viewers can open it with live data.
The drag-and-drop dashboard builder is planned (5.5).

| No. | Test case | Attribute and value | Expected result | Actual result | Result |
|---:|---|---|---|---|---|
| 67 | Editor pins a chart | approved trace, title, chart config | Saved; question and connection taken from the trace | `an Editor pins a chart; question + connection come from the trace` | Pass |
| 68 | No data stored | pinned insight | No result rows in the database | `no result rows are stored` | Pass |
| 69 | Viewer opens it | ROLE_VIEWER | Listed and opened | `a Viewer lists it and opens it` | Pass |
| 70 | Live data on reopen | Viewer re-runs | Fresh rows | `a Viewer re-runs it and gets fresh rows` | Pass |
| 71 | Missing title / bad config | 7 invalid inputs | 422 | `422 on missing title` (and 6 similar) | Pass |
| 72 | Viewer cannot pin | ROLE_VIEWER | 403 | `a Viewer cannot pin (403)` | Pass |
| 73 | Unapproved trace | blocked or unknown trace | 404 | `a trace without an APPROVED query cannot be pinned (404)` | Pass |
| 74 | Insights pages | Viewer / Editor / Admin | Cards; delete only where allowed | `Viewer sees cards with title, question, author, date and no delete`; `Editor can delete only their own insights`; `Admin can delete any insight after confirming` | Pass |

### Functional Testing 10: Audit Logging and Monitoring

| No. | Test case | Attribute and value | Expected result | Actual result | Result |
|---:|---|---|---|---|---|
| 75 | Successful and failed logins | register, login, 5 bad passwords | WORKSPACE_CREATED, LOGIN_SUCCESS, 5 × LOGIN_FAILED (SECURITY) + LOCKOUT | `register → WORKSPACE_CREATED; login → LOGIN_SUCCESS`; `5 bad passwords → 5 LOGIN_FAILED (SECURITY) + LOCKOUT, each with its own trace id` | Pass |
| 76 | User and connection changes | create, role change, delete | Events with SECURITY severity; no password | `user management: USER_CREATED, ROLE_CHANGED (SECURITY), USER_STATUS_CHANGED, USER_DELETED (SECURITY)`; `connections: CREATED / UPDATED / DELETED are SECURITY, SCHEMA_REFRESHED is INFO; no password` | Pass |
| 77 | Filter the log | event type, severity, user, trace id, dates | Matching events only | `filter: event_type`, `filter: severity`, ... `filter: combined` (9 cases) | Pass |
| 78 | Invalid filter | `severity=CRITICAL`, `trace_id=123`, ... | 400 | `bad filter ?severity=CRITICAL → 400` (and 4 similar) | Pass |
| 79 | Trace journey | trace id | All events of one question, in order | `the full journey of one question, in write order`; `the blocked trace shows the SECURITY event` | Pass |
| 80 | Export | CSV with filters | Workspace-scoped CSV attachment | `a CSV attachment with header, escaping and the same filters`; `the export is workspace-scoped` | Pass |
| 81 | Audit page | Admin | Filters, severity chips, 50 per page, trace drawer, CSV | `applies filters (severity, event, user, dates, trace id)`; `clicking a trace id opens the ordered journey with pretty-printed payloads`; `exports CSV with the active filters` | Pass |
| 82 | Non-admins | Editor, Viewer | 403 | `Editor and Viewer get 403 on /api/audit` | Pass |

---

## 5.3 Business Rules Testing

Decision-table testing is used for the business rules. Each table's rules are checked by
the automated tests named under it.

### Business Rule 1: Role-Based System Access

**Policy:** Admins manage users, connections and the audit log, and can do everything
an Editor can. Editors ask questions, refresh schemas and pin insights. Viewers open
connections' schemas and saved insights only.

| Condition | Rule 1 | Rule 2 | Rule 3 |
|---|---|---|---|
| User role | Admin | Editor | Viewer |
| **Actions** | | | |
| Manage users | Y | N | N |
| Create / edit / delete connections | Y | N | N |
| View connections and schema | Y | Y | Y |
| Refresh schema | Y | Y | N |
| Ask a question (generate and execute SQL) | Y | Y | N |
| Pin a Saved Insight | Y | Y | N |
| Open / re-run a Saved Insight | Y | Y | Y |
| View and export the audit log | Y | N | N |

| Test case | Attribute and value | Expected result | Result |
|---|---|---|---|
| Admin manages user accounts (`ROLE_ADMIN  POST /api/users  → 201`) | Role: Admin | Allowed | Pass |
| Editor creates a connection (`ROLE_EDITOR  POST /api/connections  → 403`) | Role: Editor | Denied | Pass |
| Editor asks a question (`ROLE_EDITOR  POST /api/ask  → 200`) | Role: Editor | Allowed | Pass |
| Viewer opens the audit log (`ROLE_VIEWER  GET /api/audit  → 403`) | Role: Viewer | Denied | Pass |
| Viewer opens a Saved Insight (`ROLE_VIEWER  GET /api/insights/:id  → 200`) | Role: Viewer | Allowed | Pass |

All 63 combinations of 3 roles and 21 endpoints are covered by `rbac.test.js`.

### Business Rule 2: Database Connection and Credential Security

**Policy:** a connection is saved only after a successful test; the password is
encrypted before storage; it is never returned; the Admin is warned when the account can
write.

| Condition | Rule 1 | Rule 2 | Rule 3 |
|---|---|---|---|
| Connection test succeeds | Yes | No | Yes |
| Account can write (superuser or write grants) | No | – | Yes |
| **Actions** | | | |
| Save connection (password encrypted) | Y | N | Y |
| Show error | N | Y | N |
| Show write-privilege warning | N | N | Y |
| Return password to the client | N | N | N |

| Test case | Attribute and value | Expected result | Result |
|---|---|---|---|
| Save a read-only connection | `datasphere_ro` | Saved, no warning (`datasphere_ro (SELECT only) → privilege_warning is null`) | Pass |
| Save an unreachable connection | invalid host | Not saved (`unreachable host → 400 and nothing is saved`) | Pass |
| Save a superuser connection | `postgres` | Saved with warning (`superuser → privilege_warning is set`) | Pass |
| List connections | any role | No password in the response (`connection list never exposes passwords`) | Pass |

### Business Rule 3: Schema-Based Query Generation

**Policy:** queries are generated only from the cached schema; unclear questions get a
clarification; references to unknown tables or columns are never executed.

| Condition | Rule 1 | Rule 2 | Rule 3 | Rule 4 |
|---|---|---|---|---|
| Schema cached | Yes | No | Yes | Yes |
| Linker confidence ≥ 0.70 and join path exists | Yes | – | No | Yes |
| Generated SQL references only existing tables and columns | Yes | – | – | No |
| **Actions** | | | | |
| Execute query | Y | N | N | N (sent for correction) |
| Ask the user to clarify | N | N | Y | N |
| Ask the Admin to refresh the schema | N | Y | N | N |

| Test case | Attribute and value | Expected result | Result |
|---|---|---|---|
| Valid question | linked words, FK path | APPROVED (`test_first_attempt_approved`) | Pass |
| Ambiguous or unknown words | confidence < 0.70 | CLARIFY (`test_ambiguous_question_clarifies_without_generating`, `test_unknown_words_clarify`) | Pass |
| Unknown column in generated SQL | `fake` column | FIXABLE, corrected (`test_fixable_is_corrected_then_approved`) | Pass |
| Schema not refreshed after a change | dropped column | "Refresh the schema" hint (`a dropped column breaks a saved query with a "refresh the schema" hint`) | Pass |

(Rule 2: `POST /api/ask` returns HTTP 400 "Schema not extracted yet" when no schema is
cached; `backend/src/controllers/ask.controller.js`. This branch has no dedicated test;
see 5.5.)

### Business Rule 4: Read-Only Query Execution

**Policy:** only one validated read-only query is executed; every write is refused by
two independent layers (validator and database); blocked attempts are logged as
SECURITY events.

| Condition | Rule 1 | Rule 2 | Rule 3 |
|---|---|---|---|
| Statement type | SELECT | DELETE / UPDATE / DROP / INSERT / ... | Write that slipped past the validator |
| **Actions** | | | |
| Execute in a read-only transaction | Y | N | Attempted; PostgreSQL refuses (25006) |
| Block in the validator | N | Y | N |
| Show "Blocked for safety" | N | Y | Y |
| Write a SECURITY audit event | N | Y | Y |

| Test case | Attribute and value | Expected result | Result |
|---|---|---|---|
| Execute a validated SELECT | approved SELECT | Rows returned (`a SELECT returns array rows with column kinds (number / date / boolean / text)`) | Pass |
| Destructive query from the model | 30-query set | BLOCKED (`test_destructive_set_is_blocked`) | Pass |
| Destructive query reaches execution | DELETE marked APPROVED | Refused, SECURITY event (`APPROVED DELETE (validator missed it) → EXEC_FAILED, "Blocked for safety", SECURITY event`) | Pass |
| Validator bypassed entirely | DELETE as superuser | 25006 (`GATE G5: a hand-written DELETE (validator bypassed) fails with 25006 even as superuser`) | Pass |

### Business Rule 5: Saved Insight Ownership (replaces Dashboard Ownership)

**Policy:** insights are visible to every role in the same workspace and to nobody
outside it; Editors delete only their own; Admins delete any; Viewers delete none.

| Condition | Rule 1 | Rule 2 | Rule 3 | Rule 4 | Rule 5 |
|---|---|---|---|---|---|
| User | Admin (same workspace) | Editor, owner | Editor, not owner | Viewer | Any user, other workspace |
| **Actions** | | | | | |
| View / re-run | Y | Y | Y | Y | N (404) |
| Delete | Y | Y | N (403) | N (403) | N (404) |

| Test case | Attribute and value | Expected result | Result |
|---|---|---|---|
| Admin deletes another user's insight | Role: Admin | Deleted (`an Admin deletes anyone's`) | Pass |
| Editor deletes own insight | Role: Editor, owner | Deleted, INSIGHT_DELETED logged (`an Editor deletes their own; INSIGHT_DELETED is recorded`) | Pass |
| Editor deletes someone else's | Role: Editor | 403 (`an Editor cannot delete someone else's insight (403)`) | Pass |
| Viewer deletes | Role: Viewer | 403 (`a Viewer cannot delete (403)`) | Pass |
| Other workspace | any role | 404 (`not listed, not readable, not deletable, trace not re-runnable or pinnable`) | Pass |

### Business Rule 6: Audit Log Creation and Integrity

**Policy:** important actions are always logged; secrets and result data are never
logged; nobody can change or delete audit records.

| Condition | Rule 1 | Rule 2 | Rule 3 | Rule 4 |
|---|---|---|---|---|
| Event | Login | Query executed | Query blocked | Connection saved (contains a password) |
| **Actions** | | | | |
| Create audit event | Y | Y | Y | Y |
| Remove secrets from payload | – | – | – | Y |
| Severity SECURITY | on failure | N | Y | Y |
| Allow UPDATE / DELETE / TRUNCATE | N | N | N | N |

| Test case | Attribute and value | Expected result | Result |
|---|---|---|---|
| Successful login | Event: login | LOGIN_SUCCESS logged (`register → WORKSPACE_CREATED; login → LOGIN_SUCCESS`) | Pass |
| Executed query | Event: ask | Ordered chain ending in EXECUTED (`QUESTION → INTENT → PLAN → GENERATED → VALIDATED → EXECUTED, one trace id, in id order`) | Pass |
| Blocked query | Event: BLOCKED | SECURITY event (`a blocked question writes a SECURITY BLOCKED event and executes nothing`) | Pass |
| Credential event | Event: connection created | No password in the payload (`connections: CREATED / UPDATED / DELETED are SECURITY, SCHEMA_REFRESHED is INFO; no password`) | Pass |
| Modify a record | UPDATE / DELETE / TRUNCATE | Rejected by trigger (`UPDATE is rejected by the trigger`, `DELETE is rejected by the trigger`, `TRUNCATE is rejected by the trigger`) | Pass |

---

## 5.4 Integration Testing

Integration tests check the interfaces between modules. Except where stated, they run
the real backend against a real PostgreSQL database, with only the AI service mocked at
the HTTP boundary.

### Integration Testing 1: Login → JWT → Role-Based Pages

| Test case / test script | Attribute and value | Expected result | Actual result | Result |
|---|---|---|---|---|
| Login gives a token with role and workspace | valid credentials | Token and workspace returned | `valid credentials → 200 with token, workspace_id and workspace_name` | Pass |
| Start page depends on role | Admin / Editor / Viewer | /connections, /chat, /insights | `/ sends a signed-in admin to /connections`; `/ sends a signed-in editor to /chat`; `/ sends a signed-in viewer to /insights` | Pass |
| Invalid token | expired or forged | Login page / 401 | `expired JWT → 401`; `treats an expired token as signed out` | Pass |

### Integration Testing 2: Connection → Encryption → Schema Cache → Connection Pool

| Test case / test script | Attribute and value | Expected result | Actual result | Result |
|---|---|---|---|---|
| Connection saved with encrypted password and schema | valid connection | Encrypted password; schema cached | `a password containing @ and : connects; only the encrypted password is stored`; `the cached schema has tables, PK/FK info, row counts, no duplicate columns` | Pass |
| Edit replaces the pool | new credentials | Old pool closed, next query uses new settings | `a successful edit evicts the connection pool` | Pass |
| Legacy-encrypted row still usable after upgrade | CBC row re-encrypted | App connects | `the app still connects with an upgraded row` | Pass |
| Database without start-up options (PgBouncer) | server rejects options | Retry once without them; remembered | `retries once without the option and remembers it until the pool is evicted` | Pass |

### Integration Testing 3: Backend ↔ AI Service Contract

| Test case / test script | Attribute and value | Expected result | Actual result | Result |
|---|---|---|---|---|
| Backend sends trace id and service key | `POST /api/ask` | `X-Trace-Id`, `x-service-key`, 180 s timeout | `the AI client sends it as X-Trace-Id with the service key and a 180 s timeout` | Pass |
| AI service rejects a wrong key | bad `x-service-key` | 401 | `test_run_rejects_bad_service_key` (pytest) | Pass |
| AI service with no key configured | key unset | Rejects every call | `test_run_rejects_everything_when_no_key_configured` (pytest) | Pass |
| AI service echoes the trace id and stages | `X-Trace-Id` header | Same id; per-stage list | `test_run_echoes_trace_id_and_returns_stages` (pytest) | Pass |
| AI service unreachable | network error | 502 and PIPELINE_FAILED event | `AI service unreachable → 502 + PIPELINE_FAILED (ERROR)` | Pass |
| Response without stages | older response shape | Audit chain still complete | `a response without stages still yields a complete chain` | Pass |

### Integration Testing 4: Pipeline → Audit Chain → Read-Only Execution

| Test case / test script | Attribute and value | Expected result | Actual result | Result |
|---|---|---|---|---|
| Full chain for one question | approved question | QUESTION → INTENT → PLAN → GENERATED → VALIDATED → EXECUTED under one trace | `QUESTION → INTENT → PLAN → GENERATED → VALIDATED → EXECUTED, one trace id, in id order` | Pass |
| Corrected query chain | FIXABLE then APPROVED | GENERATED → VALIDATED(FIXABLE) → CORRECTED → VALIDATED(APPROVED) | `a corrected query records GENERATED → VALIDATED(FIXABLE) → CORRECTED → VALIDATED(APPROVED)` | Pass |
| No secrets or rows in the chain | any question | Payloads clean | `no result rows and no secrets in any payload` | Pass |
| Re-run by trace id | approved trace | New trace with RERUN + EXECUTED; body ignored | `re-executes the approved SQL under a NEW trace (RERUN + EXECUTED), body ignored` | Pass |
| Re-run of a blocked trace | blocked trace | 404 | `a trace with no APPROVED VALIDATED event → 404 (e.g. blocked)` | Pass |

### Integration Testing 5: Data Changes on the User Database → Results

| Test case / test script | Attribute and value | Expected result | Actual result | Result |
|---|---|---|---|---|
| New row visible | INSERT on the server | Next question sees it | `an INSERT is visible on the next question` | Pass |
| Pinned insight reflects changes | UPDATE and DELETE on the server | Viewer's re-run sees them immediately | `a pinned insight re-run by a Viewer sees UPDATE and DELETE immediately` | Pass |
| No result caching | two re-runs around a change | Different results | `results are never cached: two re-runs around a change differ` | Pass |
| New table after refresh only | table created on the server | Appears after refresh | `a new table appears only after a refresh` | Pass |

### Integration Testing 6: Database Migrations on Existing Data

| Test case / test script | Attribute and value | Expected result | Actual result | Result |
|---|---|---|---|---|
| Upgrade an old database | legacy `users` table | All migrations apply and convert it | `all migrations apply to a legacy users table and convert it` | Pass |
| Reversible migration | 0007 down, then up | Shape restored, then converted again | `0007 down restores the legacy shape and up converts it again` | Pass |
| Fresh database | created by 0001 | 0007 changes nothing | `0007 is a no-op on a database created by 0001` | Pass |

### Integration Testing 7: Frontend ↔ API (API mocked)

| Test case / test script | Attribute and value | Expected result | Actual result | Result |
|---|---|---|---|---|
| Ask request shape | question + connection | Body `{question, connection_id}`; result card with chart | `posts {question, connection_id} and renders the result card with a chart` | Pass |
| Client timeout and rerun | ask / rerun | 220 s timeout; rerun sends no body | `ask() posts with a 220 s client timeout (> 180 s AI + 30 s exec) and rerun sends no body` | Pass |
| Pin uses the chosen chart | override then pin | Saved config is the overridden chart | `pins the currently selected (overridden) chart with a title` | Pass |
| Viewer opens an Editor's pin | Viewer | Re-run by trace id, saved chart, read-only | `Viewer opens an Editor's pin: re-runs by trace id and applies the saved chart, read-only` | Pass |

### Integration Testing 8: Evaluation Harness (AI + database end to end)

| Test case / test script | Attribute and value | Expected result | Actual result | Result |
|---|---|---|---|---|
| Frozen test sets unchanged | SHA-256 manifest | Hashes match | `test_manifest_hashes_match` | Pass |
| Inference prompt equals training prompt | pg_test messages | Identical to the service's prompt | `test_messages_equal_service_build_messages` | Pass |
| A prediction cannot write | DELETE as a prediction on the demo DB | Not executed as a write; scored 0 | `test_pg_prediction_cannot_write_and_wrong_answer_scores_zero` | Pass |
| Pipeline scoring | gold SQL as model output | Every approved answer scored correct | `test_mock_run_scores_every_approved_answer` | Pass |

The same harness, run with the real fine-tuned model, produced the accuracy results in
Section 4.2. There is no automated test that drives the browser, the backend, the AI
service and the real model together; that path is checked by the live demonstration.

---

## 5.5 Planned Tests

The following tests from the first version of this chapter are not implemented, because
the feature is not part of the 60% version or the behaviour differs by design.

| Original test | Reason | Plan |
|---|---|---|
| `extractMongoSchema()`, `generateMongoPipeline()`, MongoDB connection, execution and result-view tests (Unit 10-row 2, 11-row 2, 13, 20, 23-row 2; Functional 16, 25, 26, 38, 39, 43, 50) | MongoDB support is deferred | Add with the MongoDB connector |
| Dashboard create / widget save / drag / resize / delete / version history (Functional 55 to 62; Integration "Visualization to Dashboard Management Flow") | The drag-and-drop dashboard builder (Module 8) is deferred; Saved Insights is the current replacement | Add with Module 8 |
| Google OAuth, password reset | Not implemented | Add with the features |
| Reject digits or symbols in names (Unit 1, rows 2 and 3) | Not a rule of the system: names such as "O'Brien" are valid | Removed |
| Reject duplicate connection names (Unit 11, row 4; Functional 21) | Not enforced: two connections may share a name | Decide whether to enforce; add a unique constraint and test if so |
| Wrong database password (Unit 10, row 3; Functional 17) | The test cluster uses trust authentication, so any password is accepted | Run against a password-authenticated cluster in CI |
| Malformed cached schema rejected (Unit 14, row 4) | No such validation exists | Add if schema caching gains external input |
| Language-model output quality (Unit 19 rows 1 to 3) | Depends on the model; not a deterministic unit test | Measured by execution accuracy in 4.2 |

---

## How the counts were produced

Root `npm.cmd run verify` ran on 16 October 2026 against the current working tree on
`feat/60-percent`. It ran the four suites sequentially and built the frontend. The
counts were copied from actual tool output; no model weights were loaded by tests.
`artifacts/verification.json` records the suite exit codes and durations. The final
run passed every suite, with no skipped local tests.

| Suite | Command (from `datasphere-ai/`) | Output summary |
|---|---|---|
| Backend | `npm.cmd test -- --silent` (from `backend/`) | `12 passed` suites / `368 passed` tests |
| AI service | `venv/Scripts/python.exe -m pytest tests -q` (from `ai-pipeline/`) | `353 passed, 1 warning` |
| Evaluation/training | `../ai-pipeline/venv/Scripts/python.exe -m pytest tests -q -ra` (from `ai-training/`) | `68 passed, 1 warning` |
| Frontend | `npm.cmd test -- --reporter=dot` (from `frontend/`) | `10 passed` files / `133 passed` tests |
| Production build | `npm.cmd run build` (from `frontend/`) | Vite build succeeded; 924 modules transformed |

The Python warning concerns LangGraph's future serializer defaults. Tests and the
real-model evaluation are separate workloads; CPU timings vary under shared load.

An additional `npm.cmd run smoke:wire` check passed seven real HTTP integration
conditions: Editor visibility, foreign-workspace 404, early BLOCKED status, shared
SECURITY audit trace, clarification, Viewer denial, and no model/external inference.
It starts/stops its own temporary FastAPI service, uses real schema/test databases,
and does not mock the AI HTTP service. These seven checks are separate from the 922
suite tests. This path exercises pre-inference outcomes, not real-model answers.

Current files also include backend `ratelimit.test.js`, AI `test_intent_safety.py`, and
training `test_retrain_kit.py`. Newly verified SDD cases include:

| Test | File |
|---|---|
| `logout clears the session and browser back cannot reopen a protected page` | `frontend/src/__tests__/pages.routing.test.jsx` |
| `shows and hides a password without changing it or submitting the form` | Same |
| `allows password visibility to be toggled during registration` | Same |
| `a connection without cached schema returns 400 before inference` | `backend/tests/execution.test.js` |
| `a failed QUESTION audit write prevents inference and execution` | `backend/tests/audit.test.js` |
| `an explicit write request blocked before generation retains a SECURITY trace` | Same |
| `test_explicit_write_requests_block_before_the_model` (11 cases) | `ai-pipeline/tests/test_intent_safety.py` |
| `test_analytical_questions_are_not_write_requests` (8 cases) | Same |
| `test_evaluation_forces_local_fallback_and_supports_cached_weights` | `ai-training/tests/test_evaluate_pipeline.py` |
| Missing monthly bucket, retained filters/aliases/grouping, unsafe/complex query exclusions, graph repair trace (13 cases) | `ai-pipeline/tests/test_time_repair.py` |
| `test_correction_can_remind_the_model_of_real_schema_without_changing_the_system_prompt` | `ai-pipeline/tests/test_nl2sql_service.py` |
| `test_focused_evaluation_selects_frozen_ids_and_rejects_unknown_ids` | `ai-training/tests/test_evaluate_pipeline.py` |
