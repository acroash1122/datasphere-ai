# SDD alignment (plan step 7.3)

This file lists every place where the SDD (the Word/PDF report) disagrees with the code
as it stands for the 60% evaluation, and gives replacement text that can be pasted into
Word. It covers the "SDD alignment checklist" in `docs/IMPLEMENTATION_PLAN_60.txt`
(items A to K) plus further contradictions found while checking (item L).

How to read each entry:

- **SDD location**: section number and the printed page number at the foot of the SDD page.
  Page numbers come from the extracted text and may be off by one.
- **Problem**: what the SDD says and what the code does.
- **Replace with**: text to paste. Text in `code` style is a file or identifier name;
  you can keep it in a monospace font or remove the formatting.
- **Evidence**: the file(s) the replacement was checked against (paths are relative to
  `datasphere-ai/`).

**Code state.** Every claim was checked against commit `43bb3f3` (branch
`feat/60-percent`, 15 October 2026). While this file was being written, another work
stream was editing the backend without committing yet (rate limits, login, connection
checks, pool keying, migration 0008). Where that affects the text it is noted (M6, H1).
Re-check those entries after the change is committed.

Section 4.2 and Chapter 5 are rewritten in full in separate files:
[SDD_4_2_RESULTS.md](SDD_4_2_RESULTS.md) and [SDD_CHAPTER5_TESTS.md](SDD_CHAPTER5_TESTS.md).

---

## Checklist status

| ID | Checklist item (plan) | Where in the SDD | Status in this file |
|---|---|---|---|
| A | Roles: Admin / Editor / Viewer everywhere; L-6 rewritten | Abstract, 1.1, 1.4, 1.6.1 L-6, 2.1, CON-6, 2.4 captions, SEC-3, UI-2, 3.1.1.5, 3.5.1, 4.3.2 | Replacement text given |
| B | Encryption: one story, AES-256-GCM via Node `crypto`; remove Fernet | 1.11, CON-5, 3.1.1.4, 3.5.3.2.4, Algorithm 3, Algorithm 4, 4.3.4, 4.3.9 | Replacement text given |
| C | Algorithm 6: the real local pipeline | 4.1.2 Algorithm 6 (+ Algorithm 7, 4.1.1 step 5, 3.1.1.3, OE-4, L-3, CON-8, INT-2, SI-6, CI-5) | Replacement text given |
| D | Algorithm 8: the sqlglot AST validator | 4.1.2 Algorithm 8, 4.3.5 | Replacement text given |
| E | Algorithm 9: real read-only execution | 4.1.2 Algorithm 9 | Replacement text given |
| F | Algorithm 10: corrected chart rule order | 4.1.2 Algorithm 10 | Replacement text given |
| G | Algorithm 12: append-only `audit_events` | 4.1.2 Algorithm 12, 4.3.8 | Replacement text given |
| H | 3.1.2 per-connection pools | 3.1.2 | Replacement text given |
| I | Tools table: add the real stack, move unused items to future work | Table 1.2 (1.9), Table 4.4 list (4.4), 6.2 | Replacement tables given |
| J | Deployment: one plan, marked post-60% | 4.1.1 step 6, 4.6, OE-6 | Replacement text given (decision needed, see J) |
| K | Remove template text in 3.3.2 | 3.3.2 | Replacement text given |
| L | Small fixes: abbreviations, "Ahmad"/"Ahmed", "grateful to her for his" | Front matter | Replacement text given (decision needed on the name) |
| M | Further contradictions found while checking | Several | Listed with suggested text |

---

## A. Roles: Admin / Editor / Viewer

The code has exactly three roles, `ROLE_ADMIN`, `ROLE_EDITOR` and `ROLE_VIEWER`
(`backend/src/config/permissions.js`). Every account belongs to one workspace. Public
self-registration creates a new workspace and makes the registrant its Admin
(`backend/src/controllers/auth.controller.js`, `register`). The Admin then creates Editor
and Viewer accounts, which join the Admin's workspace (`backend/src/controllers/user.controller.js`;
test "a created user joins the Admin's workspace" in `backend/tests/rbac.test.js`).
Requests for another workspace's connection, trace or insight return 404
(`backend/src/middleware/loadConnection.js`; `backend/tests/ownership.test.js`).

The SDD uses four other classes (Managers/Executives, Business Users/Employees, Data
Analysts/Developers, System Administrators) in most places, but Admin/Editor/Viewer in
Algorithm 1, 4.3.2 and the activity diagrams (Figures 3.3 to 3.5).

### A1. Abstract (printed page iv) and 1.4 Problem Solution (page 6-7)

**Problem.** "make data analytics accessible to a single user" and "The application will
focus on the single-user, secure model of analytics, where the business owner is the only
person who can access and view his or her database." The system is multi-user within a
workspace.

**Replace the Abstract sentence with:**

> The main objective of this project is to make data analytics accessible to a business
> owner and the team they invite, by enabling secure database connection, intelligent
> query generation, and automatic visualization.

**Replace the 1.4 sentence with:**

> The application follows a workspace model. The person who registers owns a private
> workspace and is its Administrator. Only the users the Administrator adds to that
> workspace, as Editors or Viewers, can see its database connections, schemas, saved
> insights and audit records.

### A2. 1.1 Overview of the Project (page 5)

**Problem.** "Business Employees, Managers, System Administrators, and Data Analysts".

**Replace the sentence with:**

> The idea was to bring the people who need data onto one platform, with three roles:
> Administrators, who connect databases and manage users; Editors, who ask questions and
> build insights; and Viewers, who open the insights shared with them, rather than having
> decision-makers rely entirely on technical teams to write code.

### A3. 1.6.1 Limitations, L-6 (page 10)

**Problem.** "L-6: Single-User Access. The platform supports only one user per account.
Multi-user collaboration, roles, or admin management are not included." This is the
opposite of the code: roles and user management exist; what is limited is the number of
workspaces per account.

**Replace L-6 with:**

> **L-6: One Workspace per Account in This Version**
> Each account belongs to exactly one workspace. Self-registration creates a new
> workspace, and the person who registers becomes its Administrator. The Administrator
> adds Editors and Viewers to that workspace. A user cannot belong to, or switch between,
> several workspaces, and a workspace cannot be shared with another workspace. Data,
> connections, saved insights and audit records never cross workspace boundaries.

### A4. 2.1 User Classes and Characteristics (page 18-19)

**Problem.** Four classes (Managers/Executives, Business Users/Employees, Data
Analysts/Developers, System Administrators). The code has three.

**Replace the introductory sentence and the table with:**

> DataSphere AI has three user classes, implemented as the roles Admin, Editor and Viewer.
> Every user belongs to one workspace, and a role applies only inside that workspace.

| User class | Description |
|---|---|
| **Admin** (`ROLE_ADMIN`) | The owner of a workspace, typically the business owner or IT lead. The person who self-registers becomes the Admin of a new workspace. **Technical proficiency:** medium to high. **Interaction frequency:** at setup, then occasionally (adding users, connections, audits). **Access:** web application. **Privileges:** create, edit and delete database connections; add users and change their role or status; everything an Editor can do; view and export the audit log. An Admin cannot change their own role or remove themselves, and the last active Admin of a workspace cannot be demoted or removed. |
| **Editor** (`ROLE_EDITOR`) | A business user or analyst who works with the data. **Technical proficiency:** basic; no SQL required. **Interaction frequency:** daily to weekly. **Access:** web application. **Privileges:** view connections and schemas; refresh a schema; ask questions in natural language (the system generates, validates and runs the SQL); inspect the reasoning and validation trace; override the chart type; pin a result as a Saved Insight and delete their own insights. |
| **Viewer** (`ROLE_VIEWER`) | A manager or staff member who consumes results. **Technical proficiency:** basic. **Interaction frequency:** as needed. **Access:** web application. **Privileges:** view connections and schemas; open Saved Insights, which re-run the stored approved query on live data. A Viewer cannot ask new questions, pin insights, manage connections or users, or read the audit log. |

### A5. 2.3 CON-6 (page 20)

**Replace with:**

> CON-6: User authentication and session management shall use JSON Web Tokens (JWT)
> with a 60-minute expiry, together with a Role-Based Access Control (RBAC) system that
> distinguishes three roles: Admin, Editor and Viewer. Every protected route declares the
> permission it needs, and the role-to-permission matrix is defined in one place.

### A6. 2.4 Use case diagrams, figure captions (pages 21-23) and list of figures (page 4)

**Problem.** "Use Case Diagram of Manager", "of Employees", "of System Analysts", "of
System Administrator"; one is numbered "Figure 1.2". The diagrams themselves show the
four old classes and must be redrawn for three actors (this cannot be done in text).

**Replace the captions with:**

> Figure 2.1: Use Case Diagram of Admin
> Figure 2.2: Use Case Diagram of Editor
> Figure 2.3: Use Case Diagram of Viewer

