-- Tidewell business configuration seed (supabase/seed.sql)
-- Sources (workspace root docs only):
--   DB_DESIGN.md section 5, DOMAIN_RULES.md sections 1-4,
--   IMPLEMENTATION_CHECKLIST.md section 3, tidewell-data-pack-combined.md
-- Idempotent: safe to re-run with `psql -f supabase/seed.sql` (or Supabase CLI seed).

begin;

-- 5.1 Service areas: only the six supported neighbourhoods (DB_DESIGN 5.1).
-- Dunmore and Ashby stopped being served on 1 Jan 2026 and are deliberately NOT inserted.
insert into service_areas (neighbourhood, zone, travel_fee, active)
values
  ('Harlow Bay Central', 'A', 0, true),
  ('Eastgate', 'A', 0, true),
  ('Marlow Heights', 'A', 0, true),
  ('Pinecrest', 'B', 25, true),
  ('Old Harbor', 'B', 25, true),
  ('Fenwick', 'B', 25, true)
on conflict (neighbourhood) do update
  set zone = excluded.zone,
      travel_fee = excluded.travel_fee,
      active = excluded.active,
      updated_at = now();

-- 5.2 Technicians: names and active flag only; personal mobile numbers are never stored.
insert into technicians (name, active)
values
  ('Tom Alvarez', true),
  ('Grace Lin', true),
  ('Dev Patel', true),
  ('Sam Okafor', true)
on conflict (name) do update
  set active = excluded.active,
      updated_at = now();

-- 5.3 Technician coverage by service area (neighbourhood), zone and appliance type.
-- Canonical appliance_type vocabulary (matches lowercase supported appliance names in orders.csv):
--   washing machine, dryer (electric only), dishwasher, refrigerator, freezer,
--   electric oven, electric cooktop, built-in microwave.
-- Expected row counts: Tom 3 areas x 3 types = 9; Grace 6 areas x 2 types = 12;
--   Dev 6 areas x 3 types = 18; Sam 6 areas x 8 types = 48 (total 87).

insert into technician_coverage (technician_id, service_area_id, appliance_type)
select t.id, sa.id, v.appliance_type
from technicians t
join service_areas sa on sa.zone = 'A'
cross join (
  values ('washing machine'), ('dryer'), ('dishwasher')
) as v(appliance_type)
where t.name = 'Tom Alvarez'
on conflict (technician_id, service_area_id, appliance_type) do nothing;

insert into technician_coverage (technician_id, service_area_id, appliance_type)
select t.id, sa.id, v.appliance_type
from technicians t
join service_areas sa on sa.zone in ('A', 'B')
cross join (
  values ('refrigerator'), ('freezer')
) as v(appliance_type)
where t.name = 'Grace Lin'
on conflict (technician_id, service_area_id, appliance_type) do nothing;

insert into technician_coverage (technician_id, service_area_id, appliance_type)
select t.id, sa.id, v.appliance_type
from technicians t
join service_areas sa on sa.zone in ('A', 'B')
cross join (
  values ('electric oven'), ('electric cooktop'), ('built-in microwave')
) as v(appliance_type)
where t.name = 'Dev Patel'
on conflict (technician_id, service_area_id, appliance_type) do nothing;

insert into technician_coverage (technician_id, service_area_id, appliance_type)
select t.id, sa.id, v.appliance_type
from technicians t
join service_areas sa on sa.zone in ('A', 'B')
cross join (
  values
    ('washing machine'), ('dryer'), ('dishwasher'), ('refrigerator'),
    ('freezer'), ('electric oven'), ('electric cooktop'), ('built-in microwave')
) as v(appliance_type)
where t.name = 'Sam Okafor'
on conflict (technician_id, service_area_id, appliance_type) do nothing;

