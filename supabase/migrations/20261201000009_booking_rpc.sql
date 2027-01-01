-- Atomic booking creation (CORE_CHECKLIST section 5, ARCHITECTURE.md section 10).
-- Single transaction: idempotency check -> validate calendar/eligibility inputs ->
-- advisory lock on slot (date + window) -> re-count capacity inside lock ->
-- apply TW-1069 capacity reservation -> pick eligible technician -> insert.

create or replace function public.create_booking_atomic(
  p_conversation_id uuid,
  p_customer_name text,
  p_phone text,
  p_email text,
  p_address text,
  p_neighbourhood text,
  p_appliance text,
  p_brand text,
  p_issue text,
  p_booking_date date,
  p_time_window booking_window,
  p_booking_type text,
  p_business_date date,
  p_idempotency_key text
)
returns table (
  booking_id uuid,
  conversation_id uuid,
  status booking_status,
  booking_type text,
  booking_date date,
  time_window booking_window,
  technician_id uuid,
  technician_name text,
  neighbourhood text,
  zone text,
  travel_fee numeric,
  was_existing boolean
)
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_area service_areas%rowtype;
  v_existing bookings%rowtype;
  v_booking bookings%rowtype;
  v_weekday smallint;
  v_window_text text;
  v_lock_key bigint;
  v_tw record;
  v_tw_area_id uuid;
  v_tw_area_fallback_id uuid;
  v_tw_weekday smallint;
  v_tw_window booking_window;
  v_tw_window_text text;
  v_tw1069_tech_id uuid;
  v_candidate_count int := 0;
  v_assigned_tech_id uuid;
  v_assigned_tech_name text;
  v_bookings_used int;
  v_orders_used int;
  v_effective_used int;
  r record;
