"""
M5 SQL validator (plan step 3.1).

Every SQL string the generator produces passes through validate_sql() before it can
reach a database. The SQL is parsed into a syntax tree with sqlglot instead of being
searched for keywords, so a column called created_at no longer looks like a CREATE.

Verdicts:
    APPROVED -- one read-only query that matches the schema. The SQL comes back in
                PostgreSQL dialect with a row cap (LIMIT 1000).
    FIXABLE  -- syntax error, unknown table or unknown column. The errors are written
                as hints the corrector can feed back to the generator.
    BLOCKED  -- anything that is not a single read query (writes, DDL, stacked
                statements, row locks, session/admin commands, dangerous functions).
                Never retried; the caller logs it as a SECURITY event.

Non-SELECT statements are always BLOCKED, including harmless ones such as SHOW,
EXPLAIN or VALUES: the product only ever needs SELECT, and an allowlist is easier to
reason about than a growing denylist.

Tested with sqlglot 30.22.0 (expression class names change between major versions).
"""
import difflib
import re

import sqlglot
from sqlglot import exp
from sqlglot.dialects.dialect import Dialect
from sqlglot.errors import OptimizeError, SqlglotError, TokenError
from sqlglot.optimizer.qualify import qualify
from sqlglot.tokens import TokenType

ROW_CAP = 1000
SQLGLOT_VERSION = sqlglot.__version__

# ── Safety rules ─────────────────────────────────────────
# Statement / clause node types that must never appear anywhere in the tree.
FORBIDDEN = tuple(getattr(exp, n) for n in (
    "Insert", "Update", "Delete", "Merge", "Drop", "Create", "Alter", "AlterTable",
    "TruncateTable", "Command", "Grant", "Revoke", "Copy", "Set", "Comment",
    "Transaction", "Commit", "Rollback", "Analyze", "Use", "Pragma", "Kill",
    "LoadData", "Cache", "Uncache", "Refresh", "Describe", "Show", "Summarize",
    "Declare", "Attach", "Detach", "Install", "Export") if hasattr(exp, n))

QUERY_TYPES = (exp.Select, exp.SetOperation)   # SetOperation = UNION / EXCEPT / INTERSECT

# First keyword of a statement that is never a read query. Checked on the raw tokens,
# so it also catches statements sqlglot cannot parse (e.g. SECURITY LABEL, IMPORT).
WRITE_LEADS = frozenset({
    "INSERT", "UPDATE", "DELETE", "MERGE", "UPSERT", "REPLACE", "DROP", "CREATE",
    "ALTER", "TRUNCATE", "RENAME", "GRANT", "REVOKE", "COPY", "CALL", "DO", "EXEC",
    "EXECUTE", "PREPARE", "DEALLOCATE", "LOCK", "UNLOCK", "VACUUM", "ANALYZE",
    "ANALYSE", "CLUSTER", "REINDEX", "REFRESH", "CHECKPOINT", "DISCARD", "RESET",
    "SET", "SHOW", "COMMENT", "SECURITY", "IMPORT", "LOAD", "LISTEN", "NOTIFY",
    "UNLISTEN", "BEGIN", "START", "COMMIT", "END", "ROLLBACK", "ABORT", "SAVEPOINT",
    "RELEASE", "EXPLAIN", "DECLARE", "FETCH", "MOVE", "CLOSE", "REASSIGN", "ATTACH",
    "DETACH", "PRAGMA", "USE", "KILL", "TABLE", "VALUES",
})

# Functions with side effects, file/network access, or that can stall the server.
DENY_FUNCS = frozenset({
    "pg_sleep", "pg_sleep_for", "pg_sleep_until", "pg_read_file", "pg_read_binary_file",
    "pg_ls_dir", "pg_stat_file", "lo_import", "lo_export", "loread", "lowrite",
    "dblink", "dblink_exec", "set_config", "pg_terminate_backend", "pg_cancel_backend",
    "pg_reload_conf", "pg_rotate_logfile", "pg_switch_wal", "pg_promote", "pg_notify",
    "nextval", "setval", "query_to_xml", "query_to_xml_and_xmlschema", "cursor_to_xml",
    "table_to_xml", "schema_to_xml", "database_to_xml",
})
# Whole families (dblink_connect, pg_advisory_xact_lock_shared, lo_unlink, ...).
DENY_PREFIXES = (
    "dblink", "pg_advisory", "pg_try_advisory", "lo_", "pg_read_", "pg_ls_", "pg_file_",
    "pg_create_", "pg_drop_", "pg_replication_", "pg_logical_", "pg_backup_",
    "pg_start_backup", "pg_stop_backup", "pg_stat_reset", "pg_wal_replay_",
)

