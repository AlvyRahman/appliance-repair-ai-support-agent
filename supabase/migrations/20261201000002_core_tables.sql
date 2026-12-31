-- Core application tables that do not depend on configuration tables
-- (DB_DESIGN.md sections 4.1, 4.2, 4.3, 4.6)

create table conversations (
  id uuid primary key default gen_random_uuid(),
  status conversation_status not null default 'open',
  customer_name text,
  customer_contact text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  last_message_at timestamptz
);

create index conversations_status_idx on conversations(status);
create index conversations_last_message_idx on conversations(last_message_at desc);

create table messages (
  id bigint generated always as identity primary key,
  conversation_id uuid not null references conversations(id) on delete cascade,
  role message_role not null,
  content text not null,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index messages_conversation_idx
  on messages(conversation_id, created_at);

create table orders (
  id bigint generated always as identity primary key,
  order_number text not null unique,
  customer_name text not null,
  phone text,
  phone_normalized text,
  email text,
  address text,
  zone text,
  appliance text,
  issue text,
  status text not null,
  technician text,
  scheduled_date date,
  time_window text,
  total_amount numeric(10,2),
  paid boolean,
  updated_at timestamptz,
  internal_notes text,
  imported_at timestamptz not null default now()
);

create index orders_phone_idx on orders(phone_normalized);
create index orders_email_idx on orders(lower(email));
create index orders_status_idx on orders(status);

create table knowledge_chunks (
  id bigint generated always as identity primary key,
  source_file text not null,
  section text,
  category text,
  visibility knowledge_visibility not null default 'customer',
  status knowledge_status not null default 'active',
  effective_date date,
  content text not null,
  content_hash text,
  -- gemini-embedding-001 with outputDimensionality: 1536 (EMBEDDING_DIMENSIONS in src/lib/ai/models.ts).
  -- Vector index intentionally deferred per CORE_CHECKLIST postponed items.
  embedding vector(1536),
  created_at timestamptz not null default now()
);

create index knowledge_chunks_source_idx on knowledge_chunks(source_file);
create index knowledge_chunks_visibility_status_idx
  on knowledge_chunks(visibility, status);