Delete the fourth diagram, or merge its use cases into the Admin diagram. Change the
sentence before the diagrams to "Three use case diagrams are presented below, one for
each role identified in Section 2.1."

### A7. 2.7.4 SEC-3, 2.7.2 USE-1 and 2.8.1 UI-2 / UI-3 (pages 62-64)

**Replace SEC-3 with:**

> SEC-3 (Access Control): The system shall apply Role-Based Access Control in the API
> middleware layer. A request for an action the user's role does not hold (for example a
> Viewer calling the ask endpoint, or an Editor opening the audit log) shall receive HTTP
> 403 Forbidden before any business logic runs. A request for a resource in another
> workspace shall receive HTTP 404 Not Found.

**In USE-1** replace "A new Manager" with "A new Editor".

**Replace UI-2 and UI-3 with:**

> UI-2: The application shall have a fixed left-hand sidebar whose entries depend on the
> role: Connections, AI Chat, Saved Insights, Users and Audit Log for an Admin; Connections,
> AI Chat and Saved Insights for an Editor; Connections and Saved Insights for a Viewer.
> UI-3: Pages a role may not use are hidden from its sidebar, and opening their URL
> directly redirects the user to a page the role can use.

Evidence: `frontend/src/components/shared/Sidebar.jsx`, `frontend/src/lib/permissions.js`,
Vitest `pages.routing.test.jsx` ("Editor: AI Chat + Saved Insights, no Users / Audit",
"Viewer: sidebar shows Connections + Saved Insights; /chat redirects to /insights").

### A8. 3.1.1.5 Security & Access Control Layer (page 68)

**Problem.** "differentiating between Manager, Business Employee, Data Analyst, and
System Administrator permissions".

**Replace that sentence with:**

> At the authorization level, every backend route declares the permission it requires
> (for example `query:ask` or `audit:view`), and a single middleware checks it against
> the role-to-permission matrix for Admin, Editor and Viewer. The middleware also reloads
> the user from the database on every request, so a suspended account or a role change
> takes effect immediately rather than when the token expires.

