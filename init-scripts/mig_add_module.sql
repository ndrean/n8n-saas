-- Adds module tagging (contacts, todos, ...) to execution_logs for all
-- already-provisioned tenant schemas, so a future master router can dispatch
-- resumed pending-action callbacks to the correct CRM-type sub-workflow.
DO $$
DECLARE
    t RECORD;
BEGIN
    FOR t IN SELECT schema_name FROM global_registry.tenants LOOP
        EXECUTE FORMAT(
            'ALTER TABLE %I.execution_logs ADD COLUMN IF NOT EXISTS module VARCHAR(20) DEFAULT ''contacts'';',
            t.schema_name
        );
    END LOOP;
END $$;
