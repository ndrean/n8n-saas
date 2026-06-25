-- ============================================================================
-- CONTACTS MODULE (CRM-TYPE-SPECIFIC)
-- ============================================================================
-- Defines the provisioning function for the "contacts" table.
-- Called by global_registry.provision_new_tenant() for every new tenant.

CREATE SCHEMA IF NOT EXISTS global_registry;

CREATE OR REPLACE FUNCTION global_registry.provision_contacts_module(
p_schema_name VARCHAR(63)
)
RETURNS VOID AS $$
BEGIN
EXECUTE FORMAT('
    CREATE TABLE IF NOT EXISTS %I.contacts (
        id SERIAL PRIMARY KEY,
        first_name VARCHAR(100),
        last_name VARCHAR(100),
        email VARCHAR(255),
        phone VARCHAR(50) UNIQUE,
        company_name VARCHAR(255),
        created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
    );', p_schema_name);

-- Functional index for normalized-phone matching (used by safe_create_contact's
-- conflict check: RIGHT(REGEXP_REPLACE(phone, '[^0-9]','','g'), 9) = ...)
EXECUTE FORMAT('
    CREATE INDEX IF NOT EXISTS %I_contacts_normalized_phone_idx
    ON %I.contacts ((RIGHT(REGEXP_REPLACE(phone, ''[^0-9]'', '''', ''g''), 9)));',
    p_schema_name, p_schema_name);
END;
$$ LANGUAGE plpgsql;
