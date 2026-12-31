-- Business configuration tables (DB_DESIGN.md sections 5.1-5.7)
-- Created before bookings, which references service_areas and technicians.

create table service_areas (
  id uuid primary key default gen_random_uuid(),
  neighbourhood text not null unique,
  zone text not null check (zone in ('A', 'B')),
  travel_fee numeric(10,2) not null default 0 check (travel_fee >= 0),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table technicians (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table technician_coverage (
  technician_id uuid not null references technicians(id) on delete cascade,
  service_area_id uuid not null references service_areas(id) on delete cascade,
  appliance_type text not null,
  primary key (technician_id, service_area_id, appliance_type)
);

create table technician_availability (
  id uuid primary key default gen_random_uuid(),
  technician_id uuid not null references technicians(id) on delete cascade,
  weekday smallint not null check (weekday between 1 and 6),
  time_window booking_window not null,
  max_jobs smallint not null default 2 check (max_jobs > 0),
  unique (technician_id, weekday, time_window)
);

create table service_closures (
  id uuid primary key default gen_random_uuid(),
  closure_date date not null unique,
  reason text not null,
  active boolean not null default true,
  created_at timestamptz not null default now()
);

create table pricing_rules (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  description text not null,
  amount numeric(10,2) not null check (amount >= 0),
  calculation_type text not null check (
    calculation_type in ('fixed', 'hourly', 'percentage')
  ),
  active boolean not null default true,
  effective_from date,
  effective_to date,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (effective_to is null or effective_from is null or effective_to >= effective_from)
);

create table business_settings (
  key text primary key,
  value jsonb not null,
  description text,
  updated_at timestamptz not null default now()
);
