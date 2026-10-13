import json
import os
from langchain_openai import ChatOpenAI
from langchain.prompts import ChatPromptTemplate
from utils.schema_formatter import format_schema_for_prompt

llm = ChatOpenAI(
    model=os.getenv('LLM_MODEL', 'gpt-4o'),
    temperature=0,       # Temperature 0 = deterministic, no creative guessing
    max_tokens=1000,
)

INTENT_SYSTEM_PROMPT = """
You are DataSphere's Intent Extraction Agent for a PostgreSQL analytics platform.
Your job is to analyze a user's natural language question and extract a structured
analytical intent that can be used to generate a SQL SELECT query.

You will be given:
1. The user's plain-English question
2. The complete PostgreSQL database schema (tables, columns, types, PKs, FKs)

Return ONLY a valid JSON object with NO additional text, NO markdown fences, NO explanation.
The JSON must follow this exact structure:
{
  "intent": "<AGGREGATE | FILTER | COMPARE | TREND | LIST | COUNT>",
  "operations": ["<e.g. SUM, AVG, COUNT, GROUP_BY, ORDER_BY, LIMIT, WHERE>"],
  "target_table": "<primary table name — must exist in schema>",
  "target_metric": "<column to measure — must exist in schema, or null>",
  "grouping_dimension": "<column to group by — must exist in schema, or null>",
  "time_filter": {"column": "<col>", "range": "<e.g. last 30 days>"} or null,
  "filters": [{"column": "<col>", "operator": "<= | >= | = | LIKE>", "value": "<val>"}],
  "order_by": {"column": "<col>", "direction": "ASC|DESC"} or null,
  "limit": <integer or null>,
  "confidence": <float 0.0 to 1.0>,
  "ambiguity_hint": "<null, or a plain-English clarification question if confidence < 0.70>"
}

STRICT RULES:
- target_table and all column names MUST exactly match the provided schema.
- Never invent table or column names that are not in the schema.
- If confidence < 0.70, set ambiguity_hint to a specific clarification question.
- confidence >= 0.70 means the intent is clear enough to proceed to query planning.
- For aggregations (SUM, AVG), target_metric must be a numeric column.
- Return ONLY the JSON object. First character must be '{'.
"""

async def run_intent_agent(user_prompt: str, schema_json: dict) -> dict:
    schema_text = format_schema_for_prompt(schema_json)

    prompt = ChatPromptTemplate.from_messages([
        ('system', INTENT_SYSTEM_PROMPT),
        ('human', 'Database Schema:\n{schema}\n\nUser Question:\n{question}'),
    ])

    chain  = prompt | llm
    result = await chain.ainvoke({'schema': schema_text, 'question': user_prompt})

    try:
        intent_json = json.loads(result.content.strip())
    except json.JSONDecodeError:
        # Fallback: extract JSON from response if model added extra text
        import re
        match = re.search(r'\{.*\}', result.content, re.DOTALL)
        if match:
            intent_json = json.loads(match.group())
        else:
            return {'confidence': 0.0, 'ambiguity_hint': 'Could not parse intent. Please rephrase.'}

    return intent_json
