"""
Local schema linker + FK join planner (plan step 2.4).

Replaces the two GPT-4o calls (intent agent + planner agent) with deterministic code:

    link_schema(question, schema_json)  -> intent dict (links, operations, confidence, ...)
    plan_query(link_result, schema_json) -> plan dict (tables, joins, plan steps, pruned schema)

schema_json is the cached backend shape:
    {tables: [{name, columns: [{name, type, is_primary_key, is_foreign_key,
                                references_table, references_column}]}]}

Nothing here calls the network or loads a model. Qwen only receives the pruned schema.
"""
import re
from collections import deque

from rapidfuzz import fuzz


# ── Vocabulary ──────────────────────────────────────────────────────────────

# Aggregate keywords → SQL operation (SDD keyword table).
OPS = {
    'total': 'SUM', 'sum': 'SUM',
    'average': 'AVG', 'avg': 'AVG', 'mean': 'AVG',
    'count': 'COUNT', 'how many': 'COUNT', 'number of': 'COUNT',
    'maximum': 'MAX', 'max': 'MAX', 'highest': 'MAX', 'largest': 'MAX', 'biggest': 'MAX',
    'minimum': 'MIN', 'min': 'MIN', 'lowest': 'MIN', 'smallest': 'MIN',
}

# Filler words that never name a table or column.
STOP = {
    'the', 'a', 'an', 'of', 'by', 'in', 'for', 'per', 'and', 'or', 'to', 'show', 'me',
    'what', 'is', 'are', 'list', 'give', 'all', 'with', 'each', 'every', 'which', 'top',
    'bottom', 'first', 'last', 'this', 'that', 'these', 'those', 'how', 'many', 'number',
    'from', 'on', 'at', 'who', 'most', 'least', 'was', 'were', 'did', 'do', 'does', 'has',
    'have', 'had', 'be', 'been', 'get', 'find', 'display', 'tell', 'please', 'i', 'we',
    'our', 'my', 'their', 'it', 'its', 'there', 'than', 'between', 'during', 'over',
    'under', 'across', 'within', 'since', 'until', 'up', 'as', 'into', 'about', 'want',
    'see', 'can', 'you', 'limit', 'best', 'worst', 'current', 'previous', 'ago', 'past',
    # comparisons and quantities ("cost more than 100", "at least one order")
    'more', 'less', 'fewer', 'greater', 'above', 'below', 'exceeding', 'equal', 'exactly',
    'one', 'two', 'three', 'half', 'distinct', 'unique', 'different', 'any', 'some', 'only',
    'new', 'ever', 'never', 'not', 'no', 'yet', 'still', 'also', 'just', 'currently',
    # verbs that describe an event, not a column ("orders placed", "customers signed up")
    'placed', 'place', 'signed', 'sign', 'registered', 'register', 'joined', 'join', 'made',
    'make', 'created', 'happened', 'occurred', 'live', 'lives', 'living', 'located', 'belong',
    'belongs', 'included', 'includes', 'include', 'brings', 'bring', 'using',
    'sort', 'sorted', 'oldest', 'newest',
}

# Month names: a time filter, never a table/column link.
MONTHS = {
    'january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september',
    'october', 'november', 'december', 'jan', 'feb', 'mar', 'apr', 'jun', 'jul', 'aug',
    'sep', 'sept', 'oct', 'nov', 'dec',
}

# Time words: they set a time grain or a time filter, never a table/column link.
TIME_WORDS = {
    'day', 'days', 'daily', 'week', 'weeks', 'weekly', 'month', 'months', 'monthly',
    'year', 'years', 'yearly', 'annual', 'annually', 'quarter', 'quarterly', 'today',
    'yesterday', 'trend', 'trends', 'time', 'mom', 'yoy',
}

# Analysis words: they describe the chart / shape of the answer, not the data.
ANALYSIS_WORDS = {
    'share', 'percentage', 'percent', 'proportion', 'breakdown', 'distribution',
    'split', 'compare', 'comparison', 'versus', 'vs', 'ratio', 'overview', 'summary',
    'chart', 'graph', 'plot', 'table', 'report', 'data', 'value', 'values', 'figure',
    'full', 'result', 'results',
}

