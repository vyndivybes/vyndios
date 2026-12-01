-- Run only by a reviewed database administrator after the migration is applied.
-- Group only; never bind the existing broad application role, create passwords,
-- or assign any membership here. Explicit CREATE fails on name collision.
CREATE ROLE vyndi_a01_shadow_reader NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
GRANT USAGE ON SCHEMA vyndi_a01_shadow TO vyndi_a01_shadow_reader;
GRANT SELECT ON vyndi_a01_shadow.source_observation TO vyndi_a01_shadow_reader;