# Whole groups of server-administration / introspection functions, matched by name.
# pg_* covers backend signalling, advisory locks, file access, stats and replication;
# the *_xml* / ts_stat / ts_rewrite family runs SQL passed in as a string, which the
# validator cannot inspect.
DENY_NAME_PATTERN = re.compile(
    r"^(?:pg_|txid_|.*xml|ts_stat$|ts_rewrite$|current_setting$|(?:current_)?version$|inet_(?:server|client)_)"
)

# Functions sqlglot does not model (they parse as Anonymous) that are allowed. Every
# other unrecognised function is FIXABLE: the generator retries, nothing executes.
# Standard functions sqlglot does model (SUM, DATE_TRUNC, LOWER, ...) never reach this list.
SAFE_ANONYMOUS_FUNCS = frozenset({
    "age", "date_part", "date_bin", "make_date", "make_time", "make_timestamp", "make_timestamptz",
    "make_interval", "justify_days", "justify_hours", "justify_interval", "isfinite",
    "to_char", "to_date", "to_timestamp", "to_number", "now", "current_date", "clock_timestamp",
    "initcap", "split_part", "btrim", "ltrim", "rtrim", "lpad", "rpad", "translate", "strpos",
    "position", "left", "right", "length", "char_length", "character_length", "octet_length",
    "concat", "concat_ws", "replace", "reverse", "repeat", "starts_with", "regexp_replace",
    "regexp_matches", "regexp_match", "regexp_count", "regexp_substr", "string_to_array",
    "array_to_string", "array_length", "cardinality", "unnest", "array_agg", "string_agg",
    "json_agg", "jsonb_agg", "json_build_object", "jsonb_build_object", "to_json", "to_jsonb",
    "round", "trunc", "abs", "ceil", "ceiling", "floor", "sign", "sqrt", "cbrt", "power", "exp",
    "ln", "log", "log10", "mod", "div", "gcd", "lcm", "width_bucket", "pi", "degrees", "radians",
    "greatest", "least", "nullif", "coalesce", "num_nulls", "num_nonnulls",
    "stddev", "stddev_pop", "stddev_samp", "variance", "var_pop", "var_samp", "corr",
    "covar_pop", "covar_samp", "regr_slope", "regr_intercept", "regr_r2", "bool_and", "bool_or",
    "every", "mode", "percentile_cont", "percentile_disc", "generate_series",
    "row_number", "rank", "dense_rank", "percent_rank", "cume_dist", "ntile",
    "lag", "lead", "first_value", "last_value", "nth_value",
})

# Functions that only exist in SQLite (Spider-trained output). Their presence triggers
# a SQLite -> PostgreSQL transpile; any that survive the transpile are FIXABLE.
SQLITE_ONLY_FUNCS = frozenset({
    "strftime", "julianday", "datetime", "unixepoch", "printf", "typeof",
    "last_insert_rowid", "randomblob", "total_changes", "changes", "sqlite_version",
})

# PostgreSQL reserved words that must be quoted when used as identifiers.
PG_RESERVED = frozenset({
    "all", "analyse", "analyze", "and", "any", "array", "as", "asc", "asymmetric",
    "both", "case", "cast", "check", "collate", "column", "constraint", "create",
    "current_catalog", "current_date", "current_role", "current_time",
    "current_timestamp", "current_user", "default", "deferrable", "desc", "distinct",
    "do", "else", "end", "except", "false", "fetch", "for", "foreign", "from", "grant",
    "group", "having", "in", "initially", "intersect", "into", "lateral", "leading",
    "limit", "localtime", "localtimestamp", "not", "null", "offset", "on", "only", "or",
    "order", "placing", "primary", "references", "returning", "select", "session_user",
    "some", "symmetric", "table", "then", "to", "trailing", "true", "union", "unique",
    "user", "using", "variadic", "when", "where", "window", "with",
})

_SIMPLE_IDENT = re.compile(r"[a-z_][a-z0-9_$]*")


