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


def repair_sql(sql: str) -> tuple:
    """
    Returns (sql, repairs). `sql` is unchanged when nothing needed repairing, so the
    validator still sees the model's own text (and its SQLite-dialect hints).
    """
    if not sql or not sql.strip():
        return sql, []
    try:
        fixed, repairs = _repair_tree(sql)
    except (ParseError, sqlglot.errors.TokenError, ValueError):
        fixed, repairs = _repair_regex(sql)
    if not fixed:
        return sql, []
    return fixed, repairs
