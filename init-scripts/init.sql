-- ============================================================================
-- GLOBAL DATABASE WORKSPACE INITIALIZATION (CLEAN MULTI-TENANT ENGINE)
-- ============================================================================
-- This file contains ONLY universal, CRM-type-agnostic structures:
-- tenant registry, routing, and the execution_logs audit/log table.
-- Business-specific tables (contacts, invoices, ...) live in their own
-- modules (contacts.sql, invoices.sql, ...) loaded alongside this file.

-- 1. Enable pgvector and cryptographic utilities at database startup
CREATE EXTENSION IF NOT EXISTS vector;
CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- 2. Create orchestration schema
CREATE SCHEMA IF NOT EXISTS global_registry;

-- 3. Create global tenants routing table
CREATE TABLE IF NOT EXISTS global_registry.tenants (
tenant_id          VARCHAR(50) PRIMARY KEY,
company_name       VARCHAR(255) NOT NULL,
schema_name        VARCHAR(63) NOT NULL UNIQUE CHECK (schema_name ~ '^[a-z0-9_]+$'),
is_active          BOOLEAN NOT NULL DEFAULT TRUE,
created_at         TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
updated_at         TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

-- Index the tenant lookup key for instant routing queries
CREATE INDEX IF NOT EXISTS idx_tenants_routing
ON global_registry.tenants (tenant_id) WHERE is_active = TRUE;

-- 4. Module registry — maps (workflow_name, action) → workflow_id + params schema for dynamic routing
CREATE TABLE IF NOT EXISTS global_registry.module_registry (
  workflow_name  TEXT    NOT NULL,
  action         TEXT    NOT NULL,
  workflow_id    TEXT    NOT NULL,
  params_schema  JSONB   NOT NULL DEFAULT '{"required":[],"optional":[]}',
  prompt_hint    TEXT    NOT NULL DEFAULT '',
  active         BOOLEAN NOT NULL DEFAULT true,
  PRIMARY KEY (workflow_name, action)
);
GRANT SELECT ON global_registry.module_registry TO n8n_router;

-- 5. Dynamic Mapping Table linking communication channels to Tenant IDs
CREATE TABLE IF NOT EXISTS global_registry.user_mappings (
    id SERIAL PRIMARY KEY,
    user_identifier    VARCHAR(100) NOT NULL UNIQUE, -- Telegram Chat ID (e.g. '7363939976') or handle (e.g. '@nevendrean')
    tenant_id          VARCHAR(50) NOT NULL REFERENCES global_registry.tenants(tenant_id) ON DELETE CASCADE,
    created_at         TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

-- Optimize the mapping lookup search indexes
CREATE INDEX IF NOT EXISTS idx_user_mappings_lookup
ON global_registry.user_mappings (user_identifier);

-- 6. RESTRICTED ROUTER ROLE (used by the n8n Postgres credential)
-- Read-only on the tenant registry; per-tenant CRUD grants are applied by
-- provision_new_tenant() below. Never grant write access to global_registry
-- directly to this role -- tenant provisioning must go through the
-- SECURITY-controlled functions in this file.
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'n8n_router') THEN
    CREATE ROLE n8n_router WITH LOGIN PASSWORD '7TX2ZAJs4sO12nPEulScFtPdeRHG1tWd'; -- keep in sync with n8n Postgres credential / .env
  END IF;
END
$$;

GRANT USAGE ON SCHEMA global_registry TO n8n_router;
GRANT SELECT ON global_registry.tenants, global_registry.user_mappings TO n8n_router;

-- 6b/6c. NL2SQL read-only roles — retired. Classification and SQL execution are
-- now fully deterministic in module subworkflows; no LLM-generated SQL runs
-- against the DB, so these roles are no longer needed.
-- (n8n_nl2sql_ro, n8n_nl2sql_todos_ro — kept in git history for reference)

-- 7. TENANT SCHEMA PROVISIONER (AUTOMATED SCHEMA GENERATOR)

CREATE OR REPLACE FUNCTION global_registry.provision_new_tenant(
p_tenant_id    VARCHAR(50),
p_company_name VARCHAR(255)
)
RETURNS VARCHAR(63) AS $$
DECLARE
v_schema_name VARCHAR(63);
BEGIN
v_schema_name := 'customer_' || LOWER(REGEXP_REPLACE(p_tenant_id, '[^a-z0-9_]', '_', 'g'));

IF EXISTS (SELECT 1 FROM global_registry.tenants WHERE tenant_id = p_tenant_id) THEN
    RAISE EXCEPTION 'Tenant ID % already exists in registry.', p_tenant_id;
END IF;

IF EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = v_schema_name) THEN
    RAISE EXCEPTION 'Physical database schema % already exists.', v_schema_name;
END IF;

INSERT INTO global_registry.tenants (tenant_id, company_name, schema_name)
VALUES (p_tenant_id, p_company_name, v_schema_name);