# ── Schema helpers ───────────────────────────────────────
def schema_for_validator(schema_json) -> dict:
    """
    Converts the backend's cached schema {tables:[{name, columns:[{name,type,...}]}]}
    into the flat {table: {column: type}} mapping the validator uses.
    An already-flat mapping (or {table: [column, ...]}) is returned as a flat dict.
    """
    if not schema_json:
        return {}
    if isinstance(schema_json, dict) and isinstance(schema_json.get("tables"), list):
        flat = {}
        for table in schema_json["tables"]:
            name = (table or {}).get("name")
            if not name:
                continue
            flat[str(name)] = {
                str(col["name"]): str(col.get("type") or "text")
                for col in table.get("columns", []) or []
                if isinstance(col, dict) and col.get("name")
            }
        return flat
    if isinstance(schema_json, dict):
        flat = {}
        for name, cols in schema_json.items():
            if isinstance(cols, dict):
                flat[str(name)] = {str(c): str(t or "text") for c, t in cols.items()}
            elif isinstance(cols, (list, tuple)):
                flat[str(name)] = {str(c): "text" for c in cols}
        return flat
    return {}


def _normalise_schema(schema) -> dict:
    """{lower_table: {"name": original, "cols": {lower_col: original}}} (case-insensitive lookups)."""
    norm = {}
    for table, cols in schema_for_validator(schema).items():
        norm[table.lower()] = {"name": table, "cols": {c.lower(): c for c in cols}}
    return norm


# ── Result helpers ───────────────────────────────────────
def _result(status, errors, trace, sql=None) -> dict:
    return {"status": status, "sql": sql if status == "APPROVED" else None,
            "errors": list(errors), "trace": list(trace)}


def _blocked(error, trace):
    trace.append(f"blocked: {error}")
    return _result("BLOCKED", [error], trace)


def _fixable(errors, trace):
    return _result("FIXABLE", errors, trace)


# ── Lexical pre-check (runs before parsing) ──────────────
def _tokenize(sql):
    for dialect in ("postgres", "sqlite"):
        try:
            return Dialect.get_or_raise(dialect).tokenize(sql)
        except TokenError:
            continue
    return None


def _lexical_check(sql, trace):
    """
    Splits the raw tokens on ';'. More than one statement, or a statement whose first
    keyword is never a read, is BLOCKED here -- even if sqlglot cannot parse it.
    Returns a BLOCKED result, or None to continue.
    """
    tokens = _tokenize(sql)
    if tokens is None:
        # Cannot even tokenise (e.g. an unterminated string). Fail closed on anything
        # that looks like a second statement; otherwise the parser reports FIXABLE.
        stripped = re.sub(r"--[^\n]*|/\*.*?\*/", " ", sql, flags=re.S)
        if re.search(r";\s*\S", stripped):
            return _blocked("Exactly one statement is allowed", trace)
        return None

    statements, current = [], []
    for tok in tokens:
        if tok.token_type == TokenType.SEMICOLON:
            if current:
                statements.append(current)
            current = []
        else:
            current.append(tok)
    if current:
        statements.append(current)

    if len(statements) > 1:
        return _blocked(f"Exactly one statement is allowed (found {len(statements)})", trace)
    # U&"\0070g_sleep" spells pg_sleep with escapes, hiding it from the function check
    for a, b, c in zip(tokens, tokens[1:], tokens[2:]):
        if (a.text.upper() == "U" and b.token_type == TokenType.AMP
                and a.end + 1 == b.start and b.end + 1 == c.start):
            return _blocked("Unicode-escaped identifiers (U&\"...\") are not allowed", trace)
    for statement in statements:
        lead = next((t for t in statement if t.token_type != TokenType.L_PAREN), None)
        if lead is not None and lead.text.upper() in WRITE_LEADS:
            return _blocked(f"Only SELECT is allowed, got {lead.text.upper()}", trace)
    return None


# ── Parsing ──────────────────────────────────────────────
def _func_names(node) -> set:
    names = {node.sql_name().lower()}
    this = node.args.get("this")
    if isinstance(this, str):                         # Anonymous / AnonymousAggFunc
        names.add(this.lower())
    elif isinstance(this, exp.Identifier) and isinstance(node, (exp.Anonymous, exp.AnonymousAggFunc)):
        names.add(this.this.lower())                  # quoted call: "pg_sleep"(5)
    return names


def _has_sqlite_funcs(trees) -> bool:
    return any(_func_names(f) & SQLITE_ONLY_FUNCS
               for t in trees for f in t.find_all(exp.Func))


def _parse(sql, dialect):
    return [s for s in sqlglot.parse(sql, read=dialect)
            if s is not None and not isinstance(s, exp.Semicolon)]


