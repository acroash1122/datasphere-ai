"""Typed, non-executable interpretation and deterministic grounding checks.

Only the selected connection's metadata is accepted. No model-provided SQL,
aliases, join expressions, or arbitrary arithmetic strings are supported.
"""
import json
import re
from datetime import date
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field
from schema_linker import fk_edges, join_path


class Strict(BaseModel):
    model_config = ConfigDict(extra='forbid', strict=True, allow_inf_nan=False)


class Predicate(Strict):
    kind: Literal['row', 'group', 'and', 'or', 'not', 'exists']
    source_phrase: str = Field(min_length=1, max_length=500)
    column: str | None = None
    metric: str | None = None
    operator: Literal['eq', 'ne', 'gt', 'gte', 'lt', 'lte', 'in', 'not_in', 'is_null', 'is_not_null', 'contains'] | None = None
    values: list[str | int | float | bool | None] = Field(default_factory=list, max_length=30)
    table: str | None = None
    negated: bool = False
    children: list['Predicate'] = Field(default_factory=list, max_length=20)


class Metric(Strict):
    id: str = Field(pattern=r'^[a-z][a-z0-9_]{0,39}$')
    aggregation: Literal['COUNT', 'SUM', 'AVG', 'MIN', 'MAX', 'RATIO', 'DIFFERENCE', 'PERCENT_CHANGE']
    source_phrase: str = Field(min_length=1, max_length=500)
    column: str | None = None
    entity: str | None = None
    distinct: bool = False
    numerator: str | None = None
    denominator: str | None = None
    filters: Predicate | None = None


class Dimension(Strict):
    column: str
    grain: Literal['day', 'week', 'month', 'quarter', 'year'] | None = None
    source_phrase: str = Field(min_length=1, max_length=500)


class Ordering(Strict):
    column: str | None = None
    metric: str | None = None
    direction: Literal['ASC', 'DESC']


class TimeRange(Strict):
    column: str
    start: str = Field(pattern=r'^\d{4}-\d{2}-\d{2}$')
    end_exclusive: str = Field(pattern=r'^\d{4}-\d{2}-\d{2}$')
    source_phrase: str = Field(min_length=1, max_length=500)


class Relationship(Strict):
    left: str
    right: str
    source_phrase: str = Field(min_length=1, max_length=500)


class Ambiguity(Strict):
    source_phrase: str = Field(min_length=1, max_length=500)
    question: str = Field(min_length=1, max_length=500)


class Interpretation(Strict):
    status: Literal['READY', 'CLARIFY', 'NEEDS_SCHEMA']
    intent: Literal['LIST', 'COUNT', 'AGGREGATE', 'COMPARE', 'TREND']
    tables: list[str] = Field(default_factory=list, max_length=16)
    columns: list[str] = Field(default_factory=list, max_length=160)
    metrics: list[Metric] = Field(default_factory=list, max_length=12)
    dimensions: list[Dimension] = Field(default_factory=list, max_length=12)
    row_filter: Predicate | None = None
    group_filter: Predicate | None = None
    order_by: list[Ordering] = Field(default_factory=list, max_length=8)
    limit: int | None = Field(default=None, ge=1, le=1000)
    time_ranges: list[TimeRange] = Field(default_factory=list, max_length=6)
    relationships: list[Relationship] = Field(default_factory=list, max_length=24)
    missing_schema: list[str] = Field(default_factory=list, max_length=12)
    ambiguities: list[Ambiguity] = Field(default_factory=list, max_length=8)


class InvalidInterpretation(ValueError):
    pass


def parse_output(raw):
    if not isinstance(raw, str) or len(raw) > 24000:
        raise InvalidInterpretation('OUTPUT_SIZE_OR_TYPE')
    text = raw.strip()
    if text.startswith('```json') and text.endswith('```'):
        text = text[7:-3].strip()
    try:
        # Reject duplicate keys rather than silently accepting the final value.
        def pairs(items):
            out = {}
            for key, value in items:
                if key in out:
                    raise ValueError('duplicate key')
                out[key] = value
            return out
        return Interpretation.model_validate(json.loads(text, object_pairs_hook=pairs))
    except (ValueError, TypeError, RecursionError) as exc:
        raise InvalidInterpretation('MALFORMED_STRUCTURE') from exc


def normal(text):
    return ' '.join(re.findall(r'\w+', text.lower()))


