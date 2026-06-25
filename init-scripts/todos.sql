-- ============================================================================
-- TODOS MODULE (CRM-TYPE-SPECIFIC)
-- ============================================================================
-- Defines the provisioning function for the "todos" table.
-- Called by global_registry.provision_new_tenant() for every new tenant.

CREATE SCHEMA IF NOT EXISTS global_registry;

CREATE OR REPLACE FUNCTION global_registry.provision_todos_module(
p_schema_name VARCHAR(63)
)
RETURNS VOID AS $$
BEGIN
EXECUTE FORMAT('
    CREATE TABLE IF NOT EXISTS %I.todos (
        id          SERIAL PRIMARY KEY,
        subject     VARCHAR(255) NOT NULL,
        due_date    DATE,
        created_by  BIGINT,
        done        BOOLEAN NOT NULL DEFAULT FALSE,
        start_date  DATE NOT NULL DEFAULT CURRENT_DATE,
        created_at  TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
    );', p_schema_name);

EXECUTE FORMAT('
    CREATE INDEX IF NOT EXISTS %I_todos_due_date_idx
    ON %I.todos (due_date) WHERE done = FALSE;',
    p_schema_name, p_schema_name);
END;
$$ LANGUAGE plpgsql;
