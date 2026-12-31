-- Bookings and handoffs (DB_DESIGN.md sections 4.4, 4.5)
-- Placed after conversations, service_areas and technicians so all FKs resolve.

create table bookings (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references conversations(id),
  customer_name text not null,
  phone text not null,
  email text,
  address text not null,
  neighbourhood text not null,
  service_area_id uuid not null references service_areas(id),
  appliance text not null,
  brand text not null,
  issue text not null,
  booking_date date not null,
  time_window booking_window not null,
  technician_id uuid not null references technicians(id),
  status booking_status not null default 'confirmed',
  idempotency_key text unique,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index bookings_calendar_idx
  on bookings(booking_date, time_window, technician_id, status);
create index bookings_conversation_idx on bookings(conversation_id);

create table handoffs (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references conversations(id),
  reason_code text not null,
  reason text not null,
  summary text not null,
  status handoff_status not null default 'open',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  resolved_at timestamptz
);

create index handoffs_status_created_idx
  on handoffs(status, created_at desc);
create index handoffs_conversation_idx on handoffs(conversation_id);
