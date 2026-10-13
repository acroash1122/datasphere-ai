def format_schema_as_ddl(schema_json: dict) -> str:
    """
    Converts cached schema JSON into CREATE TABLE DDL statements.
    This format matches the training data used to fine-tune the NL2SQL model.

    Example output:
        CREATE TABLE orders (order_id integer, customer_id integer, amount numeric);
        CREATE TABLE customers (customer_id integer, name text);
    """
    statements = []
    for table in schema_json.get('tables', []):
        cols = []
        for col in table.get('columns', []):
            col_def = f"{col['name']} {col['type']}"
            if col.get('is_primary_key'):
                col_def += ' PRIMARY KEY'
            elif not col.get('nullable', True):
                col_def += ' NOT NULL'
            if col.get('is_foreign_key') and col.get('references_table'):
                col_def += f" REFERENCES {col['references_table']}({col['references_column']})"
            cols.append(col_def)
        statements.append(f"CREATE TABLE {table['name']} ({', '.join(cols)});")
    return '\n'.join(statements)


def format_schema_for_prompt(schema_json: dict) -> str:
    """
    Human-readable schema description used by intent and planner agents.
    """
    lines = ['DATABASE SCHEMA (PostgreSQL)', '=' * 40]

    for table in schema_json.get('tables', []):
        lines.append(f"\nTABLE: {table['name']}")
        lines.append('-' * 30)

        for col in table.get('columns', []):
            flags = []
            if col.get('is_primary_key'): flags.append('PRIMARY KEY')
            if col.get('is_foreign_key'):
                flags.append(f"FK -> {col['references_table']}.{col['references_column']}")
            if not col.get('nullable'):   flags.append('NOT NULL')

            flag_str = f" [{', '.join(flags)}]" if flags else ''
            lines.append(f"  {col['name']:30} {col['type']:20}{flag_str}")

    lines.append('\n' + '=' * 40)
    return '\n'.join(lines)


def get_all_table_names(schema_json: dict) -> list:
    return [t['name'] for t in schema_json.get('tables', [])]


def get_all_column_names(schema_json: dict) -> list:
    cols = []
    for table in schema_json.get('tables', []):
        for col in table.get('columns', []):
            cols.append(f"{table['name']}.{col['name']}")
    return cols