# Listing language is not a missing schema concept. Unlike unconditional stop
# words, these remain linkable when they really name a cached table or column.
LISTING_WORDS = {'retrieve', 'fetch', 'return', 'record', 'row', 'entry'}

# Built-in generic business synonyms, used only when a word has no direct match and no
# explicit (per-workspace) synonym. Metric words map to a numeric column by name.
METRIC_SYNONYMS = {'revenue', 'sale', 'sales', 'turnover', 'income', 'earning', 'earnings'}
METRIC_COLUMN_NAMES = ['revenue', 'sale', 'amount', 'total', 'price']   # preference order
ORDER_LIKE_WORDS = {'order', 'sale', 'invoice', 'transaction', 'payment', 'purchase'}

# Generic column words: question word -> column names it usually means (preference order).
COLUMN_SYNONYMS = {
    'cost':  ['price', 'cost', 'unit_price', 'amount'],
    'costs': ['price', 'cost', 'unit_price', 'amount'],
    'spend': ['total', 'amount'], 'spent': ['total', 'amount'], 'spending': ['total', 'amount'],
    'worth': ['total', 'amount', 'price'],
}

ENTITY_SYNONYMS = [
    {'customer', 'client', 'buyer', 'shopper', 'purchaser', 'consumer'},
    {'product', 'item', 'good', 'goods', 'sku', 'article', 'merchandise'},
    {'order', 'purchase', 'transaction'},
]

LABEL_COLUMN_NAMES = ['name', 'title', 'label', 'full_name', 'display_name']

TIME_GRAIN_PATTERNS = [
    ('month', r'\bmonthly\b|\b(?:by|per|each|every|a) month\b|\bmonth over month\b|\bmom\b'),
    ('year',  r'\byearly\b|\bannual(?:ly)?\b|\b(?:by|per|each|every|a) year\b|\byear over year\b|\byoy\b'),
    ('week',  r'\bweekly\b|\b(?:by|per|each|every|a) week\b'),
    ('day',   r'\bdaily\b|\b(?:by|per|each|every|a) (?:day|date)\b'),
]

NUMERIC_TYPE = re.compile(r'\b(?:small|big)?int(?:eger)?\d?\b|serial|numeric|decimal|real|double|float|money')
DATE_TYPE    = re.compile(r'date|timestamp')

FUZZ_THRESHOLD = 85
CLARIFY_THRESHOLD = 0.70


# ── Name helpers ────────────────────────────────────────────────────────────

def words(name):
    """'order_items' -> ['order', 'items'], 'orderDate' -> ['order', 'date']"""
    return re.sub(r'([a-z])([A-Z])', r'\1 \2', name).replace('_', ' ').lower().split()


def singular(w):
    if w.endswith('ies') and len(w) > 4:
        return w[:-3] + 'y'
    if w.endswith(('ss', 'us', 'is')):
        return w                       # 'address', 'status', 'analysis'
    if w.endswith('s') and len(w) > 3:
        return w[:-1]
    return w


def _name_words(name, drop_id=True):
    out = [singular(w) for w in words(name)]
    return [w for w in out if w != 'id'] if drop_id else out


def _is_numeric(col):
    t = (col.get('type') or '').lower()
    return bool(NUMERIC_TYPE.search(t)) and 'interval' not in t


def _is_date(col):
    return bool(DATE_TYPE.search((col.get('type') or '').lower()))


def _tables(schema_json):
    return (schema_json or {}).get('tables', []) or []


def _table_map(schema_json):
    return {t['name']: t for t in _tables(schema_json)}


def _column(schema_json, ref):
    """'orders.total' -> column dict or None."""
    if not ref or '.' not in ref:
        return None
    table, col = ref.split('.', 1)
    t = _table_map(schema_json).get(table)
    if not t:
        return None
    return next((c for c in t.get('columns', []) if c['name'] == col), None)


def _table_of(ref):
    return ref.split('.', 1)[0]


