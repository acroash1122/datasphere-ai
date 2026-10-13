from typing import TypedDict, Optional
from langgraph.graph import StateGraph, END
from agents.intent_agent    import run_intent_agent
from agents.planner_agent   import run_planner_agent
from agents.generator_agent import run_generator_agent

# ── Pipeline State ───────────────────────────────────────
class PipelineState(TypedDict):
    user_prompt:   str
    schema_json:   dict
    intent:        Optional[dict]
    plan:          Optional[dict]
    sql_query:     Optional[str]
    status:        str           # 'RUNNING' | 'CLARIFY' | 'APPROVED' | 'ERROR'
    clarify_message: Optional[str]

# ── Node Functions ───────────────────────────────────────
async def node_intent(state: PipelineState) -> PipelineState:
    intent = await run_intent_agent(state['user_prompt'], state['schema_json'])
    state['intent'] = intent
    if intent.get('confidence', 0) < 0.70:
        state['status']          = 'CLARIFY'
        state['clarify_message'] = intent.get('ambiguity_hint', 'Please rephrase your question.')
    return state

async def node_planner(state: PipelineState) -> PipelineState:
    plan = await run_planner_agent(state['intent'], state['schema_json'])
    state['plan'] = plan
    if plan.get('has_schema_issue'):
        state['status'] = 'ERROR'
    return state

async def node_generator(state: PipelineState) -> PipelineState:
    sql = await run_generator_agent(state['user_prompt'], state['schema_json'], state['plan'])
    state['sql_query'] = sql
    state['status']    = 'APPROVED'
    return state
# ── Routing ──────────────────────────────────────────────
def route_after_intent(state: PipelineState) -> str:
    return 'planner' if state['status'] == 'RUNNING' else END

def route_after_planner(state: PipelineState) -> str:
    return 'generator' if state['status'] == 'RUNNING' else END

# ── Build Graph ──────────────────────────────────────────
def build_graph():
    graph = StateGraph(PipelineState)
    graph.add_node('intent',    node_intent)
    graph.add_node('planner',   node_planner)
    graph.add_node('generator', node_generator)
    graph.set_entry_point('intent')
    graph.add_conditional_edges('intent',  route_after_intent,  {'planner': 'planner',  END: END})
    graph.add_conditional_edges('planner', route_after_planner, {'generator': 'generator', END: END})
    graph.add_edge('generator', END)
    return graph.compile()

pipeline = build_graph()

# ── Entry point called from main.py ──────────────────────
async def run_pipeline(user_prompt: str, schema_json: dict) -> dict:
    initial_state = PipelineState(
        user_prompt=user_prompt,
        schema_json=schema_json,
        intent=None, plan=None, sql_query=None,
        status='RUNNING', clarify_message=None
    )
    final_state = await pipeline.ainvoke(initial_state)
    return {
        'status':          final_state['status'],
        'intent':          final_state.get('intent'),
        'plan':            final_state.get('plan'),
        'sql_query':       final_state.get('sql_query'),
        'reasoning_trace': final_state.get('plan', {}).get('plan_steps', []) if final_state.get('plan') else [],
        'clarify_message': final_state.get('clarify_message'),
    }
