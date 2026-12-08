import re

import sqlglot
from sqlglot import exp
from sqlglot.errors import ParseError


# ── SQL repair (from NL2SQL.ipynb, cell 30: refine_sql) ───────────────────────
# The fine-tuned model's most common mistake in the notebook was putting an
# aggregate filter in WHERE ("WHERE sum(total) > 500") instead of HAVING. This
# moves such predicates to HAVING and adds the missing GROUP BY, before the
# validator runs, so the query does not cost a full correction round-trip.
#
# The notebook did this with regexes. Here it is done on the syntax tree, which
# also handles "WHERE status = 'x' AND sum(total) > 500" and leaves legal
# aggregates inside sub-queries alone. The notebook's regex version is kept as a
# fallback for SQL that sqlglot cannot parse.

def _own_aggregates(node: exp.Expression, select: exp.Select) -> bool:
    """True if `node` contains an aggregate that belongs to `select` (not a sub-query)."""
    return any(agg.find_ancestor(exp.Select) is select for agg in node.find_all(exp.AggFunc))


def _conjuncts(condition: exp.Expression) -> list:
    if isinstance(condition, exp.And):
        return list(condition.flatten())
    return [condition]


def _group_by_candidates(select: exp.Select) -> list:
    """Non-aggregate, non-literal SELECT expressions (aliases unwrapped)."""
    out = []
    for projection in select.expressions:
        expr = projection.this if isinstance(projection, exp.Alias) else projection
        if isinstance(expr, (exp.Star, exp.Literal)) or expr.find(exp.Star):
            continue
        if _own_aggregates(expr, select):
            continue
        out.append(expr.copy())
    return out


def _repair_tree(sql: str):
    tree = sqlglot.parse_one(sql, read="postgres")
    if not isinstance(tree, exp.Select):
        return None, []
    where = tree.args.get("where")
    if where is None:
        return None, []

    parts = _conjuncts(where.this)
    moved = [p for p in parts if _own_aggregates(p, tree)]
    if not moved:
        return None, []
    kept = [p for p in parts if p not in moved]

    repairs = [f"moved {p.sql(dialect='postgres')} from WHERE to HAVING" for p in moved]
    tree.set("where", exp.Where(this=exp.and_(*[p.copy() for p in kept])) if kept else None)

    having = tree.args.get("having")
    conditions = ([having.this.copy()] if having is not None else []) + [p.copy() for p in moved]
    tree.set("having", exp.Having(this=exp.and_(*conditions)))

    if tree.args.get("group") is None:
        group_cols = _group_by_candidates(tree)
        if group_cols:
            tree.set("group", exp.Group(expressions=group_cols))
            repairs.append("added GROUP BY " + ", ".join(c.sql(dialect="postgres") for c in group_cols))

    return tree.sql(dialect="postgres"), repairs


# Notebook regex version (fallback only)
_AGG_WHERE_RE = re.compile(r"WHERE\s+((?:SUM|COUNT|AVG|MIN|MAX)\s*\(.*?\)\s*[<>=!]+\s*[\d.]+)", re.IGNORECASE)


def _repair_regex(sql: str):
    text = " ".join(sql.replace("\n", " ").split())
    match = _AGG_WHERE_RE.search(text)
    if not match:
        return None, []
    condition = match.group(1)
    text = _AGG_WHERE_RE.sub("", text, count=1)
    repairs = [f"moved {condition} from WHERE to HAVING"]

    if re.search(r"\bGROUP\s+BY\b", text, re.IGNORECASE):
        text = re.sub(r"(GROUP BY\s+.*?)(?=\s+ORDER BY|\s+LIMIT|;|$)",
                      rf"\1 HAVING {condition}", text, count=1, flags=re.IGNORECASE)
    else:
        group_col = None
        select_cols = re.search(r"SELECT\s+(.*?)\s+FROM", text, re.IGNORECASE)
        if select_cols:
            group_col = next((c.strip() for c in select_cols.group(1).split(",") if "(" not in c), None)
        clause = f" GROUP BY {group_col} HAVING {condition} " if group_col else f" HAVING {condition} "
        if group_col:
            repairs.append(f"added GROUP BY {group_col}")
        insert_at = re.search(r"(ORDER BY|LIMIT|;|$)", text, re.IGNORECASE).start()
        text = text[:insert_at] + clause + text[insert_at:]

    return " ".join(text.split()).replace(" ;", ";"), repairs


# ── Schema-aware literal repairs ──────────────────────────────────────────────
# The model learned SQLite habits from Spider. Measured on pg_test, these made
# whole questions FAIL after 3 attempts because the model repeats them on retry:
#   status = "completed"          double quotes = an identifier in PostgreSQL
#   created_at LIKE '2024%'       LIKE on a date/timestamp has no operator
#   status = 'Cancelled'          the data says 'cancelled'
# Each fix needs the schema to be sure the target really is a value / a date /
# a text column, so they only run when one is given.