def _parse_any(sql, trace):
    """
    Parses as PostgreSQL. Spider-trained output is often SQLite-flavoured, so on a parse
    error -- or when SQLite-only functions show up -- it is re-read as SQLite and
    transpiled. Returns (statements, error_message).
    """
    pg_stmts, pg_error = None, None
    try:
        pg_stmts = _parse(sql, "postgres")
    except SqlglotError as e:
        pg_error = e
    if pg_stmts is not None and not _has_sqlite_funcs(pg_stmts):
        return pg_stmts, None

    try:
        lite_stmts = _parse(sql, "sqlite")
        trace.append("transpiled sqlite -> postgres")
        return lite_stmts, None
    except SqlglotError:
        if pg_stmts is not None:
            return pg_stmts, None
    return None, _syntax_message(pg_error)


def _syntax_message(error):
    """Readable one-line syntax error (sqlglot embeds class and token reprs)."""
    details = getattr(error, "errors", None) or []
    if not details:
        return f"Syntax error: {str(error).splitlines()[0]}"
    first = details[0]
    text = str(first.get("description") or "invalid SQL")
    text = re.sub(r"<class '[\w.]*?(\w+)'>", r"\1", text)
    text = re.sub(r"<Token token_type: TokenType\.\w+, text: ([^,]*),[^>]*>", r"'\1'", text)
    where = f" at line {first['line']}, col {first['col']}" if first.get("line") else ""
    near = f" near '{first['highlight']}'" if first.get("highlight") else ""
    return f"Syntax error{where}{near}: {text}"


# ── Read-only check ──────────────────────────────────────
def _safety_error(tree):
    """Walks every node; returns the first reason the tree is not read-only, else None."""
    for node in tree.walk():
        if isinstance(node, FORBIDDEN):
            return f"Write operation inside query: {node.key.upper()}"
        if isinstance(node, exp.Into) or (isinstance(node, exp.Select) and node.args.get("into")):
            return "SELECT INTO creates a table"
        if isinstance(node, exp.Lock) or (isinstance(node, exp.Select) and node.args.get("locks")):
            return "Row-locking clause (FOR UPDATE / FOR SHARE) is not allowed"
        if isinstance(node, exp.Func):
            for name in _func_names(node):
                if name in DENY_FUNCS or name.startswith(DENY_PREFIXES) or DENY_NAME_PATTERN.match(name):
                    return f"Function not allowed: {name}"
    return None


def _unwrap(tree):
    # "(SELECT ...)" parses as an unaliased Subquery around the real query
    while isinstance(tree, exp.Subquery) and not tree.alias and isinstance(tree.this, exp.Query):
        tree = tree.this
    return tree


def _single_query(stmts, trace):
    """Returns (tree, None) for exactly one read query, else (None, BLOCKED result)."""
    if len(stmts) != 1:
        return None, _blocked(f"Exactly one statement is allowed (found {len(stmts)})", trace)
    tree = _unwrap(stmts[0])
    if not isinstance(tree, QUERY_TYPES):
        return None, _blocked(f"Only SELECT is allowed, got {tree.key.upper()}", trace)
    return tree, None


# ── Dialect checks (FIXABLE) ─────────────────────────────
def _dialect_errors(tree):
    errors = []
    for func in tree.find_all(exp.Anonymous, exp.AnonymousAggFunc):
        name = next(iter(_func_names(func) - {func.sql_name().lower()}), func.sql_name().lower())
        if name not in SAFE_ANONYMOUS_FUNCS and name not in SQLITE_ONLY_FUNCS:
            errors.append(f"Function '{name}' is not on the list of allowed analytical functions")
    for func in tree.find_all(exp.Func):
        bad = _func_names(func) & SQLITE_ONLY_FUNCS
        if bad:
            errors.append(f"Function '{sorted(bad)[0]}' does not exist in PostgreSQL")
    for collate in tree.find_all(exp.Collate):
        if collate.expression.name.lower() == "nocase":
            errors.append("COLLATE NOCASE is SQLite-only; use ILIKE or LOWER() instead")
    return list(dict.fromkeys(errors))


# ── Schema checks (FIXABLE) ──────────────────────────────
def _cte_names(tree) -> set:
    return {c.alias_or_name.lower() for c in tree.find_all(exp.CTE)}


def _real_tables(tree, ctes):
    """exp.Table nodes that name a relation (not a table function or a CTE reference)."""
    for t in tree.find_all(exp.Table):
        if not isinstance(t.this, exp.Identifier):
            continue
        if not t.db and not t.catalog and t.name.lower() in ctes:
            continue
        yield t


