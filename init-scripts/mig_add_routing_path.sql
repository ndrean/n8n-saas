-- Adds routing_path tracking (deterministic vs ai_agent) to execution_logs
-- for all already-provisioned tenant schemas.
DO $$
DECLARE
    t RECORD;
BEGIN
    FOR t IN SELECT schema_name FROM global_registry.tenants LOOP
        EXECUTE FORMAT(
            'ALTER TABLE %I.execution_logs ADD COLUMN IF NOT EXISTS routing_path VARCHAR(20);',
            t.schema_name
        );
    END LOOP;
END $$;