def _label_column(table):
    """Most human-readable column of a table: name/title/... else the primary key."""
    cols = table.get('columns', [])
    for want in LABEL_COLUMN_NAMES:
        for c in cols:
            if c['name'].lower() == want:
                return f"{table['name']}.{c['name']}"
    for c in cols:
        if c['name'].lower().endswith('_name'):
            return f"{table['name']}.{c['name']}"
    pk = next((c for c in cols if c.get('is_primary_key')), None)
    return f"{table['name']}.{pk['name']}" if pk else None


# ── Linking one token ───────────────────────────────────────────────────────

def _direct_candidates(tok, schema_json, threshold):
    """
    Fuzzy-match one token (or merged phrase) against table and column names.
    Tiers: table match > exact column-name match > single word of a column name.
    """
    tables, exact_cols, word_cols = [], [], []
    for table in _tables(schema_json):
        tname = ' '.join(_name_words(table['name'], drop_id=False))
        if fuzz.ratio(tok, tname) >= threshold:
            tables.append(table['name'])
        for col in table.get('columns', []):
            cw = _name_words(col['name'])
            if not cw:
                continue
            ref = f"{table['name']}.{col['name']}"
            if fuzz.ratio(tok, ' '.join(cw)) >= threshold:
                exact_cols.append(ref)
            elif ' ' not in tok and max(fuzz.ratio(tok, w) for w in cw) >= threshold:
                word_cols.append(ref)
    return tables or exact_cols or word_cols


def _explicit_synonym(tok, synonyms, schema_json):
    """Per-workspace synonym map, e.g. {'revenue': 'orders.total'}. Invalid targets are ignored."""
    if not synonyms:
        return None
    target = synonyms.get(tok)
    if target is None:
        return None
    targets = target if isinstance(target, (list, tuple)) else [target]
    tmap = _table_map(schema_json)
    valid = [t for t in targets
             if (('.' in t and _column(schema_json, t)) or t in tmap)]
    return valid or None


def _builtin_synonym(tok, schema_json):
    """Generic business words → the most likely table/column of any schema."""
    if tok in METRIC_SYNONYMS:
        best, best_score = None, None
        for table in _tables(schema_json):
            order_like = bool(set(_name_words(table['name'])) & ORDER_LIKE_WORDS)
            for col in table.get('columns', []):
                if not _is_numeric(col) or col.get('is_primary_key') or col.get('is_foreign_key'):
                    continue
                cw = _name_words(col['name'])
                full = ' '.join(cw)
                if full in METRIC_COLUMN_NAMES:
                    exact, rank = 1, METRIC_COLUMN_NAMES.index(full)
                elif cw and cw[-1] in METRIC_COLUMN_NAMES:
                    exact, rank = 0, METRIC_COLUMN_NAMES.index(cw[-1])
                else:
                    continue
                score = (order_like, exact, -rank)
                if best_score is None or score > best_score:
                    best, best_score = f"{table['name']}.{col['name']}", score
        return [best] if best else None

    if tok in COLUMN_SYNONYMS:
        for wanted in COLUMN_SYNONYMS[tok]:
            hits = [f"{t['name']}.{c['name']}" for t in _tables(schema_json)
                    for c in t.get('columns', []) if c['name'].lower() == wanted and _is_numeric(c)]
            if hits:
                return hits[:1]
        return None

    for group in ENTITY_SYNONYMS:
        if tok not in group:
            continue
        for table in _tables(schema_json):
            tw = _name_words(table['name'], drop_id=False)
            if ' '.join(tw) in group or (tw and tw[-1] in group):
                return [table['name']]
    return None


# ── Question parsing helpers ────────────────────────────────────────────────

def _normalise(question):
    return ' '.join(re.findall(r'[a-z0-9]+', (question or '').lower()))


def _value_words(question):
    """
    Words that look like data values, not schema names: capitalised words after the
    first word ('Electronics', 'Lahore', 'West') and quoted text. They don't count
    against confidence when they match no table or column (the model puts them in WHERE).
    """
    text = question or ''
    quoted = re.findall(r"['\"]([^'\"]+)['\"]", text)
    first = re.match(r'\s*\S+', text)
    rest = text[first.end():] if first else text
    capitalised = re.findall(r'\b[A-Z][A-Za-z]+\b', rest)
    out = set()
    for w in capitalised + [w for q in quoted for w in q.split()]:
        out.update(singular(t) for t in re.findall(r'[a-z0-9]+', w.lower()))
    return out