Evidence: `backend/src/middleware/rbac.middleware.js`, `backend/src/middleware/auth.middleware.js`;
Jest `auth.test.js` ("suspended after login → the still-valid token gets 403", "live
role wins over the JWT claim").

### A9. 3.5.1 System Data, User entity (page 85)

**Replace "Stores platform users including managers, employees, data analysts, and system
admins." with:**

> Stores platform users. Each user has one role (Admin, Editor or Viewer) and belongs to
> one workspace.

(The rest of 3.5.1 also needs updating; see M3.)

### A10. 4.3.2 Role-Based Access Control (page 106)

**Problem.** The SDD table says "Admin, Editor/Builder, Viewer" and gives Editors the
right to connect databases and Viewers "Limited" query rights. In the code only the
Admin manages connections, and a Viewer cannot ask questions at all.

**Replace the "Technique Used" line, the paragraph and the table with:**

> **Technique Used:** RBAC with three roles (Admin, Editor, Viewer) and a
> permission matrix.
>
> After login, the JWT carries the user id, role and workspace id. On every request the
> backend verifies the token, reloads the user from the system database (so suspensions
> and role changes apply at once) and checks the permission that the route declares. The
> frontend uses the same matrix to show only the pages and buttons a role may use, but the
> backend check is the one that counts.

| Feature (permission key) | Admin | Editor | Viewer |
|---|---|---|---|
| Manage users and roles in own workspace (`users:manage`) | Yes | No | No |
| Create, edit, delete database connections (`connections:manage`) | Yes | No | No |
| List connections and view schema (`connections:view`) | Yes | Yes | Yes |
| Refresh a cached schema (`schema:refresh`) | Yes | Yes | No |
| Ask questions: generate, validate and execute SQL (`query:ask`) | Yes | Yes | No |
| Pin a chart as a Saved Insight (`insights:pin`) | Yes | Yes | No |
| Open and re-run Saved Insights (`insights:view`) | Yes | Yes | Yes |
| Delete a Saved Insight | Any | Own only | No |
| View and export the audit log (`audit:view`) | Yes | No | No |

> Two further rules apply to every role: a resource in another workspace is reported as
> not found (HTTP 404), and an Admin cannot change their own role or remove the last
> active Admin of a workspace.
>
> **Purpose:** RBAC prevents users from reaching features that do not belong to their
> role, and workspace scoping prevents them from reaching data that does not belong to
> their organisation.

Evidence: `backend/src/config/permissions.js`, `backend/src/controllers/insight.controller.js`,
`backend/src/controllers/user.controller.js`; Jest `rbac.test.js` (role × endpoint
matrix, 106 tests), `ownership.test.js`, `insights.test.js` ("an Editor cannot delete
someone else's insight (403)").

---

## B. Encryption: AES-256-GCM with Node `crypto`

The code encrypts only the database password, with AES-256-GCM, a fresh 12-byte IV per
value and a 16-byte authentication tag. The stored format is
`v2:<ivHex>:<tagHex>:<ciphertextHex>`. Values in the older AES-256-CBC format
(`<ivHex>:<ciphertextHex>`) are still decrypted so that existing rows keep working, and
`npm run reencrypt` (`backend/scripts/reencrypt-credentials.js`) upgrades them to the v2
format in one transaction. The key is a 64-hex-character `ENCRYPTION_KEY` environment
variable. No connection URI is built or stored: the password is passed to the `pg`
driver as a separate field so that passwords containing `@` or `:` work.
Evidence: `backend/src/services/encryption.service.js`, `backend/src/services/connectionConfig.js`,
Jest `crypto.test.js` (18 tests). Fernet (a Python library) is not used anywhere.

### B1. 1.11 Relevance to Course Modules, Cybersecurity row (page 17)

**Replace** "encrypted credential storage with Fernet" **with** "encrypted credential
storage with AES-256-GCM (Node.js `crypto` module)".

### B2. 2.3 CON-5 (page 20)

**Replace with:**

> CON-5: Database passwords shall be encrypted before they are stored, using AES-256-GCM
> (authenticated encryption) from the Node.js `crypto` module, with a random 96-bit IV
> per value and a 128-bit authentication tag. The key shall be supplied through an
> environment variable and never stored in the database. Plain-text credential storage is
> forbidden, and decrypted credentials must never appear in logs, audit records or API
> responses.

### B3. 3.1.1.4 Data Layer (page 67) and 3.5.3.2.4 Security Mechanisms (page 88)

In 3.1.1.4 **replace** "AES-256-encrypted database connection strings" **with**
"AES-256-GCM-encrypted database passwords (host, port, database name and user name are
stored in plain columns; no connection string is stored)".

In 3.5.3.2.4 **replace** "AES-256 (Fernet) encryption for all stored database connection
strings." **with** "AES-256-GCM encryption (Node.js `crypto`) for every stored database
password."

### B4. 4.1.2 Algorithm 3: Secure Database Connection (page 95-96)

**Problem.** Builds a URI and encrypts both password and URI; the code builds a `pg`
config object, encrypts only the password, and also runs a write-privilege check and the
schema extraction before saving.

**Replace with:**

```
Algorithm 3: Secure Database Connection
Input:  ConnectionDetails (name, host, port, database, user, password, ssl), User
Output: Saved connection with cached schema, or an error
1:  procedure SecureDatabaseConnection(ConnectionDetails, User)
2:    if not HasPermission(User.role, "connections:manage") then
3:      return 403 Access Denied                      ▷ Admin only
4:    end if
5:    Config ← BuildPgConfig(ConnectionDetails)        ▷ fields, never a URI
6:    Config.ssl ← ConnectionDetails.ssl or IsCloudHost(host)
7:    TestResult ← Connect(Config) and run privilege check
8:    if TestResult fails then
9:      return 400 Connection Error                    ▷ nothing is saved
10:   end if
11:   Warning ← WritePrivilegeWarning(TestResult)      ▷ superuser or INSERT/UPDATE/DELETE grants
12:   Schema ← ExtractSchema(Config)                   ▷ Algorithm 5
13:   EncryptedPassword ← EncryptCredential(ConnectionDetails.password)   ▷ Algorithm 4
14:   ConnectionId ← Save(User.workspaceId, details, EncryptedPassword, Warning)
15:   SaveSchemaCache(ConnectionId, Schema, SHA256(Schema))
16:   Audit(CONNECTION_CREATED, severity = SECURITY)   ▷ no password in the payload
17:   return ConnectionId, Warning
18: end procedure
```

> **Purpose:** A connection is saved only after it has been tested, only its password is
> encrypted and stored, and the Admin is warned when the database account could write
> data (the system expects a read-only account such as `datasphere_ro`).

Evidence: `backend/src/controllers/connection.controller.js` (`create`),
`backend/src/services/connectionTester.js`, `backend/src/services/connectionConfig.js`;
Jest `connections.test.js`.

### B5. 4.1.2 Algorithm 4: AES-256 Credential Encryption and Decryption (page 96)

**Replace with:**

```
Algorithm 4: AES-256-GCM Credential Encryption and Decryption
Input:  PlainCredential or StoredValue
Output: StoredValue or PlainCredential
1:  procedure EncryptCredential(PlainCredential)
2:    Key ← ReadKeyFromEnvironment()              ▷ exactly 64 hex chars = 32 bytes, else error
3:    IV ← RandomBytes(12)                         ▷ new IV for every value
4:    CipherText, Tag ← AES256GCM_Encrypt(PlainCredential, Key, IV)   ▷ 16-byte tag
5:    return "v2:" + Hex(IV) + ":" + Hex(Tag) + ":" + Hex(CipherText)
6:  end procedure

1:  procedure DecryptCredential(StoredValue)
2:    Key ← ReadKeyFromEnvironment()
3:    if StoredValue starts with "v2:" then
4:      IV, Tag, CipherText ← Split(StoredValue)  ▷ lengths and hex format are checked
5:      PlainCredential ← AES256GCM_Decrypt(CipherText, Key, IV, Tag)
6:      if authentication fails then
7:        return error "ciphertext is corrupted or was tampered with"
8:      end if
9:    else                                         ▷ legacy format "iv:ciphertext"
10:     IV, CipherText ← Split(StoredValue)
11:     PlainCredential ← AES256CBC_Decrypt(CipherText, Key, IV)
12:   end if
13:   return PlainCredential
14: end procedure
```

> **Purpose:** This algorithm protects database passwords stored in the system database.
> GCM is authenticated encryption: if the ciphertext, IV or tag is altered, or the wrong
> key is used, decryption fails with an error instead of returning wrong data. The legacy
> AES-256-CBC branch only reads values written before the upgrade; a one-off script
> (`npm run reencrypt`) rewrites them in the v2 format. Error messages never contain the
> plaintext or the key.

### B6. 4.3.4 Credential Encryption (page 107)

**Replace the whole subsection with:**

> **Technique Used:** AES-256-GCM authenticated encryption (Node.js `crypto` module).
>
> Database passwords are encrypted before storage. Host, port, database name and user
> name are stored as plain columns; no connection string containing the password is ever
> built or stored. The encryption key is a 256-bit value read from the `ENCRYPTION_KEY`
> environment variable and is never written to the database.
>
> Each value is encrypted with a fresh random 96-bit IV and produces a 128-bit
> authentication tag. The stored format is `v2:<iv>:<tag>:<ciphertext>` (hexadecimal).
> Because GCM authenticates the data, a tampered or truncated value, or a value
> decrypted with the wrong key, is rejected with an error. An earlier version of the
> system used AES-256-CBC, which has no integrity check; values in that format are still
> readable, and a one-off re-encryption script upgrades them to GCM.
>
> **Purpose:** This protects external database credentials if the system database is
> leaked, and detects tampering with stored credentials.
>
> Procedure EncryptCredential(plainCredential):
> 1. Read the 32-byte key from the environment (reject a key of the wrong length).
> 2. Generate a random 12-byte IV.
> 3. Encrypt plainCredential with AES-256-GCM and obtain the 16-byte authentication tag.
> 4. Return "v2:" + IV + ":" + tag + ":" + ciphertext.
>
> End Procedure

### B7. 4.3.9 Security Techniques Summary (page 108) and AI/ML summary table (page 101)

**Replace** the row "AES-256-CBC | Encrypts database credentials | Credential exposure"
**with** "AES-256-GCM | Encrypts database passwords and detects tampering | Credential
exposure and silent ciphertext tampering". In the "Cybersecurity Techniques Applied"
table on page 101, change "AES-256 Encryption" to "AES-256-GCM Encryption".

---

## C. Algorithm 6: the real local pipeline (and related AI text)

The SDD describes an Intent Agent, Planner Agent and Validator Agent built on GPT-4o or
Gemini through LangChain. The code replaces the two GPT-4o agents with deterministic local
code and makes no external call by default:

1. **Schema linker** (`ai-pipeline/schema_linker.py`, `link_schema`): matches question
   words to tables and columns with fuzzy matching (`rapidfuzz`, threshold 85),
   built-in and optional per-workspace synonyms, aggregate keywords (total → SUM,
   average → AVG, how many → COUNT, ...), time grains and group-by phrases. Confidence =
   0.6 × (share of content words linked) + 0.4 × (a table was found), capped at 0.6 when
   a word could mean two tables. Below 0.70 the pipeline asks the user to clarify.
2. **FK join planner** (`plan_query`): breadth-first search over the foreign-key graph
   to connect the linked tables, and a pruned schema containing only those tables. No
   FK path means a clarification ("How are these tables related?").
3. **Generator**: the fine-tuned Qwen2.5-Coder-1.5B-Instruct with the LoRA adapter
   (checkpoint-875), given the question and the pruned schema
   (`ai-pipeline/nl2sql_service.py`, `agents/generator_agent.py`).
4. **Validator**: the sqlglot AST validator against the full schema (Algorithm 8).
5. **Corrector loop**: on FIXABLE, the generator is called again with the previous SQL
   and the validator's errors, up to 3 attempts in total. BLOCKED is never retried.
6. **Optional external fallback** (`ai-pipeline/llm_fallback.py`): off by default; only
   when `LLM_FALLBACK=on` and an OpenAI key is configured, one external attempt is made
   after 3 failed local attempts, its answer is validated again, answers are cached and
   there is a daily cap (default 50 calls).

The graph is a LangGraph `StateGraph` (`ai-pipeline/graph.py`). LangChain itself is not
used (pytest `test_default_path_imports_no_langchain`).

### C1. 4.1.2 Algorithm 6 (page 97)

**Replace with:**

```
Algorithm 6: Local Natural-Language-to-SQL Pipeline
Input:  Question, ConnectionId, User
Output: EXECUTED result, CLARIFY message, BLOCKED reason, or FAILED
1:  procedure NLToSQLPipeline(Question, ConnectionId, User)
2:    if not HasPermission(User.role, "query:ask") then return 403
3:    Conn ← LoadConnection(ConnectionId, User.workspaceId)   ▷ 404 if not in the workspace
4:    Schema ← LoadSchemaCache(Conn)                           ▷ 400 if never extracted
5:    TraceId ← NewUUID(); Audit(QUESTION, TraceId)
      ── AI service (FastAPI + LangGraph), called with the service key and TraceId ──
6:    Intent ← SchemaLinker(Question, Schema)                  ▷ local, no network
7:    if Intent.confidence < 0.70 then
8:      return CLARIFY(Intent.ambiguityHint)
9:    end if
10:   Plan ← FKJoinPlanner(Intent.tables, Schema)              ▷ BFS over foreign keys
11:   if Plan has no join path then return CLARIFY("How are these tables related?")
12:   SQL ← QwenGenerator(Question, Plan.prunedSchema); Attempt ← 1
13:   loop
14:     V ← ValidateSQL(SQL, Schema)                           ▷ Algorithm 8, full schema
15:     if V.status = APPROVED then exit loop
16:     if V.status = BLOCKED then return BLOCKED(V.errors)   ▷ never retried
17:     if Attempt = 3 then                                    ▷ V.status = FIXABLE
18:       if ExternalFallbackEnabled() and not used yet then
19:         SQL ← ExternalLLM(Question, Schema, SQL, V.errors); continue loop
20:       end if
21:       return FAILED(V.errors)
22:     end if
23:     SQL ← QwenGenerator(Question, Plan.prunedSchema, previous = SQL, errors = V.errors)
24:     Attempt ← Attempt + 1
25:   end loop
      ── back in the Node backend ──
26:   Audit(INTENT, PLAN, GENERATED, VALIDATED, CORRECTED ... under TraceId)
27:   ApprovedSQL ← SQL of the APPROVED VALIDATED audit event   ▷ never SQL from the client
28:   Result ← ExecuteReadOnly(Conn, ApprovedSQL)              ▷ Algorithm 9
29:   Audit(EXECUTED or EXEC_FAILED, TraceId)
30:   return EXECUTED(Result, TraceId)
31: end procedure
```

> **Purpose:** This is the core algorithm of DataSphere AI. It turns a plain-English
> question into a validated, read-only SQL query and its result. By default every step
> runs locally: the schema linker and join planner are deterministic code, and the only
> model is the fine-tuned Qwen2.5-Coder-1.5B. No question, schema or data leaves the
> machine. The external LLM fallback is optional, off by default, and is only consulted
> after three failed local attempts; its answer goes through the same validator. Every
> stage is recorded in the audit log under one trace id.

### C2. 4.1.2 Algorithm 7: Fine-Tuned NL2SQL Generation (page 97)

**Replace steps 2 to 8 and the purpose with:**

```
2: SchemaText ← FormatSchemaAsDDL(PrunedSchema)          ▷ CREATE TABLE lines
3: Messages ← [system: training system prompt,
               user: "Question: <q>\nSchema:\n<DDL>" (+ previous SQL and errors on a retry)]
4: Prompt ← ApplyChatTemplate(Messages)                  ▷ same layout as the training data
5: Tokens ← FineTunedModel.Generate(Prompt, greedy, max 256 new tokens)
6: SQL ← Decode(new tokens only); strip code fences
7: SQL ← RepairCommonMistakes(SQL, Schema)               ▷ e.g. "value" → 'value'
8: return SQL                                             ▷ safety is decided by Algorithm 8
```

> **Purpose:** This algorithm uses the fine-tuned Qwen2.5-Coder-1.5B-Instruct model
> (LoRA adapter merged into the base model at start-up) to generate PostgreSQL SELECT
> queries. On a CPU the model runs in bfloat16 (about 3 GB of RAM); on a GPU it runs in
> 4-bit or float16. The generator does not decide whether SQL is safe: destructive output
> is deliberately passed through unchanged so that the validator blocks and logs it.

Evidence: `ai-pipeline/nl2sql_service.py` (`DEFAULT_PROMPT_STYLE = "chat"`,
`DEFAULT_MAX_NEW_TOKENS = 256`, `do_sample=False`), `ai-pipeline/model_loader.py`,
`ai-pipeline/sql_repair.py`; pytest `test_clean_sql_preserves_destructive_text_for_validator`.

### C3. 4.1.1 step 5 "Advanced Techniques", agent table (page 93-94)

**Replace the paragraph "The Intent Agent extracts ..." and the agent table with:**

> The question is first linked to the cached schema by a deterministic schema linker.
> It extracts the operations (SUM, AVG, COUNT, MAX, MIN), the tables and columns the
> words refer to, grouping dimensions, a time grain and a time filter, and a confidence
> score. If the confidence is below 0.70, the system asks the user to clarify instead of
> generating SQL.

| Stage | Input | Output | Implementation |
|---|---|---|---|
| Schema linker | Question + cached schema | Intent: links, operations, grouping, time filter, confidence | `schema_linker.link_schema` (rapidfuzz) |
| FK join planner | Linked tables + schema | Join path and pruned schema | `schema_linker.plan_query` (BFS) |
| Generator | Question + pruned schema | SQL | Fine-tuned Qwen2.5-Coder-1.5B + LoRA |
| Validator | SQL + full schema | APPROVED / FIXABLE / BLOCKED | `validator.validate_sql` (sqlglot) |
| Corrector | Previous SQL + validator errors | New SQL (max 3 attempts in total) | Same model, retry prompt |
| Insight generator | Query result + chart type | Plain-language summary | Rule-based templates in the browser (`frontend/src/lib/insights.js`) |

**Also replace** in the "AI / ML Technique Applied" table (page 100): "Natural language
query understanding: NLP intent extraction" → "Schema linking (fuzzy matching + keyword
rules)"; "Query planning: Multi-agent planning" → "Foreign-key join planning (graph
search)"; "Query validation: Rule-based and schema-aware validation" → "AST-based
validation (sqlglot) with a self-correction loop"; "Insight generation: LLM-based
statistical summary explanation" → "Template-based statistical summary (no model call)".

### C4. 3.1.1.3 AI Reasoning Layer (page 67)

**Replace the paragraph with:**

> The AI reasoning layer is a separate Python service (FastAPI) that the Node.js backend
> calls over HTTP with a shared service key. The pipeline is a LangGraph state graph and,
> by default, runs entirely on the local machine. A deterministic schema linker maps the
> question to tables and columns and computes a confidence score; a join planner finds the
> foreign-key path between the tables; the fine-tuned Qwen2.5-Coder-1.5B model generates
> the SQL from a pruned schema; and an AST-based validator approves, sends back for
> correction (at most three attempts), or blocks the query. Each stage's reasoning is
> returned to the backend, recorded in the audit log, and shown to the user as a
> reasoning and validation trace. An external LLM (OpenAI) can be enabled as a last-resort
> fallback, but it is off by default. The AI service never executes SQL and never sees
> query results; execution happens in the Node.js backend.

### C5. Statements that assume a cloud LLM: OE-4 (page 19), L-3 (page 10), CON-7 and CON-8 (page 20), INT-2 (page 63), SI-6 and CI-5 (page 64-65), 3.3.4 (page 74)

**Replace OE-4 with:**

> OE-4: Natural-language processing and SQL generation run locally in the AI service. No
> internet connection is needed for the AI features. Internet access is needed only if
> the optional external LLM fallback is switched on.

**Replace L-3 with:**

> **L-3: Local Model Performance**
> The AI model runs on the server's own hardware. On a CPU-only machine a question takes
> roughly 15 to 40 seconds to answer (see 4.2), and the model needs about 3 GB of RAM. A
> GPU, or a quantised model, is needed for interactive response times.

**In CON-7** replace "operations of the connection to other AI providers (OpenAI/Gemini)"
with "calls to the optional external LLM provider".

**Replace CON-8 with:**

> CON-8: AI query planning and generation shall be orchestrated with LangGraph in a
> Python FastAPI service. The default configuration shall use only the local fine-tuned
> model and make no external API calls; an external LLM may be enabled only as an
> optional fallback.

**Replace INT-2 with:**

> INT-2 (Model Substitution): The generator model and adapter shall be selected through
> configuration (base model name, adapter path, prompt style) without code changes. The
> optional external fallback shall be enabled or disabled with one configuration variable
> (`LLM_FALLBACK`).

**Replace SI-6 with:**

> SI-6: The FastAPI AI service hosts the LangGraph pipeline and the fine-tuned
> Qwen2.5-Coder-1.5B model (Hugging Face Transformers + PEFT). The OpenAI Chat
> Completions API is used only if the optional fallback is enabled.

**Replace CI-5 with:**

> CI-5: By default no data leaves the server: the question and schema are processed by
> the local model. If the optional external fallback is enabled, only the question and the
> schema (table and column names and types) are sent over HTTPS; database rows are never
> sent to any model.

**Replace the 3.3.4 component line with:**

> Components: none on the default path. Optional: OpenAI Chat Completions API as a
> last-resort SQL generator (off by default, cached, daily call cap).

---

## D. Algorithm 8: the sqlglot AST validator

**Why the SDD version is wrong.** The SDD algorithm upper-cases the query and blocks it
if a keyword such as "DROP", "DELETE", "UPDATE", "CREATE" or "GRANT" appears anywhere as a
substring. This is wrong in both directions:

- **False positives.** Legitimate queries are blocked when an identifier or a string
  contains a keyword: `SELECT created_at FROM orders` contains "CREATE";
  `last_update`, `deleted_at`, `updated_by` and `WHERE status = 'deleted'` all match.
  The demo schema has `customers.created_at`, so the SDD rule would block ordinary
  questions about sign-up dates.
- **False negatives.** Substring matching does not understand SQL structure, so it misses
  dangerous queries that contain none of the listed words: `SELECT pg_sleep(600)`
  (stalls the server), `SELECT pg_read_file('/etc/passwd')`, `SELECT ... FOR UPDATE`
  (takes row locks), `SELECT * INTO backup FROM orders` (creates a table), `COPY`,
  `SET`, `VACUUM`, `CALL`, or statements hidden with Unicode escapes. It also cannot tell
  how many statements a string contains.

The validator therefore parses the SQL into an abstract syntax tree (AST) with sqlglot
and checks node types, not text. Evidence: `ai-pipeline/validator.py`; pytest
`test_validator.py` (164 tests, including the fixed 30-query destructive set, all
BLOCKED, and `test_plan_created_at_is_not_a_create_statement`).

### D1. 4.1.2 Algorithm 8 (page 97-98)

**Replace with:**

```
Algorithm 8: AST-Based Query Validation and Safety Enforcement
Input:  SQL, SchemaJson
Output: APPROVED(SafeSQL), FIXABLE(Errors) or BLOCKED(Reason)
1:  procedure ValidateQuery(SQL, SchemaJson)
2:    if SQL is empty then return FIXABLE("Empty query")
3:    Statements ← SplitOnSemicolonTokens(Tokenize(SQL))
4:    if count(Statements) > 1 then return BLOCKED("Exactly one statement is allowed")
5:    if first keyword ∈ {INSERT, UPDATE, DELETE, MERGE, DROP, CREATE, ALTER, TRUNCATE,
         GRANT, REVOKE, COPY, CALL, DO, EXECUTE, SET, SHOW, EXPLAIN, BEGIN, COMMIT,
         VACUUM, LOCK, ...} then return BLOCKED("Only SELECT is allowed")
6:    Tree ← ParseAsPostgreSQL(SQL)
7:    if parsing fails or SQLite-only functions are present then
8:      Tree ← ParseAsSQLite(SQL) and transpile to PostgreSQL   ▷ Spider-style output
9:    end if
10:   if parsing still fails then return FIXABLE(syntax error with line and column)
11:   if Tree is not exactly one SELECT / UNION / INTERSECT / EXCEPT then
12:     return BLOCKED("Only SELECT is allowed")
13:   for each Node in Tree do                                 ▷ including subqueries and CTEs
14:     if Node is a write, DDL, permission, transaction or session statement
           or SELECT ... INTO or FOR UPDATE / FOR SHARE
           or a denied function (pg_sleep, pg_read_file, dblink*, lo_*, set_config,
              nextval, pg_terminate_backend, ...)
        then return BLOCKED(specific reason)
15:   end for
16:   if any table is not in SchemaJson then
17:     return FIXABLE("Unknown table 'x' (did you mean 'y'?)")
18:   if any column is unknown or ambiguous then
19:     return FIXABLE("Unknown column 'c' (did you mean 'd'?)")
20:   Rewrite identifiers to the schema's spelling (quote mixed-case names)
21:   Apply the row cap: add LIMIT 1000, lower a larger LIMIT / FETCH to 1000,
        or wrap the query as SELECT * FROM (query) q LIMIT 1000
22:   SafeSQL ← Render(Tree, dialect = PostgreSQL)
23:   if Reparse(SafeSQL) is not one read-only query then
24:     return BLOCKED("Approved SQL failed the safety re-check")
25:   return APPROVED(SafeSQL)
26: end procedure
```

> **Purpose:** This algorithm decides whether generated SQL may reach the database. It
> returns one of three verdicts. **APPROVED**: exactly one read-only query whose tables
> and columns exist; the SQL is returned in PostgreSQL dialect with a row cap of 1,000.
> **FIXABLE**: a syntax error, unknown table or unknown column; the errors are written as
> hints (with "did you mean" suggestions) and fed back to the generator by the correction
> loop. **BLOCKED**: anything that is not a single read query (writes, DDL, stacked
> statements, row locks, session and administration commands, dangerous functions); it is
> never retried and is recorded as a SECURITY event. The check walks the syntax tree
> rather than searching the text, so a column called `created_at` is not mistaken for a
> CREATE statement, and a function such as `pg_sleep` is caught even though it contains
> no blocked keyword. The approved SQL is parsed again before it is returned (defence in
> depth). The validator is the first safety layer; Algorithm 9 is the second.

### D2. 4.3.5 SQL Injection and Unsafe Query Prevention (page 107)

**Replace the paragraph from "AI-generated SQL is not trusted blindly" to the end of the
procedure with:**

> AI-generated SQL is not trusted. Before execution it passes through an AST-based
> validator (Algorithm 8) that allows exactly one SELECT-type query and blocks writes,
> DDL, permission changes, transaction and session commands, stacked statements, row
> locks and dangerous functions. Blocked keywords are checked on parsed tokens and syntax
> tree nodes, not by substring search. Queries that reference unknown tables or columns
> are sent back for correction rather than executed. The SQL that is finally executed is
> always the validator's output, taken from the audit log; SQL sent by the browser is
> ignored. Even if the validator were bypassed, the database session is read-only
> (Algorithm 9), so PostgreSQL itself refuses any write. Queries on the system database
> use Sequelize with bound parameters.
>
> Procedure ValidateQuery(sql, schema):
> 1. Tokenise; block more than one statement or a non-SELECT first keyword.
> 2. Parse into a syntax tree (PostgreSQL; SQLite output is transpiled).
> 3. Block any write, DDL, permission, session or locking node, and denied functions.
> 4. Return FIXABLE for unknown tables or columns, with suggestions.
> 5. Add or cap LIMIT 1000 and re-check the rendered SQL.
> 6. Return APPROVED with the safe SQL.
>
> End Procedure

---

## E. Algorithm 9: real read-only execution

### E1. 4.1.2 Algorithm 9 (page 98)

**Replace with:**

```
Algorithm 9: Read-Only Query Execution
Input:  TraceId (or the trace just created by Algorithm 6), Connection
Output: Columns with kinds, Rows (max 1,000), or a mapped error
1:  procedure ExecuteApprovedQuery(TraceId, Connection)
2:    ApprovedSQL ← SQL of the APPROVED VALIDATED audit event of TraceId
                     in the caller's workspace           ▷ client SQL is never executed
3:    if ApprovedSQL is missing then return 404 / ExecutionDenied
4:    Pool ← GetPool(Connection.id)        ▷ one pg.Pool per connection, created lazily;
                                            ▷ sessions open with default_transaction_read_only=on
5:    Client ← Pool.connect()
6:    try
7:      Client.query("BEGIN READ ONLY")
8:      Client.query("SET LOCAL statement_timeout = 30000")   ▷ 30 s
9:      Result ← Client.query(ApprovedSQL, extended protocol)  ▷ one statement only
10:     Rows ← first 1,000 rows; Columns ← name + kind (number, date, boolean, text)
11:     Audit(EXECUTED, row count, duration)                   ▷ never the rows
12:     return Columns, Rows
13:   catch Error
14:     Message ← Map(Error.sqlstate)       ▷ 57014 timeout, 25006 write refused (SECURITY),
                                            ▷ 42P01/42703 schema changed, 08xxx unreachable
15:     Audit(EXEC_FAILED, sqlstate, severity)
16:     return Message
17:   finally
18:     Client.query("ROLLBACK")            ▷ always; nothing is ever committed
19:     Client.release()
20:   end try
21: end procedure
```

> **Purpose:** This algorithm runs only queries the validator approved, and makes
> PostgreSQL itself refuse any write as a second, independent safety layer. Four locks
> apply: (1) every session is opened read-only (`default_transaction_read_only=on`);
> (2) each query runs inside `BEGIN READ ONLY`; (3) the transaction always ends in
> `ROLLBACK`; and (4) the recommended database account (`datasphere_ro`) has SELECT
> rights only. The extended query protocol accepts a single statement, so text such as
> `SELECT 1; COMMIT; DELETE ...` cannot escape the read-only transaction. Each query has a
> 30-second statement timeout and at most 1,000 rows are returned. The SQL is read from
> the audit log, never from the request body, so a client cannot submit its own SQL.
> PostgreSQL error codes are mapped to plain messages without database internals.

Evidence: `backend/src/services/executor.service.js`, `backend/src/services/poolRegistry.js`,
`backend/src/utils/execErrors.js`, `backend/src/controllers/ask.controller.js`; Jest
`execution.test.js` ("GATE G5: a hand-written DELETE (validator bypassed) fails with 25006
even as superuser", "statement smuggling cannot escape the READ ONLY transaction",
"timeout maps to 57014", "1,000-row cap", "raw SQL in the /api/ask body is ignored").

Note: when a server rejects start-up options (PgBouncer, Supabase transaction pooler),
the pool is rebuilt once without lock (1); locks (2) to (4) still apply
(`poolRegistry.js`, test "PgBouncer fallback").

---

## F. Algorithm 10: corrected chart rule order

**Problem.** The SDD tests "categorical and numeric → BAR" before "≤ 8 rows, one
categorical and one numeric → PIE". Every result that satisfies the pie condition also
satisfies the bar condition, so the pie branch can never be reached. The SDD also has no
rule for a single-number answer or an empty result.

### F1. 4.1.2 Algorithm 10 (page 98-99)

**Replace with:**

```
Algorithm 10: Chart Type Recommendation
Input:  Columns (each with kind number / date / boolean / text), Rows, QuestionText
Output: Chart configuration (type and column indices)
1:  procedure RecommendChart(Columns, Rows, QuestionText)
2:    Nums ← number columns; Dates ← date columns; Texts ← text columns
3:    if Rows is empty then return EMPTY
4:    if count(Rows) = 1 and Nums exist then return KPI(Nums)
5:    if Dates exist and Nums exist then return LINE(x = Dates[1], y = first 4 Nums)
6:    if Texts exist and Nums exist then
7:      if QuestionText asks for a proportion (share, breakdown, distribution,
           percent, proportion) and count(Nums) = 1 and count(Rows) ≤ 8
           and every value > 0 then
8:        return PIE(label = Texts[1], value = Nums[1])
9:      end if
10:     if distinct values of Texts[1] ≤ 30 then
11:       return BAR(x = Texts[1], y = first 4 Nums)
12:     end if
13:   end if
14:   return TABLE
15: end procedure
```

> **Purpose:** This algorithm recommends a visualisation from the result's structure and
> the wording of the question. The pie rule is checked before the bar rule, and only for
> parts-of-a-whole questions with at most 8 positive values, which corrects the original
> design in which the pie chart could never be selected. A single-row numeric answer is
> shown as a KPI figure. The user can override the choice with any chart type compatible
> with the data; incompatible types are disabled.

Evidence: `frontend/src/lib/recommendChart.js` (`MAX_PIE_SLICES = 8`,
`MAX_BAR_CATEGORIES = 30`, `MAX_SERIES = 4`); Vitest `recommendChart.test.js` (19 tests,
e.g. "picks a pie chart only when the question asks for a proportion", "does not pick pie
without proportion words").

---

## G. Algorithm 12: append-only `audit_events`

### G1. 4.1.2 Algorithm 12 (page 99-100)

**Replace with:**

```
Algorithm 12: Audit Logging
Input:  TraceId, WorkspaceId, UserId, ConnectionId, EventType, Severity, Payload, Latency
Output: Saved audit event (or null; logging never breaks the request)
1:  procedure RecordAuditEvent(...)
2:    if EventType not in the allowed list then reject
3:    Severity ← given severity or the default for EventType
                 (BLOCKED, LOGIN_FAILED, LOCKOUT, ROLE_CHANGED, CONNECTION_* → SECURITY)
4:    Payload ← Redact(Payload)        ▷ drop password/token/URI keys, mask secrets in
                                       ▷ strings, never store result rows
5:    INSERT INTO audit_events (trace_id, workspace_id, user_id, connection_id,
                                event_type, severity, payload, latency_ms, created_at)
6:    return saved row
7:  end procedure
```

> **Table and integrity rules.** `audit_events` is append-only. Database triggers reject
> every `UPDATE`, `DELETE` and `TRUNCATE` on the table with the error "audit_events is
> append-only", so neither the application nor an administrator using SQL can alter the
> history. One question produces an ordered chain of events that share one trace id:
> QUESTION → INTENT → PLAN → GENERATED → VALIDATED (→ CORRECTED → VALIDATED) → EXECUTED,
> or ending in CLARIFY, BLOCKED, PIPELINE_FAILED or EXEC_FAILED. The trace id is sent to
> the AI service in the `X-Trace-Id` header. Security events (logins, lockouts, role
> changes, connection changes) are recorded too. The Node backend is the only writer.
> Admins can filter the log by event type, severity, user, trace id and date, open the
> full journey of one trace, and export it as CSV.
>
> **Purpose:** This algorithm supports traceability, debugging, monitoring and security
> auditing, and the immutability triggers make the trail tamper-evident at the database
> level.

Evidence: `backend/src/migrations/0005-audit-events.js` (triggers `audit_no_update_delete`,
`audit_no_truncate`), `backend/src/services/audit.service.js`, `backend/src/utils/redact.js`;
Jest `audit.test.js` ("UPDATE is rejected by the trigger", "DELETE ...", "TRUNCATE ...",
"QUESTION → INTENT → PLAN → GENERATED → VALIDATED → EXECUTED, one trace id, in id
order") and `audit-api.test.js`.

### G2. 4.3.8 Audit Logging (page 108)

**Replace with:**

> **Technique Used:** Append-only audit table protected by database triggers.
>
> Every question, pipeline stage, validation verdict, execution result and security event
> (login, failed login, lockout, role change, connection change) is stored in the
> `audit_events` table with a trace id, severity (INFO, WARN, SECURITY, ERROR), workspace,
> user and a redacted JSON payload. Triggers reject UPDATE, DELETE and TRUNCATE on this
> table. Passwords, tokens and connection strings are removed from payloads, and query
> result rows are never stored. Admins can search, filter and export the log.

---

## H. 3.1.2 External Integrations: per-connection pools

**Problem.** The SDD says the AI calls go to OpenAI or Gemini, MongoDB is reached through
Mongoose, and user databases use "short-lived connections scoped to the executing query.
No persistent tunnel to the user's database is maintained between queries." The code
keeps one small connection pool per saved connection.

### H1. 3.1.2 External Integrations (page 68)

**Replace the whole subsection with:**

> DataSphere AI integrates with two kinds of external system. The first is the user's
> own PostgreSQL database. The backend keeps one connection pool (`pg.Pool`) per saved
> connection, created the first time the connection is used and reused afterwards. Each
> pool holds at most 5 connections (configurable) and closes connections idle for 30
> seconds; it is closed and rebuilt whenever the connection is edited and closed when the
> connection is deleted. Every pooled session is opened in read-only mode, and each query
> also runs inside a read-only transaction that is always rolled back (Algorithm 9).
> Credentials are decrypted only inside the backend when a pool is created. Pools for
> different connections are separate, so a slow or failing user database does not affect
> others.
>
> The second is an optional external language model. By default the AI service uses only
> the local fine-tuned model and makes no external calls. If `LLM_FALLBACK=on` and an
> OpenAI API key are configured, the AI service may call the OpenAI Chat Completions API
> once for a question that failed three local attempts; the key stays on the server, the
> answers are cached, and the number of calls per day is capped. MongoDB support is planned
> for a later version and is not part of the current implementation.

Note: an uncommitted change in progress keys each pool by the connection id plus a
fingerprint of its settings and adds a client-side query timeout (statement timeout + 5 s);
the text above stays correct.

Evidence: `backend/src/services/poolRegistry.js` (`POOL_MAX = 5`, `POOL_IDLE_MS = 30000`,
`evictPool` on edit/delete), `ai-pipeline/llm_fallback.py`; Jest `connections.test.js`
("a successful edit evicts the connection pool", "soft-deletes and evicts the pool").

---

## I. Tools and technologies

### I1. 1.9 Table 1.2: Tools and Technologies (page 14-15)

**Replace the table with:**

| Tools / Technologies | Purpose | Rationale |
|---|---|---|
| React.js 18 + React Router | Frontend single-page application: chat, connections, schema viewer, saved insights, audit log | Component-based and widely used for data-heavy interfaces |
| Tailwind CSS 3 | Styling and responsive layout | Utility-first, consistent styling without a large CSS codebase |
| Recharts 2 | Line, bar, pie and KPI visualisations | Declarative React charts; enough for the four chart types in scope |
| Node.js + Express.js 4 | Backend REST API, authentication, RBAC, connection management, execution, audit | Lightweight, non-blocking I/O for many concurrent database calls |
| PostgreSQL | System database (users, workspaces, connections, schema cache, audit log, saved insights) and the user databases queried | Mature, strong SQL support; read-only transactions enforce the safety contract |
| pg (node-postgres) 8 | Connections to user databases, per-connection pools, read-only execution | Supports config-object connections, read-only start-up options and the extended query protocol |
| Sequelize 6 + Umzug 3 | ORM for the system database; versioned migrations | Parameterised queries; every schema change is a reviewed migration file |
| JWT (jsonwebtoken) | Stateless authentication, 60-minute sessions | Carries user id, role and workspace id |
| bcryptjs | Password hashing (cost factor 12) | Slow, salted hashing resists brute force |
| Node.js `crypto` (AES-256-GCM) | Encryption of stored database passwords | Built-in authenticated encryption; detects tampering |
| Helmet, express-rate-limit, express-validator | HTTP security headers, request limiting, input validation | Standard Express hardening |
| Winston | Structured operational logging with secret redaction | Separate from the audit trail; log files rotate daily |
| Python 3.13 + FastAPI + Uvicorn | AI microservice | Python hosts the model ecosystem; FastAPI gives a small typed HTTP API |
| LangGraph | Orchestrates the pipeline stages and the correction loop as a state graph | Explicit nodes and conditional edges make the retry logic testable |
| rapidfuzz | Fuzzy matching of question words to table and column names (schema linker) | Fast, deterministic, no network |
| sqlglot | Parses SQL into a syntax tree for validation, dialect conversion and the row cap | Structural checks instead of keyword search |
| Qwen2.5-Coder-1.5B-Instruct + PEFT (LoRA) + Transformers + PyTorch | Fine-tuned NL-to-SQL model and its inference runtime | Small code model that runs on a CPU; LoRA makes fine-tuning affordable |
| TRL, Datasets, BitsAndBytes (Google Colab) | Fine-tuning the LoRA adapter (training only) | Standard Hugging Face supervised fine-tuning stack with 4-bit loading |
| Jest + Supertest, pytest, Vitest + Testing Library | Automated tests for backend, AI service and frontend | One test runner per language |
| OpenAI Chat Completions API (optional) | Last-resort SQL generator after three failed local attempts | Off by default; cached and capped |

Then add after the table:

> Planned for later versions and not used in the current implementation: MongoDB and
> Mongoose (NoSQL connections), Google Gemini API, SendGrid (e-mail for password reset
> and alerts), and react-grid-layout (drag-and-drop dashboard builder, Module 8).

### I2. 4.4 External APIs/SDKs table (page 108-111)

**Delete** the rows "Google Gemini API", "LangChain 0.2.x", "Mongoose 8.x",
"react-grid-layout 1.4.x" and "SendGrid", and **replace** the rows below. Columns as in
the SDD: Name and version | Description | Purpose of usage | Endpoint / function / class used.

| Name and version | Description | Purpose of usage | Endpoint / function / class used |
|---|---|---|---|
| LangGraph 1.1 | Stateful graph orchestration library | Structures the pipeline: linker → planner → generator → validator → corrector / fallback | `StateGraph`, `add_node()`, `add_conditional_edges()`, `compile()`, `ainvoke()` |
| sqlglot 30.22 | SQL parser and transpiler | Validator: syntax tree checks, SQLite → PostgreSQL conversion, LIMIT rewrite | `sqlglot.parse()`, `exp.*` node classes, `Expression.sql(dialect="postgres")` |
| rapidfuzz 3.14 | Fuzzy string matching | Schema linker: links question words to table and column names | `fuzz.ratio()` |
| Hugging Face Transformers 5.8 | Model loading and generation | Loads Qwen2.5-Coder-1.5B-Instruct and generates SQL | `AutoTokenizer`, `AutoModelForCausalLM`, `apply_chat_template()`, `generate()` |
| PEFT 0.19 | Parameter-efficient fine-tuning | Loads the LoRA adapter and merges it into the base model for CPU inference | `LoraConfig`, `PeftModel.from_pretrained()`, `merge_and_unload()` |
| PyTorch 2.11 | Tensor runtime | Runs the model on CPU (bfloat16) or GPU | `torch.no_grad()`, dtypes |
| TRL (SFTTrainer) | Supervised fine-tuning trainer | Trains the adapter on JSONL chat examples (Colab) | `SFTTrainer`, `SFTConfig` |
| BitsAndBytes | Quantisation library | 4-bit model loading on GPU (training and optional GPU inference) | `BitsAndBytesConfig` |
| FastAPI 0.115 + Uvicorn 0.32 | Python web framework and ASGI server | Exposes `POST /pipeline/run` and `GET /health` | `FastAPI()`, `@app.post()`, `uvicorn main:app` |
| pg 8.x | PostgreSQL client for Node.js | System DB driver for Sequelize; per-connection pools and read-only execution on user databases | `Pool`, `pool.connect()`, `client.query()` |
| Sequelize 6.x | Node.js ORM | System models: User, Role, Workspace, DatabaseConnection, SchemaCache, AuditEvent, SavedInsight | `sequelize.define()`, `Model.findOne()`, `transaction()` |
| Umzug 3.8 | Migration runner | Applies versioned schema migrations (0001 to 0007) | `new Umzug()`, `up()`, `down()` |
| React.js 18.x | Frontend UI library | Chat, connections, schema viewer, saved insights, users, audit pages | React components and hooks |
| Recharts 2.x | React charting library | Line, bar and pie charts and KPI tiles | `<LineChart>`, `<BarChart>`, `<PieChart>`, `<ResponsiveContainer>` |
| Helmet 8.x | Express security-header middleware | Secure HTTP headers | `app.use(helmet())` |
| Winston 3.x | Logging library | Structured operational logs with secret redaction and daily rotation | `logger.info()`, `logger.error()` |
| OpenAI Chat Completions API (optional) | External LLM | Optional fallback generator, off by default | `POST /v1/chat/completions` (plain HTTP via `httpx`, no SDK) |

Keep the existing rows for Tailwind CSS, Axios, bcrypt.js, jsonwebtoken, Node.js Crypto
(change "AES-256" to "AES-256-GCM"; functions `createCipheriv('aes-256-gcm', ...)`,
`getAuthTag()`, `setAuthTag()`), express-rate-limit, and Uvicorn.

Evidence: `backend/package.json`, `frontend/package.json`, `ai-pipeline/requirements.txt`,
`ai-training/requirements.txt`.

### I3. 6.2 Future Work (page 143)

**Add a subsection at the start of 6.2:**

> **Features deferred from the current version**
> The following parts of the original design are not implemented yet and are planned for
> a later version: MongoDB connections, schema extraction and aggregation pipelines
> (Mongoose); the drag-and-drop dashboard builder (Module 8, react-grid-layout), for which
> Saved Insights is the current, simpler replacement; Google OAuth login and password
> reset by e-mail (SendGrid); anomaly detection and the security panel with session
> revocation; Google Gemini as an alternative LLM provider; and cloud deployment.

---

## J. Deployment: one plan, marked post-60%

**Problem.** The SDD has three different deployment stories: OE-6 (Vercel, Render or
Railway), 4.1.1 step 6 (Vercel + Render + Railway/Supabase + MongoDB Atlas) and 4.6 (AWS
EC2, Ubuntu 22.04). None of them is deployed; the 60% version runs locally. The AI
service needs about 3 GB of RAM for the CPU model, which free tiers of Vercel/Render do
not provide, and the read-only design uses no MongoDB.

**Decision needed.** The text below keeps the AWS EC2 plan from 4.6 because it matches
OE-5 and L-5 (single server) and fits the model's memory needs. If your supervisor
prefers a different host, keep the structure and change the names.

### J1. 4.1.1 step 6 Deployment (page 94)

**Replace the table and the "Why" with:**

> **What (planned, after the 60% evaluation):** the system will be deployed on a single
> server (see 4.6). For the 60% evaluation all components run on one development
> machine: the React build served by Vite, the Node.js backend, the FastAPI AI service
> and PostgreSQL.
>
> **Why:** a single server matches the single-node constraint (L-5), keeps the AI service
> on a private network address next to the backend, and gives the CPU model the memory it
> needs.

### J2. 2.2 OE-6 (page 19)

**Replace with:**

> OE-6: After the 60% evaluation the application will be deployed to a single cloud
> virtual machine (Section 4.6). The current version runs on a local machine.

### J3. 4.6 Deployment (page 115)

**Replace with:**

> **Status: planned for after the 60% evaluation. The system is not deployed at the time
> of writing.**
>
> The planned deployment uses one Amazon EC2 virtual machine running Ubuntu Server 22.04
> LTS, with at least 2 vCPUs and 8 GB of RAM (the CPU model needs about 3 GB).
>
> - Nginx serves the built React frontend and acts as a reverse proxy for the Node.js
>   backend, terminating HTTPS with a TLS certificate.
> - The Node.js backend and the FastAPI AI service run as system services. The AI service
>   listens only on the local interface and accepts requests that carry the internal
>   service key.
> - PostgreSQL on the same machine holds the system database; migrations are applied
>   with `npm run migrate` before each release.
> - Secrets (`JWT_SECRET`, `ENCRYPTION_KEY`, `AI_SERVICE_SECRET`, database password) are
>   provided as environment variables and are never committed.
> - The fine-tuned adapter (checkpoint folder) is copied to the server separately; model
>   weights are not stored in the repository.

---

## K. 3.3.2 Backend Layer: remove template text

**Problem.** The first bullet is text from another project's template: "Components: REST
API Services, Admin & Dispute Management, Contract & Milestone Management,
Authentication & Authorization, Project & Bidding Management, Gig Marketplace
Management, AI Project Intelligence Engine, KYC & Verification Service, Escrow & Payment
System. (Note: Adapted to DataSphere) ->". It also says the AI pipeline uses LangChain.

### K1. 3.3.2 Backend Layer (page 74)

**Replace the paragraph and both bullets with:**

> Operating on Node.js/Express, this layer is the central API gateway. It authenticates
> every request, enforces role-based access control and workspace scoping, and routes
> traffic to its services. The AI pipeline runs as a separate Python service
> (FastAPI/LangGraph) that the backend calls with an internal service key, which keeps SQL
> generation isolated from credential handling and query execution.
>
> - **Components:** REST API (Express), Authentication and RBAC middleware, Workspace and
>   User management, Connection and Schema service (testing, privilege check, schema
>   extraction and refresh), Credential encryption (AES-256-GCM), Read-only Execution
>   service (per-connection pools), Audit service, Saved Insights service, and the AI
>   service client.

---

## L. Small fixes in the front matter

### L1. Abbreviations table (page vi)

**Problem.** The meanings are shifted down by one row (SDK = Hyper Text Transfer
Protocol, API = User Interface, and so on), and "AI" has no meaning on its line.

**Replace the table with** (the first six rows fix the shift; the rest are terms used in
the new text):

| Abbreviation | Meaning |
|---|---|
| SDK | Software Development Kit |
| HTTP | Hyper Text Transfer Protocol |
| API | Application Programming Interface |
| UI | User Interface |
| UX | User Experience |
| AI | Artificial Intelligence |
| AES-GCM | Advanced Encryption Standard in Galois/Counter Mode |
| AST | Abstract Syntax Tree |
| EX | Execution Accuracy |
| FK | Foreign Key |
| JWT | JSON Web Token |
| LoRA | Low-Rank Adaptation |
| NL2SQL | Natural Language to SQL |
| RBAC | Role-Based Access Control |
| SQL | Structured Query Language |

### L2. Supervisor name and title (cover page i, certificate page iii, acknowledgement page v)

**Problem.** The name appears as "Mr. Tanveer Ahmad" (cover), "Tanveer Ahmed" and "Dr
Tanveer Ahmad" (certificate) and "Sir Tanveer Ahmad" (acknowledgement).

**Decision needed:** confirm the spelling and title with the department. Assuming
"Ahmad" and the title "Dr." are correct (two of the four occurrences), the certificate
sentence becomes:

> ... under the supervision of Dr. Tanveer Ahmad and that in his opinion; it is fully
> adequate, in scope and quality for the degree of Bachelors of Science in Software
> Engineering.

Use the same form on the cover ("Supervisor: Dr. Tanveer Ahmad") and in the
acknowledgement ("our project supervisor Dr. Tanveer Ahmad").

### L3. Acknowledgement (page v)

**Replace** "We are grateful to her for his encouragement and continual help during this
work." **with** "We are grateful to him for his encouragement and continual help during
this work."

### L4. Other typing errors seen while checking

| Location | Text | Correction |
|---|---|---|
| Cover page and title page | "Muhmmad Umer Tariq" | "Muhammad Umer Tariq" |
| 1.9 Table 1.2, React row | "adapted sfor modern" | "adapted for modern" |
| List of figures / 2.4 | "Figure 1.2: Use Case Diagram of Employees" | "Figure 2.2 ..." (see A6) |
| List of figures, Figure 3.9 / 3.10 | "Naturl language", "Query validiation" | "Natural language", "Query validation" |
| 3.4.1.1 heading | "Activity Digrams" | "Activity Diagrams" |
| Table of contents | "4.2.1 4.2.1 Dataset Used" | "4.2.1 Dataset Used" |
| Table of contents | "4.1 Deployment ... 115" | "4.6 Deployment ... 115" |

---

## M. Further contradictions found while checking (not on the plan's checklist)

These are places where the SDD describes something the code does not do. Suggested text
is given where it is short; the rest need a decision about how much of the original
design to keep as "planned".

### M1. Chapter 4 introduction (page 89-90)

**Problem.** "MongoDB dashboard storage" and "MongoDB for dashboard configurations",
"LangChain/LangGraph". There is no MongoDB; saved insights are stored in PostgreSQL
(`saved_insights`); LangChain is not used.

**Replace the second paragraph with:**

> The implementation follows a modular architecture consisting of a React.js frontend
> (Tailwind CSS, Recharts), a Node.js/Express backend, a PostgreSQL system database that
> also stores the audit log and saved insights, and a Python FastAPI AI service that runs
> a LangGraph pipeline around a locally hosted, fine-tuned Qwen2.5-Coder model.

### M2. Table 3.1 Technologies and Services (page 71-72), 3.1.1.1 and 3.1.3

**Problem.** Lists Chart.js, LangChain, "OpenAI API (GPT-4), Google Gemini API",
MongoDB, "Winston Morgan", a "Drag-Drop Dashboard Builder" and "WebSocket streams" for
the audit log. None of Chart.js, LangChain, Gemini, MongoDB, Morgan, a drag-and-drop
builder or WebSockets is used. In 3.1.1.1 and 3.1.3 replace "Recharts and Chart.js" with
"Recharts", and replace the four workspaces "Chat Workspace, Dashboards panel, Data
Connections panel, Settings panel" with "AI Chat, Saved Insights, Connections, Users
(Admin) and Audit Log (Admin)". In Table 3.1, use the technologies of I1 and describe the
audit log as "an append-only PostgreSQL table viewed through a filterable page with CSV
export".

### M3. 3.5.1 System Data (page 85-86) and 3.5.2

**Problem.** Lists entities Dashboard, Widget, QueryLog, IntentTrace, SystemAlert and
FileExport, and `encryptedURI`. The real system tables are `users`, `roles`,
`workspaces`, `database_connections` (with `encrypted_password`, no URI), `schema_cache`
(schema JSON + SHA-256 hash), `audit_events` and `saved_insights`
(`backend/src/migrations/0001` to `0007`). The intent trace is stored as the INTENT/PLAN
payloads of `audit_events`. 3.5.2 should drop "Mongoose (for MongoDB)" and the "File
Storage System"; CSV exports are generated on request and not stored. The ERD in 3.5.4
must be redrawn to match.

### M4. 4.1.1 step 4 and the "Dataset Used" table (page 92 and 100)

**Problem.** Says "Spider + BIRD dataset" and shows the debug-run metrics (global step 25).
The trained adapter used Spider only (`train.jsonl` = Spider `train_spider.json`, 7,000
examples); `prepare_bird.py` exists but no BIRD file was produced. Replace the dataset
row with "Spider (7,000 training examples)" and replace the metric tables with the ones
in [SDD_4_2_RESULTS.md](SDD_4_2_RESULTS.md). Also: the SDD says duplicate training
samples were removed, but `train.jsonl` contains 8 exact duplicate lines (6,992 unique of
7,000); either remove that claim or say "duplicates were not removed in this run".

### M5. 4.3.1 Authentication (page 106)

**Problem.** "optional OAuth/SSO support". Not implemented. Replace with "JWT-based
authentication (60-minute tokens) and BCrypt password hashing (cost 12). After five
wrong passwords an account is locked for 15 minutes. Google OAuth is planned for a later
version." Evidence: `backend/src/controllers/auth.controller.js` (`MAX_LOGIN_ATTEMPTS = 5`,
`LOCKOUT_MS = 15 min`), Jest "lockout after 5 failures → 423".

### M6. 4.3.6 rate limiting (page 107)

**Problem.** "rate limiting ... on authentication and sensitive endpoints". At commit
`43bb3f3` the code has one global limit of 100 requests per 15 minutes per client for all
routes (`backend/src/app.js`), plus the per-account login lockout. An uncommitted change
in progress (`backend/src/middleware/rateLimits.js`) replaces it with a general limit of
1,000 requests per 15 minutes per IP on `/api` and a stricter limit of 20 attempts per
15 minutes per IP and e-mail on login and registration. Once that change is committed,
use: "A general limit of 1,000 API requests per 15 minutes per client, and a stricter
limit of 20 login or registration attempts per 15 minutes per client and e-mail address,
in addition to the 15-minute account lockout after five wrong passwords." If it is not
committed, describe the single 100-per-15-minutes limit instead.

### M7. Algorithm 5 (page 96) and Algorithm 11 (page 99)

**Problem.** Algorithm 5 has a MongoDB branch and takes an encrypted URI; Algorithm 11
saves dashboard widgets with layouts and version history. Neither exists. Suggested
replacements:

- Algorithm 5: drop the MongoDB branch (move it to future work); the PostgreSQL branch
  reads tables and columns from `information_schema`, primary and foreign keys from
  `pg_catalog.pg_constraint` (because `information_schema` hides keys from a SELECT-only
  role), row estimates from `pg_class.reltuples`, and stores the schema with a SHA-256
  hash so that a refresh can report "No changes" (`backend/src/services/schemaExtractor.js`).
- Algorithm 11 becomes "Pin Saved Insight": requires `insights:pin`; the trace must have
  an APPROVED query in the caller's workspace; the question and connection are taken from
  the trace, not from the request; the title and chart configuration are stored; result
  rows are never stored; INSIGHT_SAVED is audited. Opening an insight re-runs the
  approved SQL on live data (Algorithm 9). Evidence: `backend/src/controllers/insight.controller.js`,
  Jest `insights.test.js`.

### M8. CI-2 (page 65): TLS to user databases

**Problem.** "enforce SSL/TLS encryption where supported". The code turns SSL on by
default for known cloud hosts and lets the Admin switch it on, but uses
`rejectUnauthorized: false` (`backend/src/services/connectionConfig.js`), so the traffic
is encrypted but the server certificate is not verified. Either state this ("traffic to
cloud databases is encrypted with TLS; certificate verification is planned") or change
the code before claiming verified TLS.

### M9. KPIs and NFRs that the measured results do not meet

Not a text error, but examiners will compare them with 4.2: REL-2 (90% valid SQL) and
AI-assistance BO-2 (>95% valid syntax) against 94% approved on pg_test; BO-4 (>80% of
errors auto-fixed) against 6 of 9 (67%); PER-1 (6 s generation) and BO-8 (10 s
end to end) against about 15 to 40 s per question on a CPU. Either keep them as targets
and say so in 4.2 (as [SDD_4_2_RESULTS.md](SDD_4_2_RESULTS.md) does), or adjust them.

### M10. 6.1 Conclusion (page 142-143)

**Problem.** Mentions MongoDB query generation, dashboards and widgets, and "the system
depends on internet connectivity for AI API interaction". Replace the dependency
sentence with "In addition, SQL generation on a CPU-only server takes tens of seconds
per question, and very large datasets may increase query latency." and refer to Saved
Insights instead of dashboards and widgets.
