"""
Tests for the local schema linker + FK join planner (plan step 2.4).
Pure Python: no model, no network, no database.
"""
import copy

import pytest

from schema_linker import fk_edges, join_path, link_schema, plan_query


# ── Demo schema fixture (API_CONTRACT.md §5, backend schema_json shape) ──────

def col(name, type_, pk=False, fk=None):
    return {
        'name': name, 'type': type_, 'nullable': not pk,
        'is_primary_key': pk, 'is_foreign_key': bool(fk),
        'references_table': fk[0] if fk else None,
        'references_column': fk[1] if fk else None,
    }


@pytest.fixture
def schema():
    return {'tables': [
        {'name': 'customers', 'columns': [
            col('id', 'integer', pk=True), col('name', 'text'), col('email', 'text'),
            col('city', 'text'), col('region', 'text'),
            col('created_at', 'timestamp with time zone')]},
        {'name': 'products', 'columns': [
            col('id', 'integer', pk=True), col('name', 'text'),
            col('category', 'text'), col('price', 'numeric')]},
        {'name': 'orders', 'columns': [
            col('id', 'integer', pk=True), col('customer_id', 'integer', fk=('customers', 'id')),
            col('order_date', 'date'), col('status', 'text'), col('total', 'numeric')]},
        {'name': 'order_items', 'columns': [
            col('id', 'integer', pk=True), col('order_id', 'integer', fk=('orders', 'id')),
            col('product_id', 'integer', fk=('products', 'id')),
            col('quantity', 'integer'), col('unit_price', 'numeric')]},
    ]}


# ── Plan examples ───────────────────────────────────────────────────────────

def test_total_revenue_by_city(schema):
    r = link_schema('total revenue by city', schema)
    assert r['operations'] == ['SUM']
    assert r['group_by'] == ['city']
    assert r['grouping_dimension'] == 'customers.city'
    assert r['target_metric'] == 'orders.total'
    assert r['target_table'] == 'orders'
    assert r['confidence'] >= 0.9
    assert r['ambiguity_hint'] is None
    assert r['ambiguous'] == {}

    p = plan_query(r, schema)
    assert set(p['tables']) == {'orders', 'customers'}
    assert p['joins'] == ['orders.customer_id = customers.id']
    assert p['has_schema_issue'] is False


def test_show_name_is_ambiguous(schema):
    r = link_schema('show name', schema)
    assert 'name' in r['ambiguous']
    assert r['confidence'] <= 0.60
    assert 'customers.name' in r['ambiguity_hint']
    assert 'products.name' in r['ambiguity_hint']
    assert r['ambiguity_hint'].startswith('Did you mean')


def test_unknown_words_need_clarification(schema):
    r = link_schema('how many widgets were sold', schema)
    assert r['confidence'] == 0.0
    assert r['operations'] == ['COUNT']
    assert r['links'] == {}
    assert r['ambiguity_hint'] and 'widget' in r['ambiguity_hint']


# ── Contract examples ───────────────────────────────────────────────────────

def test_monthly_revenue_in_2025_is_a_trend(schema):
    r = link_schema('monthly revenue in 2025', schema)
    assert r['intent'] == 'TREND'
    assert r['time_grain'] == 'month'
    assert r['group_by'] == ['month']
    assert r['time_column'] == 'orders.order_date'
    assert r['time_filter'] == {'column': 'orders.order_date', 'year': 2025}
    assert r['operations'] == ['SUM']           # implied: metric + time grouping
    assert r['target_metric'] == 'orders.total'
    assert r['confidence'] >= 0.70

    p = plan_query(r, schema)
    assert p['tables'] == ['orders'] and p['joins'] == []
    assert any('2025' in s for s in p['plan_steps'])
    assert any("date_trunc('month'" in s for s in p['plan_steps'])


def test_share_of_orders_by_category_joins_through_order_items(schema):
    r = link_schema('share of orders by category', schema)
    assert r['grouping_dimension'] == 'products.category'
    assert r['operations'] == ['COUNT']
    assert r['confidence'] >= 0.70

    p = plan_query(r, schema)
    assert p['tables'] == ['orders', 'order_items', 'products']
    assert set(p['joins']) == {'order_items.order_id = orders.id',
                               'order_items.product_id = products.id'}
    assert [t['name'] for t in p['pruned_schema_json']['tables']] == ['orders', 'order_items', 'products']


def test_top_5_customers_by_total_orders(schema):
    r = link_schema('top 5 customers by total orders', schema)
    assert r['limit'] == 5
    assert r['operations'] == ['COUNT']         # "total orders" counts rows
    assert r['grouping_dimension'] == 'customers.name'
    assert r['order_by']['direction'] == 'DESC'
    assert set(r['tables']) == {'orders', 'customers'}
    assert r['confidence'] >= 0.70


def test_average_order_total_is_avg_not_sum(schema):
    r = link_schema('average order total', schema)
    assert r['operations'] == ['AVG']
    assert r['target_metric'] == 'orders.total'
    assert r['intent'] == 'AGGREGATE'
    assert r['confidence'] >= 0.70