begin
  if p_conversation_id is null then raise exception 'conversation_id is required'; end if;
  if coalesce(trim(p_customer_name), '') = '' then raise exception 'customer_name is required'; end if;
  if coalesce(trim(p_phone), '') = '' then raise exception 'phone is required'; end if;
  if coalesce(trim(p_address), '') = '' then raise exception 'address is required'; end if;
  if coalesce(trim(p_neighbourhood), '') = '' then raise exception 'neighbourhood is required'; end if;
  if coalesce(trim(p_appliance), '') = '' then raise exception 'appliance is required'; end if;
  if coalesce(trim(p_brand), '') = '' then raise exception 'brand is required'; end if;
  if coalesce(trim(p_issue), '') = '' then raise exception 'issue is required'; end if;
  if p_booking_date is null then raise exception 'booking_date is required'; end if;
  if p_time_window is null then raise exception 'time_window is required'; end if;
  if p_business_date is null then raise exception 'business_date is required'; end if;
  if coalesce(trim(p_idempotency_key), '') = '' then raise exception 'idempotency_key is required'; end if;
  if p_booking_type not in ('standard', 'warranty', 'same_day') then raise exception 'invalid booking_type'; end if;
  if p_booking_date < p_business_date then raise exception 'booking date is in the past'; end if;

  -- Fast-path idempotency check before locking.
  select * into v_existing from public.bookings b where b.idempotency_key = trim(p_idempotency_key) limit 1;
  if found then
    if v_existing.conversation_id <> p_conversation_id then
      raise exception 'idempotency key conflict';
    end if;
    return query
    select v_existing.id, v_existing.conversation_id, v_existing.status, v_existing.booking_type,
           v_existing.booking_date, v_existing.time_window, v_existing.technician_id,
           (select t.name from public.technicians t where t.id = v_existing.technician_id),
           v_existing.neighbourhood, sa.zone, sa.travel_fee, true
    from public.service_areas sa where sa.id = v_existing.service_area_id;
    return;
  end if;

  select * into v_area
  from public.service_areas sa
  where lower(sa.neighbourhood) = lower(trim(p_neighbourhood))
    and sa.active = true
  limit 1;
  if not found then raise exception 'service area not eligible'; end if;

  v_weekday := extract(isodow from p_booking_date)::smallint;
  if v_weekday = 7 then raise exception 'no visits on Sunday'; end if;
  if v_weekday = 6 and p_time_window = 'evening' then raise exception 'no Saturday evening visits'; end if;

  if exists (
    select 1 from public.service_closures sc
    where sc.active = true and sc.closure_date = p_booking_date
  ) then
    raise exception 'date is closed';
  end if;

  -- Unverified public-holiday dates configured in business_settings are uncertain, never assumed open.
  if coalesce(
    (select bs.value from public.business_settings bs where bs.key = 'unverified_public_holiday_dates'),
    '[]'::jsonb
  ) ? p_booking_date::text then
    raise exception 'date closure status is uncertain';
  end if;

  v_window_text := case p_time_window
    when 'morning' then '8:00-12:00'
    when 'afternoon' then '12:00-16:00'
    when 'evening' then '16:00-19:00'
  end;

  -- Serialize concurrent bookings for the same date/window slot.
  v_lock_key := hashtext('tidewell_booking:' || p_booking_date::text || ':' || p_time_window::text);
  perform pg_advisory_xact_lock(v_lock_key);

  -- Re-check idempotency after acquiring lock.
  select * into v_existing from public.bookings b where b.idempotency_key = trim(p_idempotency_key) limit 1;
  if found then
    if v_existing.conversation_id <> p_conversation_id then
      raise exception 'idempotency key conflict';
    end if;
    return query
    select v_existing.id, v_existing.conversation_id, v_existing.status, v_existing.booking_type,
           v_existing.booking_date, v_existing.time_window, v_existing.technician_id,
           (select t.name from public.technicians t where t.id = v_existing.technician_id),
           v_existing.neighbourhood, sa.zone, sa.travel_fee, true
    from public.service_areas sa where sa.id = v_existing.service_area_id;
    return;
  end if;

  -- TW-1069 documented reservation rule:
  -- TW-1069 is a future scheduled order with no technician allocated. It reserves 1 unit of remaining
  -- capacity on the alphabetically first active technician eligible for TW-1069's neighbourhood,
  -- appliance and window that has spare capacity after counting confirmed bookings and assigned
  -- future scheduled orders. This protects capacity without writing a technician onto TW-1069.
  select o.order_number, o.status, o.technician, o.scheduled_date, o.time_window, o.appliance, o.address, o.zone
    into v_tw
  from public.orders o
  where o.order_number = 'TW-1069'
  limit 1;

  if found
     and v_tw.status = 'scheduled'
     and coalesce(trim(v_tw.technician), '') = ''
     and v_tw.scheduled_date is not null
     and v_tw.scheduled_date >= p_business_date
     and v_tw.scheduled_date = p_booking_date
     and lower(trim(v_tw.appliance)) = lower(trim(p_appliance)) -- fast check skipped below for general slots
  then
    null; -- handled generally below
  end if;

  v_tw1069_tech_id := null;
  if found
     and v_tw.status = 'scheduled'
     and coalesce(trim(v_tw.technician), '') = ''
     and v_tw.scheduled_date is not null
     and v_tw.scheduled_date >= p_business_date
     and v_tw.scheduled_date = p_booking_date
  then
    v_tw_window := case v_tw.time_window
      when '8:00-12:00' then 'morning'::booking_window
      when '08:00-12:00' then 'morning'::booking_window
      when '12:00-16:00' then 'afternoon'::booking_window
      when '16:00-19:00' then 'evening'::booking_window
      else null
    end;
    if v_tw_window is not null and v_tw_window = p_time_window then
      select sa.id into v_tw_area_id
      from public.service_areas sa
      where sa.active = true and position(lower(sa.neighbourhood) in lower(coalesce(v_tw.address, ''))) > 0
      order by length(sa.neighbourhood) desc
      limit 1;
      if v_tw_area_id is null then
        select sa.id into v_tw_area_fallback_id
        from public.service_areas sa
        where sa.active = true and sa.zone = v_tw.zone
        order by sa.neighbourhood asc
        limit 1;
        v_tw_area_id := v_tw_area_fallback_id;
      end if;
      v_tw_weekday := extract(isodow from v_tw.scheduled_date)::smallint;
      v_tw_window_text := case v_tw_window
        when 'morning' then '8:00-12:00'
        when 'afternoon' then '12:00-16:00'
        when 'evening' then '16:00-19:00'
      end;

      if v_tw_area_id is not null then
        for r in
          select t.id as tech_id, ta.max_jobs as max_jobs
          from public.technicians t
          join public.technician_availability ta on ta.technician_id = t.id
            and ta.weekday = v_tw_weekday and ta.time_window = v_tw_window
          join public.technician_coverage tc on tc.technician_id = t.id
            and tc.service_area_id = v_tw_area_id
            and lower(tc.appliance_type) = lower(trim(v_tw.appliance))
          where t.active = true
          order by t.name asc
        loop
          select count(*)::int into v_bookings_used
          from public.bookings b
          where b.technician_id = r.tech_id
            and b.booking_date = p_booking_date
            and b.time_window = p_time_window
            and b.status = 'confirmed';

          select count(*)::int into v_orders_used
          from public.orders o
          join public.technicians t2 on lower(t2.name) = lower(trim(o.technician))
          where t2.id = r.tech_id
            and o.status = 'scheduled'
            and o.scheduled_date = p_booking_date
            and o.scheduled_date >= p_business_date
            and o.time_window = v_tw_window_text;

          if (v_bookings_used + v_orders_used) < r.max_jobs then
            v_tw1069_tech_id := r.tech_id;
            exit;
          end if;
        end loop;
      end if;
    end if;
  end if;

  -- Find an eligible technician for the new booking with remaining capacity (after TW-1069 reservation).
  for r in
    select t.id as tech_id, t.name as tech_name, ta.max_jobs as max_jobs
    from public.technicians t
    join public.technician_availability ta on ta.technician_id = t.id
      and ta.weekday = v_weekday and ta.time_window = p_time_window
    join public.technician_coverage tc on tc.technician_id = t.id
      and tc.service_area_id = v_area.id
      and lower(tc.appliance_type) = lower(trim(p_appliance))
    where t.active = true
    order by t.name asc
  loop
    v_candidate_count := v_candidate_count + 1;

    select count(*)::int into v_bookings_used
    from public.bookings b
    where b.technician_id = r.tech_id
      and b.booking_date = p_booking_date
      and b.time_window = p_time_window
      and b.status = 'confirmed';

    -- Count future/current scheduled imported orders assigned to this technician in this window
    -- (jobs occupy the technician's window regardless of which appliance/neighbourhood they are for).
    select count(*)::int into v_orders_used
    from public.orders o
    where o.status = 'scheduled'
      and o.scheduled_date = p_booking_date
      and o.scheduled_date >= p_business_date
      and o.time_window = v_window_text
      and o.technician is not null
      and lower(trim(o.technician)) = lower(r.tech_name);

    v_effective_used := v_bookings_used + v_orders_used
      + (case when v_tw1069_tech_id is not null and r.tech_id = v_tw1069_tech_id then 1 else 0 end);

    if v_effective_used < r.max_jobs then
      v_assigned_tech_id := r.tech_id;
      v_assigned_tech_name := r.tech_name;
      exit;
    end if;
  end loop;

  if v_assigned_tech_id is null then
    if v_candidate_count = 0 then
      raise exception 'no eligible technician capacity for requested slot';
    end if;
    raise exception 'requested slot is full';
  end if;

  begin
    insert into public.bookings (
      conversation_id, customer_name, phone, email, address, neighbourhood, service_area_id,
      appliance, brand, issue, booking_date, time_window, technician_id, booking_type, status, idempotency_key
    ) values (
      p_conversation_id, trim(p_customer_name), trim(p_phone),
      nullif(trim(coalesce(p_email, '')), ''), trim(p_address),
      v_area.neighbourhood, v_area.id, lower(trim(p_appliance)), trim(p_brand), trim(p_issue),
      p_booking_date, p_time_window, v_assigned_tech_id, p_booking_type, 'confirmed', trim(p_idempotency_key)
    )
    returning * into v_booking;
  exception
    when unique_violation then
      select * into v_existing from public.bookings b where b.idempotency_key = trim(p_idempotency_key) limit 1;
      if found then
        return query
        select v_existing.id, v_existing.conversation_id, v_existing.status, v_existing.booking_type,
               v_existing.booking_date, v_existing.time_window, v_existing.technician_id,
               (select t.name from public.technicians t where t.id = v_existing.technician_id),
               v_existing.neighbourhood, v_area.zone, v_area.travel_fee, true
        from public.service_areas sa where sa.id = v_existing.service_area_id;
        return;
      end if;
      raise;
  end;

  return query
  select v_booking.id, v_booking.conversation_id, v_booking.status, v_booking.booking_type,
         v_booking.booking_date, v_booking.time_window, v_booking.technician_id,
         v_assigned_tech_name, v_area.neighbourhood, v_area.zone, v_area.travel_fee, false;
end;
$$;

revoke all on function public.create_booking_atomic(uuid, text, text, text, text, text, text, text, text, date, booking_window, text, date, text) from PUBLIC;
revoke all on function public.create_booking_atomic(uuid, text, text, text, text, text, text, text, text, date, booking_window, text, date, text) from anon;
revoke all on function public.create_booking_atomic(uuid, text, text, text, text, text, text, text, text, date, booking_window, text, date, text) from authenticated;
grant execute on function public.create_booking_atomic(uuid, text, text, text, text, text, text, text, text, date, booking_window, text, date, text) to service_role;
