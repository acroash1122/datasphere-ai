import asyncio
from typing import Optional
from nl2sql_service import generate_sql

async def run_generator_agent(user_prompt: str, schema_json: dict, plan: Optional[dict] = None) -> str:
    sql = await asyncio.to_thread(generate_sql, user_prompt, schema_json, plan)

    if sql.startswith('```'):
        sql = sql.split('\n', 1)[1].rsplit('```', 1)[0].strip()

    return sql