def _is_content(raw, schema_json=None):
    token = singular(raw)
    if token in LISTING_WORDS and not _direct_candidates(token, schema_json, 100):
        return False
    return not (raw in STOP or raw in TIME_WORDS or raw in MONTHS or raw in ANALYSIS_WORDS or raw.isdigit()
                or singular(raw) in STOP or singular(raw) in ANALYSIS_WORDS)


def _merge_phrases(seq, schema_json, extra=()):
    """Greedily merge 2-3 consecutive tokens that spell a multi-word table/column name."""
    phrases = {tuple(p.split()) for p in extra if ' ' in p}
    for table in _tables(schema_json):
        tw = _name_words(table['name'], drop_id=False)
        if len(tw) > 1:
            phrases.add(tuple(tw))
        for col in table.get('columns', []):
            cw = _name_words(col['name'])
            if len(cw) > 1:
                phrases.add(tuple(cw))
    out, i = [], 0
    while i < len(seq):
        for n in (3, 2):
            if tuple(seq[i:i + n]) in phrases:
                out.append(' '.join(seq[i:i + n]))
                i += n
                break
        else:
            out.append(seq[i])
            i += 1
    return out


def _find_ops(q, schema_json):
    """
    Returns ([(keyword, op, start, end)], column_words).
    An op keyword that is also a column name ('average order total') becomes a column
    word when another, different op keyword is present.
    """
    matches = []
    for kw, op in OPS.items():
        for m in re.finditer(rf'\b{kw}\b', q):
            matches.append((kw, op, m.start(), m.end()))
    matches.sort(key=lambda m: m[2])

    col_names = {' '.join(_name_words(c['name']))
                 for t in _tables(schema_json) for c in t.get('columns', [])}
    column_words = set()
    for kw, op, s, e in matches:
        if ' ' in kw or singular(kw) not in col_names:
            continue
        if any(other != kw for other, *_ in matches):
            column_words.add(kw)
    return [m for m in matches if m[0] not in column_words], column_words


def _time_grain(q):
    if re.search(r'\byear and month\b', q):
        return 'month'
    hits = []
    for grain, pattern in TIME_GRAIN_PATTERNS:
        m = re.search(pattern, q)
        if m:
            hits.append((m.start(), grain))
    if hits:
        return min(hits)[1]
    if re.search(r'\btrends?\b|\bover time\b', q):
        return 'month'
    return None


def _group_phrases(q):
    """'total revenue by city and region in 2025' -> ['city', 'region']"""
    out = []
    for m in re.finditer(r'\b(?:by|per|each)\s+([a-z0-9 ]+?)(?=\s+(?:in|for|during|last|this|from|since|where|with|between|top|limit|order)\b|$)', q):
        phrase = m.group(1)
        for part in re.split(r'\s*(?:,|\band\b)\s*', phrase):
            part = part.strip()
            if part and not re.fullmatch(r'\d+', part):
                out.append(part)
    return out


def _part_tokens(part, schema_json):
    seq = [singular(t) for t in part.split() if _is_content(t, schema_json)]
    return _merge_phrases(seq, schema_json)


# ── Public: schema linker ───────────────────────────────────────────────────