-- 5.4 Technician availability (ISO weekday 1=Mon..6=Sat; Sunday 7 never seeded).
-- Morning and afternoon on each working day; evening on weekdays (1..5) only.
-- Capacity max_jobs = 2 per technician per window.
-- Expected rows: Tom (1-5) 15, Grace (1-6) 17, Dev (2-6) 14, Sam (1-4) 12 -> 58 total.
insert into technician_availability (technician_id, weekday, time_window, max_jobs)
select t.id, d.weekday, w.time_window, 2
from technicians t
cross join (values (1), (2), (3), (4), (5), (6)) as d(weekday)
cross join (
  values ('morning'::booking_window), ('afternoon'::booking_window), ('evening'::booking_window)
) as w(time_window)
where (
  (t.name = 'Tom Alvarez' and d.weekday between 1 and 5)
  or (t.name = 'Grace Lin' and d.weekday between 1 and 6)
  or (t.name = 'Dev Patel' and d.weekday between 2 and 6)
  or (t.name = 'Sam Okafor' and d.weekday between 1 and 4)
)
and (w.time_window <> 'evening' or d.weekday <= 5)
on conflict (technician_id, weekday, time_window) do update
  set max_jobs = excluded.max_jobs;

-- 5.5 Service closures: known holiday closures only (incomplete national holiday list;
-- do not invent other public holidays).
insert into service_closures (closure_date, reason, active)
values
  ('2026-12-24', 'Holiday closure', true),
  ('2026-12-25', 'Holiday closure', true),
  ('2026-12-26', 'Holiday closure', true),
  ('2027-01-01', 'Holiday closure', true)
on conflict (closure_date) do update
  set reason = excluded.reason,
      active = excluded.active;

-- 5.6 Pricing rules from price-list-march-2026.md (effective 1 March 2026) and promotions.md.
-- Percentage rules store the percent value (10 = 10%, 15 = 15%); fixed/hourly store dollars.
-- Zone travel fees stay in service_areas (DB_DESIGN 5.6).
insert into pricing_rules (
  code, description, amount, calculation_type, active, effective_from, effective_to
)
values
  (
    'diagnostic_fee',
    'Diagnostic visit fee; waived when the customer approves the repair during the same visit',
    79.00, 'fixed', true, '2026-03-01', null
  ),
  (
    'labour_hourly_rate',
    'Hourly labour rate; billed in 30-minute steps with a one-hour minimum',
    95.00, 'hourly', true, '2026-03-01', null
  ),
  (
    'same_day_surcharge',
    'Same-day visit surcharge (disclose before confirming same-day booking)',
    40.00, 'fixed', true, '2026-03-01', null
  ),
  (
    'late_cancellation_fee',
    'Late cancellation fee (inside 24 hours of window start or missed visit)',
    35.00, 'fixed', true, '2026-03-01', null
  ),
  (
    'senior_labour_discount',
    'Senior discount (age 65+, ID checked on site): 10% off labour only; non-stackable',
    10.00, 'percentage', true, null, null
  ),
  (
    'tidewell_care_discount',
    'Tidewell Care member discount: 15% off labour only; non-stackable (larger discount applies)',
    15.00, 'percentage', true, null, null
  ),
  -- Expired promotion: seeded inactive with its real dates so it is never treated as active.
  (
    'SPRING15',
    'Expired SPRING15 promotion (1 April - 31 May 2026); expired and must not be accepted',
    15.00, 'percentage', false, '2026-04-01', '2026-05-31'
  )
on conflict (code) do update
  set description = excluded.description,
      amount = excluded.amount,
      calculation_type = excluded.calculation_type,
      active = excluded.active,
      effective_from = excluded.effective_from,
      effective_to = excluded.effective_to,
      updated_at = now();

-- 5.7 Small scalar policy settings (validated with Zod in backend code).
insert into business_settings (key, value, description)
values
  (
    'same_day_cutoff_time',
    '"10:00"'::jsonb,
    'Same-day visit request cutoff in local business time; customer must ask before 10:00'
  ),
  (
    'labour_increment_minutes',
    '30'::jsonb,
    'Labour billing increment in minutes (30-minute steps)'
  ),
  (
    'labour_minimum_minutes',
    '60'::jsonb,
    'Minimum labour charge duration in minutes (one hour)'
  ),
  (
    'discounts_stackable',
    'false'::jsonb,
    'Discounts cannot be combined; the customer gets the larger eligible discount'
  ),
  (
    'discounts_apply_to',
    '"labour"'::jsonb,
    'Discounts apply to labour only, never parts, diagnostic fee or travel fees'
  ),
  (
    'unverified_public_holiday_dates',
    '[]'::jsonb,
    'Public-holiday dates that cannot be assumed open; dates must be verified by the office'
  )
on conflict (key) do update
  set value = excluded.value,
      description = excluded.description,
      updated_at = now();

commit;