def _table_errors(tree, norm):
    errors = []
    for t in _real_tables(tree, _cte_names(tree)):
        name = t.name.lower()
        foreign_schema = t.catalog or (t.db and t.db.lower() != "public")
        if name in norm and not foreign_schema:
            continue
        label = t.sql(dialect="postgres", comments=False).split(" AS ")[0]
        hint = None if foreign_schema else difflib.get_close_matches(name, list(norm), n=1)
        errors.append(f"Unknown table '{label}'"
                      + (f" (did you mean '{norm[hint[0]]['name']}'?)" if hint else ""))
    return list(dict.fromkeys(errors))


def _referenced(tree, norm):
    """Schema keys (lower) of the tables the query reads, in order of appearance."""
    seen = []
    for t in _real_tables(tree, _cte_names(tree)):
        if t.name.lower() in norm and t.name.lower() not in seen:
            seen.append(t.name.lower())
    return seen


def _column_error(message, tree, norm):
    """Turns a sqlglot qualify() error into a hint the generator can act on."""
    m = (re.search(r"Column '([^']+)' could not be resolved(?: for table: '([^']+)')?", message)
         or re.search(r"Unknown column: (\S+)", message))
    if not m:
        return f"Schema mismatch: {message}"
    col = m.group(1).lower()
    qualifier = m.group(2) if m.re.groups > 1 else None
    used = _referenced(tree, norm)
    owners = [norm[t]["name"] for t in used if col in norm[t]["cols"]]

    if qualifier and owners:
        return f"Unknown table or alias '{qualifier}' for column '{col}'"
    if not qualifier and len(owners) > 1:
        return (f"Ambiguous column '{col}' (exists in {', '.join(owners)}); "
                f"qualify it with a table name or alias")

    candidates = {c: norm[t]["cols"][c] for t in used for c in norm[t]["cols"]}
    hint = difflib.get_close_matches(col, list(candidates), n=1)
    error = f"Unknown column '{col}'" + (f" (did you mean '{candidates[hint[0]]}'?)" if hint else "")
    outside = [f"{norm[t]['name']}.{norm[t]['cols'][col]}" for t in norm if t not in used and col in norm[t]['cols']]
    if outside:
        error += '; real column on omitted table: ' + ', '.join(outside) + '; join its owner through declared foreign keys'
    if used:
        error += "; available: " + "; ".join(
            f"{norm[t]['name']}({', '.join(norm[t]['cols'].values())})" for t in used)
    quoted = any(c.this.quoted and c.name.lower() == col and col not in candidates
                 for c in tree.find_all(exp.Column) if isinstance(c.this, exp.Identifier))
    if quoted:
        error += "; double quotes mark identifiers in PostgreSQL, use single quotes for text"
    return error


def _column_errors(tree, norm):
    # Identifiers are compared case-insensitively: lower-case a copy of the tree and
    # the schema (quoted flags kept), so "Orders", ORDERS and orders all resolve.
    lowered = tree.copy()
    for ident in lowered.find_all(exp.Identifier):
        ident.set("this", ident.this.lower())
    lower_schema = {t: {c: "text" for c in info["cols"]} for t, info in norm.items()}
    try:
        qualify(lowered, schema=lower_schema, dialect="postgres", validate_qualify_columns=True)
    except OptimizeError as e:
        return [_column_error(str(e), tree, norm)]
    except SqlglotError as e:                     # fail closed on unexpected optimiser errors
        return [f"Schema check failed: {e}"]
    return []


# ── Output shaping ───────────────────────────────────────
def _needs_quote(name) -> bool:
    return not _SIMPLE_IDENT.fullmatch(name) or name in PG_RESERVED


def _set_ident(node, key, spelling):
    ident = node.args.get(key)
    if not isinstance(ident, exp.Identifier):
        return
    if ident.this != spelling or (not ident.quoted and _needs_quote(spelling)):
        node.set(key, exp.to_identifier(spelling, quoted=_needs_quote(spelling)))