def link_schema(question, schema_json, synonyms=None, threshold=FUZZ_THRESHOLD):
    """
    Deterministic intent extraction.

    synonyms = {'revenue': 'orders.total'} (per-workspace; overrides direct matches and
    built-in synonyms; targets that do not exist in the schema are ignored).
    """
    q = _normalise(question)
    raw = q.split()
    syn = {' '.join(singular(w) for w in k.lower().split()): v for k, v in (synonyms or {}).items()}
    trace = []

    # Numbers: years become a time-filter hint, "top N" a limit.
    years = [int(t) for t in raw if re.fullmatch(r'(?:19|20)\d{2}', t)]
    top = re.search(r'\b(top|bottom|first|best|worst|limit)\s+(\d+)\b', q)
    limit = int(top.group(2)) if top else None
    direction = 'ASC' if top and top.group(1) in ('bottom', 'worst') else 'DESC'
    time_grain = _time_grain(q)

    op_matches, column_words = _find_ops(q, schema_json)
    op_kw_words = {w for kw in OPS for w in kw.split()} - column_words

    # Content tokens (in question order), multi-word names merged into one token.
    seq = [singular(t) for t in raw
           if (t in column_words) or (_is_content(t, schema_json) and t not in op_kw_words)]
    seq = _merge_phrases(seq, schema_json, extra=syn.keys())
    tokens = list(dict.fromkeys(seq))

    # 1. Link each token: explicit synonym > direct match > built-in synonym.
    links, sources = {}, {}
    for tok in tokens:
        cands = _explicit_synonym(tok, syn, schema_json)
        if cands:
            sources[tok] = 'synonym'
        else:
            cands = _direct_candidates(tok, schema_json, threshold)
            if cands:
                sources[tok] = 'match'
        if cands:
            links[tok] = cands

    def _context_tables(exclude=None):
        ctx = []
        for t, cs in links.items():
            if t == exclude:
                continue
            tabs = {_table_of(c) for c in cs}
            if len(tabs) == 1:
                ctx.append(tabs.pop())
        return list(dict.fromkeys(ctx))

    for tok in tokens:
        if tok in links:
            continue
        cands = _builtin_synonym(tok, schema_json)
        if cands:
            links[tok] = cands
            sources[tok] = 'builtin'

    # 2. Ambiguity: one word, columns in two+ tables. Another linked word that names one of
    #    those tables settles it ('customer name'); otherwise we must ask.
    ambiguous = {}
    for tok, cands in list(links.items()):
        tabs = list(dict.fromkeys(_table_of(c) for c in cands))
        if len(tabs) < 2 or any('.' not in c for c in cands):
            continue
        ctx = _context_tables(exclude=tok)
        narrowed = [c for c in cands if _table_of(c) in ctx]
        if narrowed and len({_table_of(c) for c in narrowed}) == 1:
            links[tok] = narrowed
        else:
            ambiguous[tok] = cands

    for tok, cands in links.items():
        how = {'synonym': 'workspace synonym', 'builtin': 'built-in synonym'}.get(sources[tok], 'name match')
        trace.append(f"'{tok}' -> {' | '.join(cands)} ({how})")

    def _unique(tok):
        cs = links.get(tok)
        return cs[0] if cs and tok not in ambiguous and len({_table_of(c) for c in cs}) == 1 else None

    # 3. Operations, with the noun right after each keyword as its subject.
    ops, op_subjects = [], {}
    for kw, op, s, e in op_matches:
        subject = None
        for t in _part_tokens(q[e:], schema_json)[:1]:
            subject = t
        if op == 'SUM' and subject and _unique(subject) and '.' not in _unique(subject):
            op = 'COUNT'                # 'total orders' counts rows, it does not sum a table
            trace.append(f"'{kw} {subject}' names a table -> COUNT")
        if op not in ops:
            ops.append(op)
        op_subjects.setdefault(op, subject)

    # 4. Grouping: "by/per/each X"; "top N X by Y" groups by X and orders by Y.
    group_by, dims = [], []
    top_entity = None
    if top:
        after = _part_tokens(q[top.end():], schema_json)
        top_entity = after[0] if after else None
    group_parts = [top_entity] if top_entity else _group_phrases(q)
    for part in group_parts:
        part_words = part.split()
        if any(w in TIME_WORDS for w in part_words) and not _part_tokens(part, schema_json):
            group_by.append(part)
            continue
        for t in _part_tokens(part, schema_json):
            ref = _unique(t)
            if ref:
                dim = ref if '.' in ref else _label_column(_table_map(schema_json)[ref])
                if dim and dim not in dims:
                    dims.append(dim)
                    group_by.append(part)
                break
            if t in ambiguous:
                group_by.append(part)
                break
    if time_grain and time_grain not in group_by:
        group_by.append(time_grain)

    # 5. Metric: first numeric column linked that is not a key or a grouping column.
    target_metric = None
    for tok in tokens:
        ref = _unique(tok)
        if not ref or '.' not in ref or ref in dims:
            continue
        col = _column(schema_json, ref)
        if col and _is_numeric(col) and not col.get('is_primary_key') and not col.get('is_foreign_key'):
            target_metric = ref
            break
    if target_metric and set(ops) <= {'COUNT'} and 'COUNT' in ops and op_subjects.get('COUNT') \
            and _unique(op_subjects['COUNT']) and '.' not in _unique(op_subjects['COUNT']):
        target_metric = None            # 'how many orders ...' counts rows, no metric

    if not ops and (dims or time_grain or re.search(r'\b(?:share|percentage|percent|proportion|breakdown|distribution)\b', q)):
        ops = ['SUM'] if target_metric else ['COUNT']
        trace.append(f"no aggregate keyword -> implied {ops[0]}")

    # 6. Tables, in order: metric/counted table first, then the rest as they appear.
    linked_tables = []
    for tok in tokens:
        ref = _unique(tok)
        if ref:
            linked_tables.append(_table_of(ref))
    for d in dims:
        linked_tables.append(_table_of(d))
    target_table = None
    if target_metric:
        target_table = _table_of(target_metric)
    else:
        for op in ('COUNT', 'SUM', 'AVG', 'MAX', 'MIN'):
            subj = op_subjects.get(op)
            if subj and _unique(subj):
                target_table = _table_of(_unique(subj))
                break
    if not target_table and linked_tables:
        non_dim = [t for t in linked_tables if t not in {_table_of(d) for d in dims}]
        target_table = (non_dim or linked_tables)[0]
    tables = list(dict.fromkeys(([target_table] if target_table else []) + linked_tables))

    # 7. Time column: a date/timestamp column in a linked table (or one FK hop away).
    time_column = None
    if time_grain or years:
        time_column = _pick_time_column(tokens, links, ambiguous, tables, schema_json)
        if time_column and _table_of(time_column) not in tables:
            tables.append(_table_of(time_column))
        if time_column:
            trace.append(f"time column -> {time_column}")
    time_filter = {'column': time_column, 'year': years[0]} if years else None
    if time_filter and len(set(years)) > 1:
        time_filter['years'] = sorted(set(years))

    # 8. Confidence: 60% coverage of content words + 40% "found a table".
    #    Unlinked words that look like data values ('Electronics') are not counted.
    values = [t for t in tokens if t not in links and t in _value_words(question)]
    scored = [t for t in tokens if t not in values]
    covered = len([t for t in scored if t in links]) / max(len(scored), 1)
    has_table = bool(links)
    confidence = round(0.6 * covered + 0.4 * has_table, 2) if links else 0.0
    if ambiguous:
        confidence = min(confidence, 0.6)       # ask instead of guessing between tables

    if time_grain and time_column:
        intent = 'TREND'
    elif dims:
        intent = 'COMPARE'
    elif 'COUNT' in ops:
        intent = 'COUNT'
    elif ops:
        intent = 'AGGREGATE'
    else:
        intent = 'LIST'

    unlinked = [t for t in scored if t not in links]
    ambiguity_hint = None
    if confidence < CLARIFY_THRESHOLD:
        ambiguity_hint = _clarification(ambiguous, unlinked, links, schema_json)

    bare_ranking = re.fullmatch(
        r'(?:(?:show|list|give|find|display)(?: me)? )?(?:the )?(best|worst|top|bottom)(?: \d+)? (.+)',
        q,
    )
    ranking_metric_missing = bool(
        bare_ranking and target_table
        and singular(bare_ranking[2]) == singular(_normalise(target_table))
    )
    if ranking_metric_missing:
        ambiguity_hint = (
            f"What should determine which {bare_ranking[2]} are {bare_ranking[1]}? "
            "Specify the metric to rank by, such as total spending or number of orders."
        )

    grouping_dimension = dims[0] if dims else (time_column if time_grain else None)
    order_by = None
    if limit is not None and top and top.group(1) != 'limit':
        order_by = {'column': target_metric, 'aggregate': ops[0] if ops else None, 'direction': direction}

    return {
        'intent': intent,
        'confidence': max(confidence, 0.0),
        # Backward-compatible name retained; this measures word coverage, not correctness.
        'schema_match_coverage': max(confidence, 0.0),
        'confidence_kind': 'schema_match_coverage',
        'target_table': target_table,
        'target_metric': target_metric,
        'grouping_dimension': grouping_dimension,
        'group_by': group_by,
        'group_columns': dims,
        'operations': ops,
        'limit': limit,
        'order_by': order_by,
        'time_grain': time_grain,
        'time_column': time_column,
        'time_filter': time_filter,
        'tables': tables,
        'links': links,
        'ambiguous': ambiguous,
        'unlinked': unlinked,
        'values': values,
        'ambiguity_hint': ambiguity_hint,
        **({'ranking_metric_missing': True} if ranking_metric_missing else {}),
        'trace': trace,
    }


