-- Row Level Security and privileges (CORE_CHECKLIST 1.6 / DB_DESIGN.md section 9)
-- Model: all access goes through Next.js server code using service_role (BYPASSRLS in Supabase).
-- anon (public anon key) and authenticated (Supabase Auth users) get NO table access:
--   1. RLS enabled on every table with zero policies for anon/authenticated (default deny).
--   2. Table/sequence privileges explicitly revoked from PUBLIC, anon, authenticated.

alter table conversations enable row level security;
alter table messages enable row level security;
alter table orders enable row level security;
alter table bookings enable row level security;
alter table handoffs enable row level security;
alter table knowledge_chunks enable row level security;
alter table service_areas enable row level security;
alter table technicians enable row level security;
alter table technician_coverage enable row level security;
alter table technician_availability enable row level security;
alter table service_closures enable row level security;
alter table pricing_rules enable row level security;
alter table business_settings enable row level security;

revoke all on all tables in schema public from PUBLIC, anon, authenticated;
revoke all on all sequences in schema public from PUBLIC, anon, authenticated;

grant usage on schema public to service_role;
grant select, insert, update, delete on all tables in schema public to service_role;
grant usage, select on all sequences in schema public to service_role;

-- Keep future tables/sequences/functions safe by default as well.
alter default privileges in schema public revoke all on tables from PUBLIC, anon, authenticated;
alter default privileges in schema public revoke all on sequences from PUBLIC, anon, authenticated;
alter default privileges in schema public grant select, insert, update, delete on tables to service_role;
alter default privileges in schema public grant usage, select on sequences to service_role;
alter default privileges in schema public revoke execute on functions from PUBLIC, anon, authenticated;