-- Build dynamic isolated namespace
EXECUTE FORMAT('CREATE SCHEMA %I;', v_schema_name);

-- Create structural Table: Execution Logs (universal, CRM-type-agnostic)
-- with local 768 dimension vector size, plus pending-action confirmation fields
EXECUTE FORMAT('
    CREATE TABLE %I.execution_logs (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        triggered_by VARCHAR(50) NOT NULL,
        channel VARCHAR(20) NOT NULL,
        raw_input TEXT NOT NULL,
        summary TEXT,
        tags VARCHAR(50)[],
        action VARCHAR(50),
        routing_path VARCHAR(20),      -- ''deterministic'' or ''ai_agent'' (which branch produced the reply)
        module VARCHAR(20) DEFAULT ''contacts'', -- which CRM module owns this log/pending action (contacts, todos, ...)
        confidence NUMERIC(3,2),
        needs_heavy_reasoning BOOLEAN DEFAULT FALSE,
        needs_retrieval BOOLEAN DEFAULT FALSE, -- Track if vector search context lookup was initiated
            router_model VARCHAR(50),              -- Track classification engine for audit trails
            router_prompt_version VARCHAR(50),     -- Track prompt iterations over time
        reason TEXT,
        summary_embedding vector(768), -- Set to match local mnomic-embed-text dimension size
        status VARCHAR(20),            -- pending / confirmed / rejected / expired (update/delete confirmation flow)
        proposed_params JSONB,         -- staged action+params awaiting user confirmation
        workflow_id TEXT,              -- which module workflow owns this pending action (for dynamic callback routing)
        prompt_tokens     INTEGER,
        completion_tokens INTEGER,
        total_tokens      INTEGER,
        output            TEXT,
        error_message     TEXT,
        error_node        VARCHAR(100),
        generated_sql     TEXT,
        logged_at         TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
        completed_at      TIMESTAMP WITH TIME ZONE
    );', v_schema_name);

-- Provision business-specific modules (defined in contacts.sql, invoices.sql, ...)
PERFORM global_registry.provision_contacts_module(v_schema_name);
PERFORM global_registry.provision_invoices_module(v_schema_name);
PERFORM global_registry.provision_todos_module(v_schema_name);

-- Grant the restricted router role scoped CRUD per business table.
-- All SQL in subworkflows is hardcoded + parameterized; no LLM generates writes.
-- execution_logs: no DELETE — rows are audit records, never erased by workflows.
-- invoices: read-only for now — no write workflow exists yet.
EXECUTE FORMAT('GRANT USAGE ON SCHEMA %I TO n8n_router;', v_schema_name);
EXECUTE FORMAT('GRANT SELECT, INSERT, UPDATE, DELETE ON %I.contacts TO n8n_router;', v_schema_name);
EXECUTE FORMAT('GRANT SELECT, INSERT, UPDATE, DELETE ON %I.todos TO n8n_router;', v_schema_name);
EXECUTE FORMAT('GRANT SELECT, INSERT, UPDATE ON %I.execution_logs TO n8n_router;', v_schema_name);
EXECUTE FORMAT('GRANT SELECT ON %I.invoices TO n8n_router;', v_schema_name);
EXECUTE FORMAT('GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA %I TO n8n_router;', v_schema_name);

RAISE NOTICE 'Successfully provisioned isolated schema structures for %.', v_schema_name;

-- Return the generated schema back to n8n (Placed safely INSIDE the execution block!)
RETURN v_schema_name;


EXCEPTION
WHEN OTHERS THEN
RAISE EXCEPTION 'Catastrophic failure provisioning tenant: %', SQLERRM;
END;
$$ LANGUAGE plpgsql
SECURITY DEFINER;

GRANT EXECUTE ON FUNCTION global_registry.provision_new_tenant(VARCHAR, VARCHAR) TO n8n_router;
GRANT UPDATE ON global_registry.tenants TO n8n_router;
GRANT INSERT ON global_registry.user_mappings TO n8n_router;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA global_registry TO n8n_router;

-- ── Migration: token tracking columns for existing tenant schemas ────────────
-- Safe to re-run (ADD COLUMN IF NOT EXISTS). Run once after deploying this
-- version against an already-provisioned database.
DO $$
DECLARE v_schema TEXT;
BEGIN
  FOR v_schema IN SELECT schema_name FROM global_registry.tenants LOOP
    EXECUTE FORMAT('ALTER TABLE %I.execution_logs ADD COLUMN IF NOT EXISTS prompt_tokens     INTEGER', v_schema);
    EXECUTE FORMAT('ALTER TABLE %I.execution_logs ADD COLUMN IF NOT EXISTS completion_tokens INTEGER', v_schema);
    EXECUTE FORMAT('ALTER TABLE %I.execution_logs ADD COLUMN IF NOT EXISTS total_tokens      INTEGER', v_schema);
    RAISE NOTICE 'Migrated token columns on %.execution_logs', v_schema;
  END LOOP;
END $$;
