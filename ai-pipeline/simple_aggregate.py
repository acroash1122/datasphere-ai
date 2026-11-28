"""Ground simple aggregate generation and narrowly repair a missing metric owner.

No SQL is repaired unless a complete single-metric rule plan exists, the only
schema error is an unknown column, and one unambiguous declared FK supplies the
missing owner. Filters, complex queries, ambiguous joins and writes are excluded.
"""
import sqlglot
from sqlglot import exp

from schema_linker import fk_edges
from semantic_intent import Interpretation, InvalidInterpretation, validate_interpretation
from semantic_router import route
from semantic_sql import check_requirements
from validator import validate_sql


AGGREGATES = {'AVG': exp.Avg, 'SUM': exp.Sum, 'MIN': exp.Min, 'MAX': exp.Max}


def rule_aggregate_interpretation(question, intent, schema):
    """Represent a supported rule plan without an additional model call."""
    operations = intent.get('operations') or []
    dimensions = intent.get('group_columns') or []
    metric = intent.get('target_metric')
    if (route(question, intent).needs_model or len(operations) != 1 or operations[0] not in AGGREGATES
            or len(dimensions) != 1 or not metric or intent.get('time_filter') or intent.get('time_grain')
            or len(question) > 500):
        return None
    ir = {'status': 'READY', 'intent': 'COMPARE', 'tables': intent.get('tables') or [],
          'metrics': [{'id': 'measure', 'aggregation': operations[0], 'column': metric, 'source_phrase': question}],
          'dimensions': [{'column': dimensions[0], 'source_phrase': question}],
          'limit': intent.get('limit')}
    ordering = intent.get('order_by')
    if ordering:
        if ordering.get('column') != metric or ordering.get('aggregate') != operations[0]:
            return None
        ir['order_by'] = [{'metric': 'measure', 'direction': ordering['direction']}]
    try:
        ir['tables'] = validate_interpretation(Interpretation.model_validate(ir), schema, question)
    except (ValueError, InvalidInterpretation):
        return None
    return ir


