-- Extensions and enum types (DB_DESIGN.md section 4)

create extension if not exists pgcrypto;
create extension if not exists vector;

create type conversation_status as enum ('open', 'handed_off', 'closed');
create type message_role as enum ('user', 'assistant');
create type handoff_status as enum ('open', 'in_progress', 'resolved');
create type booking_status as enum ('confirmed', 'cancelled', 'completed');
create type booking_window as enum ('morning', 'afternoon', 'evening');
create type knowledge_visibility as enum ('customer', 'staff');
create type knowledge_status as enum ('active', 'superseded', 'review', 'archived');
