-- ============================================================================
-- INVOICES MODULE (CRM-TYPE-SPECIFIC)
-- ============================================================================
-- Defines the provisioning function for the "invoices" table.
-- Called by global_registry.provision_new_tenant() for every new tenant.

CREATE SCHEMA IF NOT EXISTS global_registry;

CREATE OR REPLACE FUNCTION global_registry.provision_invoices_module(
p_schema_name VARCHAR(63)
)
RETURNS VOID AS $$
BEGIN
EXECUTE FORMAT('
    CREATE TABLE %I.invoices (
        id SERIAL PRIMARY KEY,
        invoice_number VARCHAR(100) NOT NULL UNIQUE,
        vendor_name VARCHAR(255) NOT NULL,
        total_amount NUMERIC(12,2) NOT NULL,
        due_date DATE,
        status VARCHAR(50) DEFAULT %L,
        extracted_text TEXT,
        created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
    );', p_schema_name, 'Pending');
END;
$$ LANGUAGE plpgsql;