def repair_metric_owner(sql, interpretation, schema):
    """Return (SQL, trace). Unsupported or unsafe input is returned untouched."""
    metrics, dimensions = interpretation.get('metrics', []), interpretation.get('dimensions', [])
    if len(metrics) != 1 or len(dimensions) != 1 or any(interpretation.get(k) for k in ('row_filter', 'group_filter', 'time_ranges')):
        return sql, []
    metric = metrics[0]
    operation = metric.get('aggregation')
    if operation not in AGGREGATES or metric.get('distinct') or metric.get('filters') or not metric.get('column'):
        return sql, []
    try:
        trees = sqlglot.parse(sql, read='postgres')
        if len(trees) != 1 or not isinstance(trees[0], exp.Select):
            return sql, []
        tree = trees[0]
        if (len(list(tree.find_all(exp.Select))) != 1 or tree.args.get('with_')
                or any(tree.args.get(k) is not None for k in ('where', 'having', 'distinct', 'qualify', 'windows', 'offset', 'into', 'locks'))):
            return sql, []
        original = validate_sql(sql, schema)
        if original['status'] != 'FIXABLE' or not original.get('errors') or not all(e.startswith('Unknown column ') for e in original['errors']):
            return sql, []
        tmap = {t['name']: t for t in schema.get('tables', [])}
        owner, name = metric['column'].rsplit('.', 1)
        owners = [t for t in tmap if any(c['name'] == name for c in tmap[t].get('columns', []))]
        if owners != [owner]:
            return sql, []
        actual = list(tree.find_all(exp.Table))
        aliases = {t.alias_or_name: t.name for t in actual}
        alias_identifiers = {t.alias_or_name: (t.args['alias'].this.copy() if t.args.get('alias') else t.this.copy())
                             for t in actual}
        if (len(aliases) != len(actual) or len({t.name for t in actual}) != len(actual)
                or any(t.db or t.catalog or t.name not in tmap for t in actual)
                or not set(aliases.values()) <= set(interpretation['tables'])):
            return sql, []

        def reference(column):
            if not isinstance(column, exp.Column):
                return None
            if column.table:
                table = aliases.get(column.table)
                return f'{table}.{column.name}' if table else None
            found = [t for t in aliases.values() if any(c['name'] == column.name for c in tmap[t]['columns'])]
            return f'{found[0]}.{column.name}' if len(found) == 1 else None

        def qualified(column, alias):
            # Keep the original alias's quoting: unquoted T2 folds to t2 in
            # PostgreSQL; introducing quoted "T2" would be a different name.
            return exp.Column(this=exp.to_identifier(column, quoted=True), table=alias_identifiers[alias].copy())

        edges = [edge for edge in fk_edges(schema) if
                 next((c.get('references_schema') for c in tmap[edge[0]]['columns'] if c['name'] == edge[1]), None) in (None, 'public')]
        fk_pairs = {frozenset((f'{a}.{ac}', f'{b}.{bc}')) for a, ac, b, bc in edges}
        for join in tree.args.get('joins') or []:
            condition = join.args.get('on')
            if (join.args.get('side') or join.args.get('kind') not in (None, '', 'INNER')
                    or not isinstance(condition, exp.EQ)
                    or frozenset((reference(condition.this), reference(condition.expression))) not in fk_pairs):
                return sql, []
        group = tree.args.get('group')
        if not group or len(group.expressions) != 1 or reference(group.expressions[0]) != dimensions[0]['column']:
            return sql, []
        aggregates = list(tree.find_all(exp.AggFunc))
        if not aggregates or any(not isinstance(a, AGGREGATES[operation]) or not isinstance(a.this, exp.Column) or a.this.name != name for a in aggregates):
            return sql, []
        # Every invalid column must be this exact metric argument, not an unrelated error.
        metric_args = {id(a.this) for a in aggregates}
        for column in tree.find_all(exp.Column):
            if column.find_ancestor(exp.Join) is not None:
                continue  # JOIN columns were already checked against real FK equalities.
            if id(column) not in metric_args and reference(column) != dimensions[0]['column']:
                return sql, []
        for projection in tree.expressions:
            expression = projection.this if isinstance(projection, exp.Alias) else projection
            if not isinstance(expression, AGGREGATES[operation]) and reference(expression) != dimensions[0]['column']:
                return sql, []
        new_alias = next((alias for alias, table in aliases.items() if table == owner), None)
        notes = []
        if not new_alias:
            missing = set(interpretation['tables']) - set(aliases.values())
            if missing != {owner}:
                return sql, []
            candidates = [edge for edge in edges if
                          (edge[0] == owner and edge[2] in aliases.values()) or
                          (edge[2] == owner and edge[0] in aliases.values())]
            if len(candidates) != 1:
                return sql, []
            a, ac, b, bc = candidates[0]
            new_alias = 'metric_source'
            while new_alias in aliases:
                new_alias += '_'
            aliases[new_alias] = owner
            alias_identifiers[new_alias] = exp.to_identifier(new_alias, quoted=True)
            by_table = {table: alias for alias, table in aliases.items()}
            condition = exp.EQ(this=qualified(ac, by_table[a]), expression=qualified(bc, by_table[b]))
            tree.join(exp.Table(this=exp.to_identifier(owner, quoted=True),
                                alias=exp.TableAlias(this=exp.to_identifier(new_alias, quoted=True))),
                      on=condition, join_type='INNER', copy=False)
            notes.append(f'Added missing metric table {owner} through declared FK {a}.{ac} = {b}.{bc}')
        for aggregate in aggregates:
            aggregate.set('this', qualified(name, new_alias))
        if not any(isinstance(p.this if isinstance(p, exp.Alias) else p, AGGREGATES[operation]) for p in tree.expressions):
            tree.select(aggregates[0].copy().as_('measure', quoted=True), append=True, copy=False)
        candidate = tree.sql(dialect='postgres')
        validation = validate_sql(candidate, schema)
        if validation['status'] != 'APPROVED' or check_requirements(validation['sql'], interpretation, schema)[0]:
            return sql, []
        return candidate, notes + [f'Bound {operation} to real column {owner}.{name} and included the measure in the result']
    except (ValueError, KeyError, TypeError, sqlglot.errors.SqlglotError):
        return sql, []
