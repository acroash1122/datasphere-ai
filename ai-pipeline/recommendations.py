"""Schema-only questions: no SQL generation, database clients or records."""
import asyncio
import hashlib
import json
import logging
import re
import threading
from typing import Literal
from pydantic import BaseModel, ConfigDict, Field
import llm_fallback

VERSION = 'schema-questions-v1'
_provider_slot = threading.BoundedSemaphore(1)
logger = logging.getLogger(__name__)


class Column(BaseModel):
    model_config = ConfigDict(extra='forbid', strict=True)
    name: str = Field(min_length=1, max_length=128)
    type: str = Field(max_length=128)
    nullable: bool = False
    is_primary_key: bool = False
    is_foreign_key: bool = False
    references_table: str | None = Field(default=None, max_length=128)
    references_column: str | None = Field(default=None, max_length=128)
    references_schema: str | None = Field(default=None, max_length=128)


class Table(BaseModel):
    model_config = ConfigDict(extra='forbid', strict=True)
    name: str = Field(min_length=1, max_length=128)
    columns: list[Column] = Field(max_length=40)


class RecommendationRequest(BaseModel):
    model_config = ConfigDict(extra='forbid', strict=True)
    tables: list[Table] = Field(max_length=40)


class Reference(BaseModel):
    table: str
    columns: list[str]


class Suggestion(BaseModel):
    id: str
    question: str = Field(min_length=1, max_length=300)
    category: Literal['overview', 'grouping', 'summary', 'trend', 'ranking', 'relationship', 'quality']
    references: list[Reference]


class RecommendationResponse(BaseModel):
    recommendations: list[Suggestion] = Field(max_length=8)
    source: Literal['template', 'model']
    generation_version: str = VERSION


def label(name):
    return re.sub(r'\s+', ' ', re.sub(r'([a-z])([A-Z])', r'\1 \2', name).replace('_', ' ')).strip()


def candidates(schema: RecommendationRequest) -> list[Suggestion]:
    result = []
    tables = {t.name: t for t in schema.tables}

    def add(category, question, refs):
        if len(question) > 300 or any(not re.fullmatch(r'[\w .-]+', r.table) for r in refs):
            return
        key = json.dumps([category, [(r.table, r.columns) for r in refs]])
        result.append(Suggestion(id=hashlib.sha256(key.encode()).hexdigest()[:16],
                                  question=question, category=category, references=refs))

    for t in sorted(schema.tables, key=lambda t: t.name):
        if not t.columns:
            continue
        tl = label(t.name)
        ref = lambda *cols: [Reference(table=t.name, columns=list(cols))]
        add('overview', f'How many records are in {tl}?', ref())
        safe = [c for c in t.columns if re.fullmatch(r'[\w .-]+', c.name)]
        dimensions = [c for c in safe if c.type.lower() in ('text', 'character varying', 'character', 'boolean')
                      and not c.is_primary_key and not c.is_foreign_key][:2]
        numbers = [c for c in safe if c.type.lower() in ('smallint', 'integer', 'bigint', 'numeric', 'decimal', 'real', 'double precision')
                   and not c.is_primary_key and not c.is_foreign_key
                   and not re.search(r'(^|_)id($|_)', c.name, re.I)][:2]
        dates = [c for c in safe if c.type.lower() in ('date', 'timestamp without time zone', 'timestamp with time zone')][:1]
        for c in dimensions:
            add('grouping', f'How many {tl} records are there for each {label(c.name)}?', ref(c.name))
        for c in numbers:
            add('summary', f'What are the minimum, maximum and average {label(c.name)} in {tl}?', ref(c.name))
            add('ranking', f'Which 10 {tl} records have the highest {label(c.name)}?', ref(c.name))
        if dimensions and numbers:
            d, n = dimensions[0], numbers[0]
            add('grouping', f'What is the average {label(n.name)} for each {label(d.name)} in {tl}?', ref(n.name, d.name))
        for c in dates:
            add('trend', f'How many {tl} records are there each month based on {label(c.name)}?', ref(c.name))
        for c in [c for c in safe if c.nullable][:1]:
            add('quality', f'How many {tl} records have a missing {label(c.name)}?', ref(c.name))
        for c in safe:
            target = tables.get(c.references_table) if c.is_foreign_key and c.references_schema == 'public' else None
            # Never infer joins from names. Constraint groups are absent from metadata;
            # use only a declared reference to a sole PK, not a partial composite key.
            pk = [x.name for x in target.columns if x.is_primary_key] if target else []
            if target and target.name != t.name and pk == [c.references_column]:
                add('relationship', f'How many {tl} records are linked to each {label(target.name)} record through {label(c.name)}?',
                    [Reference(table=t.name, columns=[c.name]), Reference(table=target.name, columns=pk)])
    return result


def balanced(items, limit=8):
    buckets, seen = {}, set()
    for item in items:
        norm = re.sub(r'\W+', ' ', item.question).lower().strip()
        if norm in seen:
            continue
        seen.add(norm)
        buckets.setdefault(item.category, []).append(item)
    out = []
    while buckets and len(out) < limit:
        for category in list(buckets):
            if len(out) == limit:
                break
            out.append(buckets[category].pop(0))
            if not buckets[category]:
                del buckets[category]
    return out


def model_selection(pool):
    if not llm_fallback.is_enabled() or not _provider_slot.acquire(blocking=False):
        return None
    try:
        return llm_fallback.select_recommendation_ids([
            {'id': c.id, 'question': c.question, 'category': c.category,
             'references': [r.model_dump() for r in c.references]} for c in pool
        ])
    finally:
        _provider_slot.release()


async def recommend(schema: RecommendationRequest) -> RecommendationResponse:
    pool = balanced(candidates(schema), 24)
    selected, source = [], 'template'
    if pool and llm_fallback.is_enabled():
        try:
            raw = await asyncio.wait_for(asyncio.to_thread(model_selection, pool), timeout=9)
            ids = json.loads(raw) if isinstance(raw, str) and len(raw) <= 4096 else None
            if isinstance(ids, list) and 1 <= len(ids) <= 8 and all(isinstance(i, str) for i in ids):
                by_id = {c.id: c for c in pool}
                if all(i in by_id for i in ids):
                    selected = [by_id[i] for i in dict.fromkeys(ids)]
                    source = 'model'
        except Exception as exc:
            logger.warning('Recommendation selection failed; using templates (%s)', type(exc).__name__)
    return RecommendationResponse(recommendations=balanced(selected + pool), source=source)