def _pick_time_column(tokens, links, ambiguous, tables, schema_json):
    # A date column the user named directly wins ('by order date').
    for tok in tokens:
        cs = links.get(tok, [])
        if tok not in ambiguous and len(cs) == 1 and '.' in cs[0]:
            col = _column(schema_json, cs[0])
            if col and _is_date(col):
                return cs[0]

    tmap = _table_map(schema_json)

    def best_in(table_name):
        t = tmap.get(table_name)
        if not t:
            return None
        ranked = []
        for i, c in enumerate(t.get('columns', [])):
            if not _is_date(c):
                continue
            n = c['name'].lower()
            rank = 0 if 'date' in n else 1 if ('created' in n or n.endswith('_at')) else 2
            ranked.append((rank, i, f"{table_name}.{c['name']}"))
        return min(ranked)[2] if ranked else None

    for t in tables:
        hit = best_in(t)
        if hit:
            return hit
    # One FK hop away (e.g. order_items -> orders.order_date).
    edges = fk_edges(schema_json)
    for t in tables:
        for a, _, b, _ in edges:
            nxt = b if a == t else a if b == t else None
            hit = best_in(nxt) if nxt else None
            if hit:
                return hit
    return None


def _clarification(ambiguous, unlinked, links, schema_json):
    if ambiguous:
        tok, cands = next(iter(ambiguous.items()))
        options = ', '.join(cands[:-1]) + f' or {cands[-1]}' if len(cands) > 1 else cands[0]
        return f"Did you mean {options}?"
    names = [t['name'] for t in _tables(schema_json)]
    if not links:
        what = ', '.join(f"'{t}'" for t in unlinked) or 'your question'
        return (f"I couldn't match {what} to any table or column in this database. "
                f"Which table should I use? Available tables: {', '.join(names)}.")
    what = ', '.join(f"'{t}'" for t in unlinked)
    return f"I'm not sure what {what} refers to. Which table or column do you mean?"


