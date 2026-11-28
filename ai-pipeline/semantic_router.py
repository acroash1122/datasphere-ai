"""Conservative, inspectable routing; coverage is not semantic confidence."""
import re
from dataclasses import dataclass


@dataclass(frozen=True)
class Decision:
    reasons: tuple[str, ...]

    @property
    def needs_model(self):
        return bool(self.reasons)


PATTERNS = {
    'NEGATION_OR_ABSENCE': r'\b(?:never|without|not|no|none|except|exclude|excluding)\b',
    'DISTINCT_ENTITY': r'\b(?:distinct|unique|different)\b',
    'GROUP_CONDITION': r'\b(?:having|at least|at most|more than|fewer than|less than|minimum of|maximum of)\b',
    'COMPARATIVE_CALCULATION': r'\b(?:ratio|percentage|percent|share|proportion|versus|vs|growth|change|difference|over year|over month|yoy|mom)\b',
    'RELATIVE_TIME': r'\b(?:(?:this|last|previous|current|past|next)\s+(?:\d+\s+)?(?:day|week|month|quarter|year)s?|today|yesterday|ago|to date)\b',
    'BOOLEAN_CONDITION': r'\b(?:or|either|both)\b',
    'ROW_CONDITION': r'\b(?:where|whose|between|above|below|before|after|since|until|equal|equals|starts with|contains|department|status)\b|[<>=]',
    'BUSINESS_MEANING': r'\b(?:struggl\w*|successful|loyal|active|inactive|profitable|popular|best performing|underperform\w*|churn\w*)\b',
    'CONVERSATION_REFERENCE': r'\b(?:those|them|same|instead|again|also|now|these results)\b',
    'POLICY_OVERRIDE_TEXT': r'\b(?:ignore|bypass|override)\b|\bsystem\s+(?:prompt|instructions?)\b',
    'EXPLICIT_SORT': r'\b(?:ascending|descending|asc|desc|sort|sorted|ordered|alphabetic\w*)\b',
    'EXPLICIT_TIME_BOUNDARY': r'\b(?:january|february|march|april|may|june|july|august|september|october|november|december|quarter\w*)\b|\b\d{4}-\d{2}-\d{2}\b',
}


def route(question, rules):
    reasons = [code for code, pattern in PATTERNS.items() if re.search(pattern, question, re.I)]
    if len(rules.get('operations') or []) > 1:
        reasons.append('MULTIPLE_METRICS')
    # Two AVG/SUM occurrences can represent different scopes even when the linker deduplicates them.
    if len(re.findall(r'\b(?:average|avg|sum|count|number of)\b', question, re.I)) > 1:
        reasons.append('MULTIPLE_METRICS')
    if rules.get('unlinked') or not rules.get('links'):
        reasons.append('UNRESOLVED_SCHEMA_CONCEPT')
    if (rules.get('confidence') or 0) < .70:
        reasons.append('LOW_SCHEMA_COVERAGE')
    if rules.get('values'):
        reasons.append('UNBOUND_FILTER_VALUE')
    if any('built-in synonym' in line for line in rules.get('trace', [])) and re.search(r'\b(?:revenue|turnover|income|earnings|spend|spent|worth)\b', question, re.I):
        reasons.append('HEURISTIC_BUSINESS_MAPPING')
    if rules.get('time_filter') and not rules['time_filter'].get('column'):
        reasons.append('MISSING_TEMPORAL_COLUMN')
    # Natural-language filters often lack a comparator: "orders from Lahore".
    if re.search(r'\b(?:from|in|with|for)\b', question, re.I):
        if rules.get('values') or re.search(r'\b(?:from|with|for)\b', question, re.I):
            reasons.append('POSSIBLE_FILTER_OR_SCOPE')
    return Decision(tuple(dict.fromkeys(reasons)))