_COMPARISONS = (exp.EQ, exp.NEQ, exp.Like, exp.ILike, exp.In, exp.GT, exp.GTE, exp.LT, exp.LTE)
_TEXT_TYPE = re.compile(r"char|text|citext|name|uuid|enum", re.IGNORECASE)
_DATE_TYPE = re.compile(r"date|time", re.IGNORECASE)


def _flat_schema(schema) -> dict:
    """{table_lower: {column_lower: type}} from either schema shape."""
    from validator import schema_for_validator
    return {t.lower(): {c.lower(): str(ty).lower() for c, ty in cols.items()}
            for t, cols in schema_for_validator(schema).items()}


def _column_type(col: exp.Column, select: exp.Select, schema: dict):
    """Type of a column reference, resolving table aliases; None when unknown/ambiguous."""
    name = col.name.lower()
    aliases = {}
    for table in select.find_all(exp.Table):
        aliases[(table.alias_or_name or table.name).lower()] = table.name.lower()
    if col.table:
        return schema.get(aliases.get(col.table.lower(), col.table.lower()), {}).get(name)
    types = {schema[t][name] for t in set(aliases.values()) if name in schema.get(t, {})}
    return types.pop() if len(types) == 1 else None


def _is_known_column(name: str, select: exp.Select, schema: dict) -> bool:
    lowered = name.lower()
    if any(lowered in cols for cols in schema.values()):
        return True
    return any(p.alias and p.alias.lower() == lowered for p in select.expressions)


def _repair_literals(tree: exp.Expression, schema: dict) -> list:
    repairs = []
    for cmp in list(tree.find_all(*_COMPARISONS)):
        select = cmp.find_ancestor(exp.Select)
        if select is None:
            continue
        left = cmp.this
        rights = cmp.expressions if isinstance(cmp, exp.In) else [cmp.expression]

        # 1. "value" (an identifier that names no column) next to a real column -> 'value'
        if isinstance(left, exp.Column) and _column_type(left, select, schema):
            for right in rights:
                if (isinstance(right, exp.Column) and not right.table
                        and right.this.args.get("quoted") and not _is_known_column(right.name, select, schema)):
                    right.replace(exp.Literal.string(right.name))
                    repairs.append(f"\"{right.name}\" is a value, not a column: quoted as '{right.name}'")

        rights = cmp.expressions if isinstance(cmp, exp.In) else [cmp.expression]
        col_type = _column_type(left, select, schema) if isinstance(left, exp.Column) else None
        if not col_type:
            continue

        # 2. date/timestamp LIKE '2024%' -> CAST(col AS TEXT) LIKE '2024%'
        if isinstance(cmp, (exp.Like, exp.ILike)) and _DATE_TYPE.search(col_type):
            left.replace(exp.Cast(this=left.copy(), to=exp.DataType.build("text")))
            repairs.append(f"LIKE on {col_type} column {left.sql(dialect='postgres')}: compared as text")
            continue

        # 3. text = 'Cancelled' -> LOWER(text) = 'cancelled' (only when the literal has capitals)
        if isinstance(cmp, (exp.EQ, exp.NEQ, exp.In)) and _TEXT_TYPE.search(col_type):
            literals = [r for r in rights if isinstance(r, exp.Literal) and r.is_string]
            if literals and len(literals) == len(rights) and any(l.this != l.this.lower() for l in literals):
                for lit in literals:
                    lit.replace(exp.Literal.string(lit.this.lower()))
                left.replace(exp.Lower(this=left.copy()))
                repairs.append(f"case-insensitive match on {left.sql(dialect='postgres')}")
    return repairs


def repair_literals(sql: str, schema) -> tuple:
    """Returns (sql, repairs); `sql` unchanged when nothing applied or it doesn't parse."""
    flat = _flat_schema(schema) if schema else {}
    if not sql or not flat:
        return sql, []
    try:
        tree = sqlglot.parse_one(sql, read="postgres")
    except (ParseError, sqlglot.errors.TokenError, ValueError):
        return sql, []
    repairs = _repair_literals(tree, flat)
    return (tree.sql(dialect="postgres"), repairs) if repairs else (sql, [])


def repair_sql(sql: str, schema=None) -> tuple:
    """
    Returns (sql, repairs). `sql` is unchanged when nothing needed repairing, so the
    validator still sees the model's own text (and its SQLite-dialect hints).
    `schema` (either shape) enables the literal repairs above.
    """
    if not sql or not sql.strip():
        return sql, []
    try:
        fixed, repairs = _repair_tree(sql)
    except (ParseError, sqlglot.errors.TokenError, ValueError):
        fixed, repairs = _repair_regex(sql)
    fixed = fixed or sql
    if schema:
        fixed, literal_repairs = repair_literals(fixed, schema)
        repairs = repairs + literal_repairs
    if not repairs:
        return sql, []
    return fixed, repairs


