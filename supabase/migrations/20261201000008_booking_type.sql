-- Add booking_type to bookings to match ARCHITECTURE.md section 7.1
-- (standard | warranty | same_day). Existing rows default to standard.

alter table public.bookings
  add column if not exists booking_type text not null default 'standard'
  check (booking_type in ('standard', 'warranty', 'same_day'));