def test_explicit_synonyms_override_builtin(schema):
    r = link_schema('total revenue by city', schema, synonyms={'revenue': 'products.price'})
    assert r['links']['revenue'] == ['products.price']
    assert r['target_metric'] == 'products.price'
    p = plan_query(r, schema)
    assert set(p['tables']) == {'products', 'order_items', 'orders', 'customers'}


def test_invalid_synonym_target_is_ignored(schema):
    r = link_schema('total revenue', schema, synonyms={'revenue': 'nope.missing'})
    assert r['links']['revenue'] == ['orders.total']


def test_explicit_synonym_overrides_direct_match(schema):
    r = link_schema('average price', schema, synonyms={'price': 'order_items.unit_price'})
    assert r['target_metric'] == 'order_items.unit_price'


# ── Linker behaviour ────────────────────────────────────────────────────────

def test_other_word_resolves_ambiguity(schema):
    r = link_schema('show customer names', schema)
    assert r['ambiguous'] == {}
    assert r['links']['name'] == ['customers.name']
    assert r['confidence'] >= 0.70


def test_exact_column_name_beats_partial_word(schema):
    r = link_schema('average price', schema)
    assert r['links']['price'] == ['products.price']   # not order_items.unit_price
    assert r['ambiguous'] == {}


def test_builtin_entity_synonyms(schema):
    r = link_schema('number of orders per client', schema)
    assert r['links']['client'] == ['customers']
    assert r['grouping_dimension'] == 'customers.name'
    assert r['intent'] == 'COMPARE'
    r = link_schema('list all items', schema)
    assert r['links']['item'] == ['products']


def test_how_many_orders_is_count(schema):
    r = link_schema('how many orders were placed in 2024', schema)
    assert r['intent'] == 'COUNT'
    assert r['target_table'] == 'orders'
    assert r['target_metric'] is None
    assert r['time_filter'] == {'column': 'orders.order_date', 'year': 2024}


def test_multi_word_column_phrase(schema):
    r = link_schema('average unit price by category', schema)
    assert r['links']['unit price'] == ['order_items.unit_price']
    assert r['target_metric'] == 'order_items.unit_price'


def test_group_by_month_and_region(schema):
    r = link_schema('revenue by month for each region', schema)
    assert r['intent'] == 'TREND'
    assert r['time_grain'] == 'month'
    assert 'customers.region' in r['group_columns']


@pytest.mark.parametrize('question,grain', [
    ('yearly revenue', 'year'), ('revenue per week', 'week'),
    ('daily orders', 'day'), ('orders by month', 'month'), ('total revenue', None),
])
def test_time_grain_words(schema, question, grain):
    assert link_schema(question, schema)['time_grain'] == grain


def test_partial_coverage_lowers_confidence(schema):
    r = link_schema('orders shipped by courier', schema)
    assert 0.0 < r['confidence'] < 1.0
    assert 'courier' in r['unlinked']


def test_empty_and_missing_schema():
    assert link_schema('', {'tables': []})['confidence'] == 0.0
    assert link_schema('total revenue', None)['confidence'] == 0.0


def test_interval_is_not_numeric():
    s = {'tables': [{'name': 'jobs', 'columns': [
        col('id', 'integer', pk=True), col('duration', 'interval'), col('amount', 'numeric')]}]}
    r = link_schema('total revenue', s)
    assert r['links']['revenue'] == ['jobs.amount']


# ── FK graph + planner ──────────────────────────────────────────────────────

def test_fk_edges(schema):
    assert set(fk_edges(schema)) == {
        ('orders', 'customer_id', 'customers', 'id'),
        ('order_items', 'order_id', 'orders', 'id'),
        ('order_items', 'product_id', 'products', 'id'),
    }


def test_join_path_shortest(schema):
    tables, joins = join_path(['customers', 'products'], fk_edges(schema))
    assert tables == ['customers', 'orders', 'order_items', 'products']
    assert len(joins) == 3


def test_join_path_single_table(schema):
    assert join_path(['orders'], fk_edges(schema)) == (['orders'], [])


def test_join_path_no_path(schema):
    s = copy.deepcopy(schema)
    s['tables'].append({'name': 'suppliers', 'columns': [
        col('id', 'integer', pk=True), col('company', 'text')]})
    assert join_path(['orders', 'suppliers'], fk_edges(s)) == (None, [])


def test_plan_query_reports_schema_issue_when_no_fk_path(schema):
    s = copy.deepcopy(schema)
    s['tables'].append({'name': 'suppliers', 'columns': [
        col('id', 'integer', pk=True), col('company', 'text')]})
    r = link_schema('orders and suppliers', s)
    assert set(r['tables']) == {'orders', 'suppliers'}
    p = plan_query(r, s)
    assert p['has_schema_issue'] is True
    assert 'suppliers' in p['schema_issue_detail'] and '?' in p['schema_issue_detail']
    assert p['joins'] == []