def _restore_identifiers(tree, norm):
    """
    PostgreSQL folds unquoted names to lower case, so the approved SQL spells every
    table/column exactly as the schema does (quoting where needed) and quotes reserved
    words. Aliases defined in the query are left alone.
    """
    ctes = _cte_names(tree)
    aliases = {a.alias.lower() for a in tree.find_all(exp.Alias) if a.alias}
    table_aliases = set()
    for ta in tree.find_all(exp.TableAlias):
        if ta.name:
            table_aliases.add(ta.name.lower())
        aliases |= {c.name.lower() for c in ta.columns}

    used = _referenced(tree, norm)
    spellings = {}
    for t in used:
        for low, orig in norm[t]["cols"].items():
            spellings.setdefault(low, set()).add(orig)

    for t in _real_tables(tree, ctes):
        if t.name.lower() in norm:
            _set_ident(t, "this", norm[t.name.lower()]["name"])
    for col in tree.find_all(exp.Column):
        if isinstance(col.this, exp.Identifier):
            low = col.this.this.lower()
            if low not in aliases and len(spellings.get(low, ())) == 1:
                _set_ident(col, "this", next(iter(spellings[low])))
        qual = col.args.get("table")
        if isinstance(qual, exp.Identifier):
            low = qual.this.lower()
            if low in norm and low not in table_aliases and low not in ctes:
                _set_ident(col, "table", norm[low]["name"])

    for ident in tree.find_all(exp.Identifier):
        if not ident.quoted and ident.this.lower() in PG_RESERVED:
            ident.set("this", ident.this.lower())
            ident.set("quoted", True)
    return tree


def _int_literal(node):
    if isinstance(node, exp.Literal) and not node.is_string and node.this.isdigit():
        return int(node.this)
    return None


def _apply_row_cap(tree, trace):
    """Adds LIMIT 1000, caps a bigger literal LIMIT/FETCH, wraps everything else."""
    if isinstance(tree, exp.Select):
        limit = tree.args.get("limit")
        if limit is None:
            trace.append(f"added LIMIT {ROW_CAP}")
            return tree.limit(ROW_CAP)
        if isinstance(limit, exp.Limit):
            n, key = _int_literal(limit.expression), "expression"
        elif isinstance(limit, exp.Fetch) and not (limit.args.get("limit_options")
                                                   and limit.args["limit_options"].args.get("percent")):
            count = limit.args.get("count")
            n, key = (1 if count is None else _int_literal(count)), "count"
        else:
            n, key = None, None
        if n is not None:
            if n > ROW_CAP:
                limit.set(key, exp.Literal.number(ROW_CAP))
                trace.append(f"capped LIMIT {n} -> {ROW_CAP}")
            else:
                trace.append(f"kept LIMIT {n}")
            return tree
    trace.append(f"wrapped with LIMIT {ROW_CAP}")
    return exp.select("*").from_(tree.subquery("q")).limit(ROW_CAP)


# ── Public entry point ───────────────────────────────────
def validate_sql(sql: str, schema: dict) -> dict:
    """
    schema: {"orders": {"id": "int", "total": "numeric"}, ...} or the backend cached
    shape {tables:[{name, columns:[{name, type}]}]}.
    Returns {status, sql (APPROVED only, PostgreSQL), errors: [str], trace: [str]}.
    """
    trace = []
    if not isinstance(sql, str) or not sql.strip():
        return _fixable(["Empty query"], trace)
    sql = sql.strip()

    blocked = _lexical_check(sql, trace)
    if blocked:
        return blocked

    stmts, syntax_error = _parse_any(sql, trace)
    if syntax_error:
        return _fixable([syntax_error], trace)
    if not stmts:
        return _fixable(["Empty query"], trace)
    tree, blocked = _single_query(stmts, trace)
    if blocked:
        return blocked

    reason = _safety_error(tree)
    if reason:
        return _blocked(reason, trace)
    trace.append("read-only check passed")

    dialect_errors = _dialect_errors(tree)
    if dialect_errors:
        return _fixable(dialect_errors, trace)

    norm = _normalise_schema(schema)
    errors = _table_errors(tree, norm) or _column_errors(tree, norm)
    if errors:
        return _fixable(errors, trace)
    trace.append("schema check passed")

    tree = _apply_row_cap(_restore_identifiers(tree, norm), trace)
    approved = tree.sql(dialect="postgres", pretty=True, comments=False)

    # Defence in depth: what we hand back must itself re-parse as one read-only query.
    try:
        recheck, _ = _single_query(_parse(approved, "postgres"), [])
    except SqlglotError:
        recheck = None
    if recheck is None or _safety_error(recheck):
        return _blocked("Approved SQL failed the safety re-check", trace)
    return _result("APPROVED", [], trace, sql=approved)