# ── Public: FK join planner ─────────────────────────────────────────────────

def fk_edges(schema_json):
    """[('orders', 'customer_id', 'customers', 'id'), ...] from the cached schema."""
    edges = []
    for table in _tables(schema_json):
        for col in table.get('columns', []):
            if col.get('is_foreign_key') and col.get('references_table'):
                edges.append((table['name'], col['name'],
                              col['references_table'], col.get('references_column') or 'id'))
    return edges


def _join_path_detailed(tables, fks):
    """BFS over the FK graph. Returns (tables in join order, [(joined_table, condition)])."""
    graph = {}
    for a, ac, b, bc in fks:
        if a == b:
            continue                    # self-references never help connect two tables
        cond = f"{a}.{ac} = {b}.{bc}"
        graph.setdefault(a, []).append((b, cond))
        graph.setdefault(b, []).append((a, cond))

    tables = list(dict.fromkeys(t for t in tables if t))
    if len(tables) < 2:
        return tables, []

    used, order, joins = {tables[0]}, [tables[0]], []
    for target in tables[1:]:
        if target in used:
            continue
        prev, queue = {t: None for t in order}, deque(order)
        while queue:
            node = queue.popleft()
            if node == target:
                break
            for nxt, cond in graph.get(node, []):
                if nxt not in prev:
                    prev[nxt] = (node, cond)
                    queue.append(nxt)
        if target not in prev:
            return None, []             # no FK path: ask the user instead of guessing
        node, path = target, []
        while prev[node] is not None:
            path.append((node, prev[node][1]))
            node = prev[node][0]
        for t, cond in reversed(path):
            if t not in used:
                used.add(t)
                order.append(t)
                joins.append((t, cond))
    return order, joins


