"""Conservative AST checks for critical requirements, not equivalence proofs.

Unsupported SQL shapes are returned for correction rather than approved merely
because a keyword appears somewhere. The normal SQL safety validator runs first.
"""
import sqlglot
from sqlglot import exp
from sqlglot.optimizer.qualify import qualify


def check_requirements(sql, interpretation, schema):
    errors, performed = [], []
    try:
        shape = {t['name']: {c['name']: c.get('type', 'text') for c in t['columns']} for t in schema['tables']}
        tree = qualify(sqlglot.parse_one(sql, read='postgres'), schema=shape, dialect='postgres', validate_qualify_columns=True)
    except Exception:
        return ['SEMANTIC_AST_RESOLUTION_FAILED'], ['AST_RESOLUTION']
    tables = {t.alias_or_name: t.name for t in tree.find_all(exp.Table)}
    metrics = {m['id']: m for m in interpretation.get('metrics', [])}
    aliases = {a.alias: a.this for a in tree.find_all(exp.Alias)}

    def unwrap(node):
        while isinstance(node, (exp.Paren, exp.Alias, exp.Cast)):
            node = node.this
        if isinstance(node, exp.Column) and not node.table and node.name in aliases:
            return unwrap(aliases[node.name])
        return node

    def ref(node):
        node = unwrap(node)
        if not isinstance(node, exp.Column):
            return None
        return f'{tables.get(node.table, node.table)}.{node.name}'

    def conjuncts(node):
        node = unwrap(node)
        return conjuncts(node.this) + conjuncts(node.expression) if isinstance(node, exp.And) else [node]

    def aggregate(node, metric):
        node = unwrap(node)
        if metric.get('filters'):
            if not isinstance(node, exp.Filter):
                return False
            where = node.expression
            if not isinstance(where, exp.Where) or not same_predicate(where.this, metric['filters']):
                return False
            return aggregate(node.this, {**metric, 'filters': None})
        op = metric['aggregation']
        cls = {'COUNT': exp.Count, 'SUM': exp.Sum, 'AVG': exp.Avg, 'MIN': exp.Min, 'MAX': exp.Max}.get(op)
        if cls is None:
            cls = {'RATIO': exp.Div, 'DIFFERENCE': exp.Sub, 'PERCENT_CHANGE': exp.Div}.get(op)
            if op == 'PERCENT_CHANGE':
                # Canonical form: (current - previous) / NULLIF(previous, 0) * 100.
                if not isinstance(node, exp.Mul) or literal(node.expression) != 100:
                    return False
                division = unwrap(node.this)
                if not isinstance(division, exp.Div):
                    return False
                difference = unwrap(division.this)
                denominator = unwrap(division.expression)
                if isinstance(denominator, exp.Nullif) and literal(denominator.expression) == 0:
                    denominator = denominator.this
                return (isinstance(difference, exp.Sub) and
                        aggregate(difference.this, metrics[metric['numerator']]) and
                        aggregate(difference.expression, metrics[metric['denominator']]) and
                        aggregate(denominator, metrics[metric['denominator']]))
            denominator = unwrap(node.expression) if isinstance(node, cls) else None
            if isinstance(denominator, exp.Nullif) and literal(denominator.expression) == 0:
                denominator = denominator.this
            return isinstance(node, cls) and aggregate(node.this, metrics[metric['numerator']]) and aggregate(denominator, metrics[metric['denominator']])
        if not isinstance(node, cls):
            return False
        distinct = isinstance(node.this, exp.Distinct)
        if distinct != metric.get('distinct', False):
            return False
        target = node.this.expressions[0] if distinct and node.this.expressions else node.this
        if metric.get('column'):
            return ref(target) == metric['column']
        return op == 'COUNT' and isinstance(target, exp.Star)

    def literal(node):
        node = unwrap(node)
        if isinstance(node, exp.Literal):
            if node.is_string:
                return node.this
            try:
                return float(node.this)
            except ValueError:
                return None
        if isinstance(node, exp.Boolean):
            return node.this
        if isinstance(node, exp.Neg):
            value = literal(node.this)
            return -value if isinstance(value, (int, float)) else None
        return None

    def same_predicate(node, p):
        node = unwrap(node)
        kind = p['kind']
        if kind in ('and', 'or'):
            cls = exp.And if kind == 'and' else exp.Or
            def flatten(n):
                n = unwrap(n)
                return flatten(n.this) + flatten(n.expression) if isinstance(n, cls) else [n]
            actual = flatten(node)
            children = p.get('children', [])
            return len(actual) == len(children) and all(any(same_predicate(n, c) for n in actual) for c in children)
        if kind == 'not':
            return isinstance(node, exp.Not) and same_predicate(node.this, p['children'][0])
        if kind == 'exists':
            if p.get('negated'):
                if not isinstance(node, exp.Not):
                    return False
                node = unwrap(node.this)
            if not isinstance(node, exp.Exists):
                return False
            inner_tables = {t.name for t in node.find_all(exp.Table)}
            if p['table'] not in inner_tables:
                return False
            # Require a real FK equality connecting inner and outer tables.
            from schema_linker import fk_edges
            pairs = {frozenset((f'{a}.{ac}', f'{b}.{bc}')) for a, ac, b, bc in fk_edges(schema)}
            where = node.this.args.get('where')
            equalities = [p for p in conjuncts(where.this) if isinstance(p, exp.EQ)] if where else []
            correlated = any(frozenset((ref(eq.this), ref(eq.expression))) in pairs and
                             ((ref(eq.this) or '').split('.')[0] in inner_tables) !=
                             ((ref(eq.expression) or '').split('.')[0] in inner_tables)
                             for eq in equalities)
            return correlated and all(where is not None and contains(where.this, c) for c in p.get('children', []))
        op = p['operator']
        if op in ('is_null', 'is_not_null', 'not_in'):
            if op != 'is_null':
                if not isinstance(node, exp.Not):
                    return False
                node = unwrap(node.this)
            if op in ('is_null', 'is_not_null'):
                return isinstance(node, exp.Is) and ref(node.this) == p.get('column') and isinstance(node.expression, exp.Null)
        cls = {'eq': exp.EQ, 'ne': exp.NEQ, 'gt': exp.GT, 'gte': exp.GTE, 'lt': exp.LT, 'lte': exp.LTE,
               'in': exp.In, 'not_in': exp.In, 'contains': exp.Like}.get(op)
        if cls is None or not isinstance(node, cls):
            return False
        left = aggregate(node.this, metrics[p['metric']]) if kind == 'group' else ref(node.this) == p['column']
        values = p.get('values', [])
        if op in ('in', 'not_in'):
            return left and sorted(map(str, [literal(e) for e in node.expressions])) == sorted(map(str, values))
        value = f'%{values[0]}%' if op == 'contains' else values[0]
        return left and literal(node.expression) == value

    def contains(node, p):
        # Flatten conjunction only: never accept a requirement found in an OR branch.
        node = unwrap(node)
        return same_predicate(node, p) or (isinstance(node, exp.And) and (contains(node.this, p) or contains(node.expression, p)))

    projections = list(tree.expressions) if isinstance(tree, exp.Select) else []
    for expected in interpretation.get('columns', []):
        performed.append('OUTPUT_COLUMN')
        if not any(ref(p) == expected for p in projections):
            errors.append('MISSING_OUTPUT_COLUMN')
    for metric in metrics.values():
        performed.append('METRIC:' + metric['id'])
        operand = any(metric['id'] in (m.get('numerator'), m.get('denominator')) for m in metrics.values())
        candidates = [n for p in projections for n in p.walk()] if operand else projections
        if not any(aggregate(p, metric) for p in candidates):
            errors.append('MISSING_METRIC:' + metric['id'])
    for key in ('row_filter', 'group_filter'):
        p = interpretation.get(key)
        if p:
            performed.append(key.upper())
            # Check the outer scope; accepting an unrelated nested filter is insufficient.
            node = tree.args.get('where' if key == 'row_filter' else 'having')
            if not node or not contains(node.this, p):
                errors.append('MISSING_OR_CHANGED_' + key.upper())
    for dimension in interpretation.get('dimensions', []):
        performed.append('GROUPING')
        group = tree.args.get('group')
        found = False
        for node in group.expressions if group else []:
            node = unwrap(node)
            if dimension.get('grain'):
                found |= (isinstance(node, (exp.DateTrunc, exp.TimestampTrunc)) and
                          ref(node.this) == dimension['column'] and
                          str(node.args.get('unit', '')).strip("'\"").lower() == dimension['grain'])
            else:
                found |= ref(node) == dimension['column']
        if not found:
            errors.append('MISSING_GROUP_DIMENSION')
    for interval in interpretation.get('time_ranges', []):
        performed.append('TIME_RANGE')
        where = tree.args.get('where')
        for op, value in (('gte', interval['start']), ('lt', interval['end_exclusive'])):
            p = {'kind': 'row', 'column': interval['column'], 'operator': op, 'values': [value]}
            if where is None or not contains(where.this, p):
                errors.append('MISSING_TIME_BOUNDARY')
    for position, expected in enumerate(interpretation.get('order_by', [])):
        performed.append('ORDERING')
        order = tree.args.get('order')
        def matches(o):
            direction = 'DESC' if o.args.get('desc') else 'ASC'
            if expected.get('metric'):
                target = aggregate(o.this, metrics[expected['metric']])
            else:
                target = ref(o.this) == expected['column']
                bucket = unwrap(o.this)
                if isinstance(bucket, (exp.DateTrunc, exp.TimestampTrunc)):
                    target = ref(bucket.this) == expected['column']
            return direction == expected['direction'] and target
        if order is None or len(order.expressions) <= position or not matches(order.expressions[position]):
            errors.append('MISSING_OR_CHANGED_ORDERING')
    if interpretation.get('limit'):
        performed.append('LIMIT')
        limit = tree.args.get('limit')
        if limit is None or literal(limit.expression) != interpretation['limit']:
            errors.append('MISSING_OR_CHANGED_LIMIT')
    # Verify declared join paths rather than merely accepting matching column names.
    from schema_linker import fk_edges, join_path
    required_tables, joins = join_path(interpretation.get('tables', []), fk_edges(schema))
    if not {t.name for t in tree.find_all(exp.Table)} <= set(required_tables or []):
        errors.append('UNEXPECTED_SCHEMA_OBJECT')
    conditions = [where.this for where in tree.find_all(exp.Where)]
    conditions += [join.args['on'] for join in tree.find_all(exp.Join) if join.args.get('on') is not None]
    actual_pairs = {frozenset((ref(eq.this), ref(eq.expression))) for condition in conditions
                    for eq in conjuncts(condition) if isinstance(eq, exp.EQ)}
    for condition in joins:
        performed.append('FK_RELATIONSHIP')
        if frozenset(condition.split(' = ')) not in actual_pairs:
            errors.append('MISSING_FK_RELATIONSHIP')
    return list(dict.fromkeys(errors)), list(dict.fromkeys(performed))