def test_pruned_schema_drops_outside_fk_references(schema):
    r = link_schema('average order total', schema)
    p = plan_query(r, schema)
    pruned = p['pruned_schema_json']['tables']
    assert [t['name'] for t in pruned] == ['orders']
    cust_fk = next(c for c in pruned[0]['columns'] if c['name'] == 'customer_id')
    assert cust_fk['references_table'] is None
    # the original cached schema is never mutated
    orig = next(c for c in schema['tables'][2]['columns'] if c['name'] == 'customer_id')
    assert orig['references_table'] == 'customers'


def test_plan_steps_are_plain_english(schema):
    p = plan_query(link_schema('top 5 customers by total orders', schema), schema)
    assert p['plan_steps'][0] == 'Start from the orders table.'
    assert any('top 5' in s for s in p['plan_steps'])


# ── False clarifications found by the pg_test pipeline evaluation ─────────────

@pytest.mark.parametrize('question, table', [
    ('How many distinct customers have placed at least one order?', 'orders'),
    ('How many orders were placed in December 2025?', 'orders'),
    ('How many new customers signed up in each year?', 'customers'),
    ('What was the total revenue in the first half of 2024 (January to June)?', 'orders'),
    ('Which Electronics products cost more than 100?', 'products'),
    ('Which products cost less than 20?', 'products'),
])
def test_everyday_wording_does_not_trigger_clarification(schema, question, table):
    r = link_schema(question, schema)
    assert r['confidence'] >= 0.70, (r['unlinked'], r['confidence'])
    assert r['ambiguity_hint'] is None
    assert table in r['tables']


def test_cost_means_price(schema):
    r = link_schema('Which products cost less than 20?', schema)
    assert r['links']['cost'] == ['products.price']


def test_capitalised_value_is_not_counted_as_unknown(schema):
    r = link_schema('Which Electronics products cost more than 100?', schema)
    assert r['values'] == ['electronic'] and r['unlinked'] == []


def test_genuinely_unknown_words_still_clarify(schema):
    r = link_schema('how many widgets were sold', schema)
    assert r['confidence'] < 0.70 and r['ambiguity_hint']


@pytest.mark.parametrize('question', [
    'Show the number of orders per month, sorted from oldest to newest.',
    'Count orders by year and month using the order date. Show the full year and month for each result.',
])
def test_monthly_order_count_accepts_sorting_and_display_language(schema, question):
    result = link_schema(question, schema)
    assert result['confidence'] >= 0.70
    assert result['time_grain'] == 'month'
    assert result['time_column'] == 'orders.order_date'
    assert result['operations'] == ['COUNT']


@pytest.mark.parametrize('question', ['Show me the best customers.', 'Top 5 customers'])
def test_bare_ranking_requests_a_metric(schema, question):
    result = link_schema(question, schema)
    assert result.get('ranking_metric_missing')
    assert 'Specify the metric to rank by' in result['ambiguity_hint']


def test_ranking_with_a_metric_does_not_request_one(schema):
    result = link_schema('Show the top 5 customers by total spending', schema)
    assert not result.get('ranking_metric_missing')


@pytest.mark.parametrize('table', ['students', 'devices'])
@pytest.mark.parametrize('wording', [
    'Retrieve all records from the {table} table.',
    'Fetch all rows from {table}.',
    'Return every entry from {table}.',
    'Show all records from {table}.',
    'List all rows from {table}.',
])
def test_listing_language_matches_a_named_table(table, wording):
    schema = {'tables': [{'name': table, 'columns': [col('id', 'integer', pk=True), col('name', 'text')]}]}
    result = link_schema(wording.format(table=table), schema)
    assert result['intent'] == 'LIST'
    assert result['target_table'] == table
    assert result['tables'] == [table]
    assert result['confidence'] == 1.0
    assert result['unlinked'] == []
    assert result['ambiguity_hint'] is None
    assert plan_query(result, schema)['has_schema_issue'] is False


@pytest.mark.parametrize('name', ['records', 'rows', 'entries', 'retrieve', 'fetch', 'return'])
def test_listing_words_still_link_when_they_name_a_real_table(name):
    schema = {'tables': [{'name': name, 'columns': [col('id', 'integer', pk=True)]}]}
    result = link_schema(f'Show all {name}.', schema)
    assert result['target_table'] == name and result['confidence'] == 1.0


@pytest.mark.parametrize('name', ['record', 'row', 'entry', 'retrieve', 'fetch', 'return'])
def test_listing_words_still_link_when_they_name_a_real_column(name):
    schema = {'tables': [{'name': 'students', 'columns': [col('id', 'integer', pk=True), col(name, 'text')]}]}
    result = link_schema(f'Show {name} from students.', schema)
    assert result['links'][name] == [f'students.{name}']


def test_listing_vocabulary_does_not_hide_unknown_tables_or_conditions(schema):
    result = link_schema('Retrieve all records from widgets.', schema)
    assert result['confidence'] < 0.70 and result['ambiguity_hint']
    result = link_schema('Retrieve all records from orders with mysterious quantum filters.', schema)
    assert result['confidence'] < 0.70
    assert 'quantum' in result['unlinked']