def join_path(tables, fks):
    """Shortest FK join path covering all tables -> (tables, join_conditions) or (None, [])."""
    order, joins = _join_path_detailed(tables, fks)
    if order is None:
        return None, []
    return order, [cond for _, cond in joins]


def plan_query(link_result, schema_json):
    """Deterministic query plan + the pruned schema that goes into Qwen's prompt."""
    tables = list(link_result.get('tables') or [])
    order, joins = _join_path_detailed(tables, fk_edges(schema_json))

    has_issue, detail = False, None
    if order is None:
        has_issue = True
        detail = (f"I couldn't find a foreign-key path connecting {', '.join(tables)}. "
                  f"How are these tables related? Ask your admin to add the foreign key, "
                  f"or ask about one table at a time.")
        order, joins = tables, []

    tmap = _table_map(schema_json)
    if order:
        keep = set(order)
        pruned = {'tables': [_prune_table(tmap[t], keep) for t in order if t in tmap]}
    else:
        pruned = {'tables': list(_tables(schema_json))}   # nothing linked: give Qwen everything

    steps = _plan_steps(link_result, order, joins) if not has_issue else [detail]
    return {
        'tables': order,
        'joins': [cond for _, cond in joins],
        'plan_steps': steps,
        'pruned_schema_json': pruned,
        'has_schema_issue': has_issue,
        'schema_issue_detail': detail,
    }


def _prune_table(table, keep):
    """Copy a table; drop FK references that point outside the pruned schema."""
    cols = []
    for c in table.get('columns', []):
        c = dict(c)
        if c.get('is_foreign_key') and c.get('references_table') not in keep:
            c['is_foreign_key'] = False
            c['references_table'] = None
            c['references_column'] = None
        cols.append(c)
    return {**table, 'columns': cols}


def _plan_steps(lr, order, joins):
    if not order:
        return ['No table matched the question; the whole schema is used.']
    steps = [f"Start from the {order[0]} table."]
    for t, cond in joins:
        steps.append(f"Join {t} on {cond}.")

    tf = lr.get('time_filter')
    if tf and tf.get('column'):
        years = tf.get('years') or [tf['year']]
        steps.append(f"Keep only rows where {tf['column']} falls in {' or '.join(map(str, years))}.")

    grain, tcol = lr.get('time_grain'), lr.get('time_column')
    groups = list(lr.get('group_columns') or [])
    if grain and tcol:
        steps.append(f"Group by {grain} of {tcol} (date_trunc('{grain}', {tcol})).")
    for g in groups:
        steps.append(f"Group by {g}.")

    metric = lr.get('target_metric')
    for op in lr.get('operations') or []:
        if op == 'COUNT' and not metric:
            steps.append(f"Count the {lr.get('target_table') or order[0]} rows.")
        else:
            steps.append(f"Compute {op}({metric or '*'}).")

    ob = lr.get('order_by')
    if ob:
        what = f"{ob['aggregate']}({ob['column'] or '*'})" if ob.get('aggregate') else 'the measure'
        steps.append(f"Sort by {what} {'descending' if ob['direction'] == 'DESC' else 'ascending'}"
                     f" and keep the top {lr.get('limit')}.")
    elif lr.get('limit'):
        steps.append(f"Return at most {lr['limit']} rows.")
    elif grain and tcol:
        steps.append(f"Sort by {grain} ascending.")
    return steps
