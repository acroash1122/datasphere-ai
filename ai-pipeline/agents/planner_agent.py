import json, os
from langchain_openai import ChatOpenAI
from langchain.prompts import ChatPromptTemplate
from utils.schema_formatter import format_schema_for_prompt

llm = ChatOpenAI(model=os.getenv('LLM_MODEL', 'gpt-4o'), temperature=0, max_tokens=1500)

PLANNER_SYSTEM_PROMPT = """
You are DataSphere's SQL Query Planner Agent for PostgreSQL.
You receive a structured intent JSON and a PostgreSQL schema.
Your job is to produce a step-by-step query execution plan.

Return ONLY a valid JSON object:
{
  "plan_steps": [
    "Step 1: SELECT <columns> FROM <primary_table>",
    "Step 2: JOIN <table2> ON <table1.fk_column = table2.pk_column>",
    "Step 3: WHERE <filter_column> <operator> <value>",
    "Step 4: GROUP BY <grouping_column>",
    "Step 5: ORDER BY <column> <ASC|DESC>",
    "Step 6: LIMIT <n>"
  ],
  "required_tables": ["<list of all tables involved>"],
  "required_columns": ["<table.column for every field used>"],
  "join_conditions": [{"left": "table1.col", "right": "table2.col"}],
  "aggregation": {"function": "<SUM|AVG|COUNT|MIN|MAX|null>", "column": "<col|null>"},
  "has_schema_issue": false,
  "schema_issue_detail": null
}

STRICT RULES:
- Only reference tables and columns that exist in the provided schema.
- If the intent requires a column that does not exist, set has_schema_issue: true.
- Do NOT write actual SQL syntax here — that is the Generator Agent's job.
- plan_steps must be plain English descriptions, not SQL code.
- Return ONLY the JSON. First character must be '{'.
"""

async def run_planner_agent(intent_json: dict, schema_json: dict) -> dict:
    schema_text = format_schema_for_prompt(schema_json)
    intent_str  = json.dumps(intent_json, indent=2)

    prompt = ChatPromptTemplate.from_messages([
        ('system', PLANNER_SYSTEM_PROMPT),
        ('human', 'Schema:\n{schema}\n\nIntent JSON:\n{intent}'),
    ])

    chain  = prompt | llm
    result = await chain.ainvoke({'schema': schema_text, 'intent': intent_str})

    try:
        return json.loads(result.content.strip())
    except json.JSONDecodeError:
        import re
        match = re.search(r'\{.*\}', result.content, re.DOTALL)
        return json.loads(match.group()) if match else {'has_schema_issue': True}