def validate_interpretation(ir, schema, question, reasons=(), definitions=None, current_date=None,
                            conversation_context=None):
    """Returns the FK-complete table list; rejects missing or unsupported meaning."""
    tables = {t['name']: t for t in schema.get('tables', [])}
    columns = {f"{t['name']}.{c['name']}": c for t in tables.values() for c in t.get('columns', [])}
    refs = set()
    context_text = ' '.join(t.get('question', '') for t in (conversation_context or [])[-3:])
    metrics = {m.id: m for m in ir.metrics}
    if len(metrics) != len(ir.metrics):
        raise InvalidInterpretation('DUPLICATE_METRIC_ID')

    def require(ok, code):
        if not ok:
            raise InvalidInterpretation(code)

    def source(phrase):
        require(bool(normal(phrase)) and normal(phrase) in normal(question), 'SOURCE_PHRASE_NOT_IN_QUESTION')

    def column(ref):
        require(ref in columns, 'UNKNOWN_COLUMN')
        require(ref.rsplit('.', 1)[0] in ir.tables, 'UNDECLARED_TABLE_REFERENCE')
        refs.add(ref)
        return columns[ref]

    def numeric(ref):
        require(bool(re.search(r'int|serial|numeric|decimal|real|double|float|money', column(ref).get('type', ''), re.I)), 'NON_NUMERIC_METRIC')

    def temporal(ref):
        require(bool(re.search(r'date|timestamp', column(ref).get('type', ''), re.I)), 'NON_TEMPORAL_COLUMN')

    require(all(t in tables for t in ir.tables), 'UNKNOWN_TABLE')
    require(len(set(ir.tables)) == len(ir.tables), 'DUPLICATE_TABLE')
    for ref in ir.columns:
        column(ref)
    for ambiguity in ir.ambiguities:
        source(ambiguity.source_phrase)
    if ir.status == 'CLARIFY':
        require(bool(ir.ambiguities), 'MISSING_CLARIFICATION')
        return []
    if ir.status == 'NEEDS_SCHEMA':
        require(bool(ir.missing_schema), 'MISSING_SCHEMA_REQUEST')
        return []
    require(not ir.ambiguities and not ir.missing_schema and bool(ir.tables), 'INCONSISTENT_READY_STATUS')

    def predicate(p, scope, depth=0):
        if p is None:
            return
        require(depth <= 6, 'FILTER_DEPTH')
        source(p.source_phrase)
        if p.kind in ('and', 'or', 'not'):
            require(not any((p.column, p.metric, p.operator, p.values, p.table, p.negated)), 'BOOLEAN_FIELDS')
            require(len(p.children) == 1 if p.kind == 'not' else len(p.children) >= 2, 'BOOLEAN_ARITY')
            for child in p.children:
                predicate(child, scope, depth + 1)
            return
        if p.kind == 'exists':
            require(scope == 'row' and p.table in ir.tables and not any((p.column, p.metric, p.operator, p.values)), 'INVALID_EXISTENCE')
            for child in p.children:
                predicate(child, 'row', depth + 1)
            return
        require(p.kind == scope and not p.children and not p.table and not p.negated, 'FILTER_SCOPE')
        require(bool(p.operator), 'MISSING_OPERATOR')
        if scope == 'row':
            require(bool(p.column) and not p.metric, 'ROW_FILTER_REFERENCE')
            col = column(p.column)
        else:
            require(p.metric in metrics and not p.column, 'GROUP_FILTER_REFERENCE')
            col = {'type': 'numeric'}
        count = len(p.values)
        require(count == 0 if p.operator in ('is_null', 'is_not_null') else count >= 1 if p.operator in ('in', 'not_in') else count == 1, 'FILTER_VALUE_ARITY')
        if re.search(r'int|numeric|decimal|real|double|float', col.get('type', ''), re.I):
            require(all(type(v) in (int, float) for v in p.values), 'FILTER_VALUE_TYPE')
        if re.search(r'char|text|uuid', col.get('type', ''), re.I):
            require(all(isinstance(v, str) for v in p.values), 'FILTER_VALUE_TYPE')
        if re.search(r'bool', col.get('type', ''), re.I):
            require(all(type(v) is bool for v in p.values), 'FILTER_VALUE_TYPE')
        if p.operator == 'contains':
            require(bool(re.search(r'char|text', col.get('type', ''), re.I)), 'FILTER_OPERATOR_TYPE')
        if re.search(r'date|timestamp', col.get('type', ''), re.I):
            for value in p.values:
                try:
                    date.fromisoformat(str(value)[:10])
                except ValueError as exc:
                    raise InvalidInterpretation('DATE_VALUE_TYPE') from exc
        # Source anchors catch common model rewrites before SQL generation.
        for phrase, expected_op in (('at least', 'gte'), ('at most', 'lte'), ('more than', 'gt'),
                                    ('fewer than', 'lt'), ('less than', 'lt')):
            if phrase in p.source_phrase.lower():
                require(p.operator == expected_op, 'SOURCE_OPERATOR_CONFLICT')
        source_numbers = re.findall(r'\b\d+(?:\.\d+)?\b', p.source_phrase)
        if source_numbers and p.values and all(type(v) in (int, float) for v in p.values):
            require(all(float(v) in [float(n) for n in source_numbers] for v in p.values), 'SOURCE_VALUE_CONFLICT')
        if scope == 'row' and p.operator in ('eq', 'contains') and p.values and isinstance(p.values[0], str):
            inherited = 'CONVERSATION_REFERENCE' in reasons and normal(p.values[0]) in normal(context_text)
            require(normal(p.values[0]) in normal(p.source_phrase) or inherited, 'SOURCE_VALUE_CONFLICT')

    for m in ir.metrics:
        source(m.source_phrase)
        if re.search(r'\b(?:average|avg|mean)\b', m.source_phrase, re.I):
            require(m.aggregation == 'AVG', 'SOURCE_AGGREGATION_CONFLICT')
        if re.search(r'\b(?:number of|count)\b', m.source_phrase, re.I):
            require(m.aggregation == 'COUNT', 'SOURCE_AGGREGATION_CONFLICT')
        if m.column:
            column(m.column)
        if m.entity:
            require(m.entity in ir.tables, 'UNKNOWN_COUNT_ENTITY')
        if m.aggregation in ('RATIO', 'DIFFERENCE', 'PERCENT_CHANGE'):
            require(not m.column and not m.entity and not m.distinct and m.numerator in metrics and m.denominator in metrics, 'DERIVED_METRIC_REFERENCE')
            require(all(metrics[x].aggregation not in ('RATIO', 'DIFFERENCE', 'PERCENT_CHANGE') for x in (m.numerator, m.denominator)), 'DERIVED_METRIC_CYCLE')
        else:
            require(not m.numerator and not m.denominator, 'UNEXPECTED_METRIC_OPERANDS')
            require(bool(m.column) or (m.aggregation == 'COUNT' and bool(m.entity)), 'MISSING_METRIC_TARGET')
            if m.aggregation in ('SUM', 'AVG'):
                numeric(m.column)
            require(not m.distinct or (m.aggregation == 'COUNT' and bool(m.column) and bool(m.entity)), 'DISTINCT_ENTITY_REQUIRED')
            if m.distinct:
                require(m.column.rsplit('.', 1)[0] == m.entity, 'DISTINCT_ENTITY_MISMATCH')
                require(bool(column(m.column).get('is_primary_key')), 'DISTINCT_ENTITY_KEY_REQUIRED')
        predicate(m.filters, 'row')
    for d in ir.dimensions:
        source(d.source_phrase)
        column(d.column)
        if d.grain:
            temporal(d.column)
    predicate(ir.row_filter, 'row')
    predicate(ir.group_filter, 'group')
    for o in ir.order_by:
        require(bool(o.column) != bool(o.metric), 'SORT_REFERENCE')
        if o.column:
            column(o.column)
        else:
            require(o.metric in metrics, 'UNKNOWN_SORT_METRIC')
    for r in ir.time_ranges:
        source(r.source_phrase)
        temporal(r.column)
        try:
            require(date.fromisoformat(r.start) < date.fromisoformat(r.end_exclusive), 'TIME_BOUNDARIES')
        except ValueError as exc:
            raise InvalidInterpretation('TIME_BOUNDARIES') from exc
        # Deterministically ground the common calendar-year expression.
        if current_date and re.search(r'\b(?:this|current) year\b', r.source_phrase, re.I):
            year = date.fromisoformat(current_date).year
            require((r.start, r.end_exclusive) == (f'{year}-01-01', f'{year+1}-01-01'), 'RELATIVE_YEAR_BOUNDARIES')
    if current_date and re.search(r'\b(?:this|current) year\b', question, re.I):
        year = date.fromisoformat(current_date).year
        require(any((r.start, r.end_exclusive) == (f'{year}-01-01', f'{year+1}-01-01')
                    for r in ir.time_ranges), 'RELATIVE_YEAR_BOUNDARIES')
    edges = fk_edges(schema)
    allowed = {frozenset((f'{a}.{ac}', f'{b}.{bc}')) for a, ac, b, bc in edges}
    for rel in ir.relationships:
        source(rel.source_phrase)
        column(rel.left)
        column(rel.right)
        require(frozenset((rel.left, rel.right)) in allowed, 'UNSUPPORTED_RELATIONSHIP')
    order, _ = join_path(ir.tables, edges)
    require(order is not None, 'NO_RELATIONSHIP_PATH')

    def walk(p):
        return [] if not p else [p] + [x for child in p.children for x in walk(child)]
    predicates = walk(ir.row_filter) + walk(ir.group_filter) + [p for m in ir.metrics for p in walk(m.filters)]
    if 'NEGATION_OR_ABSENCE' in reasons:
        require(any(p.kind == 'not' or (p.kind == 'exists' and p.negated) or
                    p.operator in ('ne', 'not_in', 'is_not_null') for p in predicates), 'OMITTED_NEGATION')
    if 'DISTINCT_ENTITY' in reasons:
        require(any(m.distinct for m in ir.metrics), 'OMITTED_DISTINCT_REQUIREMENT')
    if 'NEGATION_OR_ABSENCE' in reasons and re.search(r'\bnever\b|\bnot enrolled\b', question, re.I):
        require(any(p.kind == 'exists' and p.negated for p in predicates), 'OMITTED_ABSENCE_REQUIREMENT')
    if 'GROUP_CONDITION' in reasons and (ir.dimensions or re.search(r'\bper\b', question, re.I)):
        require(ir.group_filter is not None, 'OMITTED_GROUP_FILTER')
    if 'MULTIPLE_METRICS' in reasons:
        require(len(ir.metrics) >= 2, 'OMITTED_METRIC')
    if 'RELATIVE_TIME' in reasons:
        require(bool(ir.time_ranges), 'OMITTED_TIME_BOUNDARIES')
    if 'ROW_CONDITION' in reasons and re.search(r'\b(?:where|whose|above|below|before|after|between|since|until|equals?|contains|starts with)\b|[<>=]', question, re.I):
        require(bool(predicates or ir.time_ranges), 'OMITTED_FILTER_REQUIREMENT')
    if 'UNBOUND_FILTER_VALUE' in reasons:
        require(bool(predicates or ir.time_ranges), 'OMITTED_FILTER_VALUE')
    if 'COMPARATIVE_CALCULATION' in reasons:
        require(any(m.aggregation in ('RATIO', 'DIFFERENCE', 'PERCENT_CHANGE') for m in ir.metrics), 'OMITTED_COMPARISON')
    if re.search(r'\bdepartment\b', question, re.I) and re.search(r'\bin\b', question, re.I):
        require(any(p.column and p.column.endswith('.department') for p in predicates), 'OMITTED_DEPARTMENT_FILTER')
    if 'BUSINESS_MEANING' in reasons:
        # A model cannot establish a definition by inventing a threshold.
        matches = [key for key in (definitions or {}) if re.search(r'\b' + re.escape(key) + r'\b', question, re.I)]
        require(bool(matches), 'UNDEFINED_BUSINESS_TERM')
    if 'HEURISTIC_BUSINESS_MAPPING' in reasons:
        configured = any(re.search(r'\b' + re.escape(key) + r'\b', question, re.I) for key in (definitions or {}))
        described = any(re.search(r'\b(?:revenue|income|turnover|earnings)\b',
                                  str(columns[ref].get('description', '')) + ' ' + ref.split('.')[-1], re.I) for ref in refs)
        require(configured or described, 'UNDEFINED_BUSINESS_TERM')
    top = re.search(r'\b(?:top|bottom|first|best|worst|limit)\s+(\d+)\b', question, re.I)
    if top:
        require(ir.limit == min(int(top.group(1)), 1000), 'OMITTED_OR_CONFLICTING_LIMIT')
        if not re.search(r'\blimit\s+\d+', question, re.I):
            require(bool(ir.order_by), 'OMITTED_RANKING')
            direction = 'ASC' if re.search(r'\b(?:bottom|worst)\s+\d+', question, re.I) else 'DESC'
            require(ir.order_by[0].direction == direction, 'SOURCE_RANKING_CONFLICT')
            ranked = re.search(r'\bby\s+(average|avg|mean|number of|count|sum|total|maximum|minimum)\b', question, re.I)
            if ranked:
                operation = {'average': 'AVG', 'avg': 'AVG', 'mean': 'AVG', 'number of': 'COUNT',
                             'count': 'COUNT', 'sum': 'SUM', 'total': 'SUM', 'maximum': 'MAX', 'minimum': 'MIN'}[ranked.group(1).lower()]
                require(ir.order_by[0].metric in metrics and metrics[ir.order_by[0].metric].aggregation == operation,
                        'SOURCE_RANKING_METRIC_CONFLICT')
    return order