def _repair_month_projection(tree, column, table, bucket):
    """Replace a textual or month-of-year projection in a simple monthly aggregate."""
    if len(tree.expressions) != 2 or tree.args.get('having') or tree.args.get('distinct'):
        return None
    group = tree.args.get('group')
    if not group or len(group.expressions) != 1 or any(
        group.args.get(k) for k in ('cube', 'rollup', 'grouping_sets', 'all')
    ):
        return None
    for index, projection in enumerate(tree.expressions):
        expr = projection.unalias()
        if isinstance(expr, exp.TimeToStr) and expr.text('format') in ('%m', '%Y-%m'):
            source = expr.this
        elif isinstance(expr, exp.Extract) and expr.name.upper() == 'MONTH':
            source = expr.expression
        elif isinstance(expr, exp.TimestampTrunc) and expr.text('unit').upper() == 'MONTH':
            source = expr.this
        else:
            continue
        if not isinstance(source, exp.Column) or source.name != column or (
            source.table != table if source.table else len(list(tree.find_all(exp.Table))) != 1
        ):
            continue
        if not _own_aggregates(tree.expressions[1 - index], tree):
            continue
        references = [expr, exp.Literal.number(index + 1)]
        if isinstance(projection, exp.Alias):
            references.append(exp.Column(this=projection.args['alias'].copy()))
        order = tree.args.get('order')
        if group.expressions[0] not in references or (
            order and (len(order.expressions) != 1 or order.expressions[0].this not in references)
        ):
            continue
        if isinstance(expr, exp.TimestampTrunc) and order:
            return None
        label = projection.args.get('alias') or exp.to_identifier('period')
        tree.expressions[index].replace(exp.Alias(this=bucket.copy(), alias=label.copy()))
        tree.set('group', exp.Group(expressions=[bucket.copy()]))
        direction = order.expressions[0].args.get('desc', False) if order else False
        tree.set('order', exp.Order(expressions=[exp.Ordered(this=bucket.copy(), desc=direction)]))
        return tree
    return None


def repair_time_grain(sql: str, intent: dict, schema) -> tuple:
    """Restore a missing time bucket in a simple aggregate trend query.

    The deterministic planner supplies the date column/grain. Keep every original
    filter, join, aggregate and existing grouping; do not guess for nested queries,
    windows, unsafe/unresolved SQL, or queries already projecting temporal data.
    The graph validates the resulting SQL again before it can be executed.
    """
    grain = intent.get('time_grain')
    ref = intent.get('time_column') or ''
    if grain not in ('day', 'week', 'month', 'quarter', 'year') or '.' not in ref:
        return sql, []
    from validator import validate_sql
    if validate_sql(sql, schema)['status'] != 'APPROVED':
        return sql, []
    tree = sqlglot.parse_one(sql, read='postgres')
    if (not isinstance(tree, exp.Select) or tree.args.get('with_')
            or list(tree.find_all(exp.Subquery, exp.Window))
            or len(list(tree.find_all(exp.Select))) != 1
            or not any(_own_aggregates(p, tree) for p in tree.expressions)):
        return sql, []
    table_name, column_name = ref.rsplit('.', 1)
    tables = [t for t in tree.find_all(exp.Table) if t.name == table_name]
    if len(tables) != 1:
        return sql, []
    column = exp.column(column_name, table=tables[0].alias_or_name, quoted=True)
    bucket = exp.Anonymous(this='DATE_TRUNC', expressions=[exp.Literal.string(grain), column])
    if grain == 'month' and _repair_month_projection(tree, column_name, tables[0].alias_or_name, bucket):
        return tree.sql(dialect='postgres'), [f'normalized monthly grouping and ordering on {ref}']
    flat = _flat_schema(schema)
    # A projected date or an expression based on a date already controls the grain.
    # Leave it alone: changing a wrong existing bucket requires model correction.
    for projection in tree.expressions:
        if any(_DATE_TYPE.search(_column_type(c, tree, flat) or '')
               for c in projection.find_all(exp.Column)):
            return sql, []
    # Use a free alias rather than overwriting an existing output label.
    names = {p.alias_or_name.lower() for p in tree.expressions}
    label = 'period'
    while label in names:
        label += '_bucket'
    tree.set('expressions', [exp.alias_(bucket.copy(), label)] + tree.expressions)
    group = tree.args.get('group')
    if group and any(group.args.get(k) for k in ('cube', 'rollup', 'grouping_sets', 'all')):
        return sql, []
    expressions = list(group.expressions) if group else []
    # Inserting a projection shifts positional GROUP BY/ORDER BY references.
    if any(isinstance(e, exp.Literal) and not e.is_string for e in expressions):
        return sql, []
    order = tree.args.get('order')
    if order and any(isinstance(e.this, exp.Literal) for e in order.expressions):
        return sql, []
    tree.set('group', exp.Group(expressions=[bucket.copy()] + expressions))
    if order is None:
        tree.set('order', exp.Order(expressions=[exp.Ordered(this=bucket.copy(), desc=False)]))
    return tree.sql(dialect='postgres'), [f'added missing {grain} grouping on {ref} from the query plan']
