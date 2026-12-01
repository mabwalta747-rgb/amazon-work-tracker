-- Amazon Work Tracker: safe day-level sync RPC
-- Adds one function only. It does NOT alter work_weeks columns or existing RLS policies.
-- Run only after reviewing/approving this migration in the Supabase SQL Editor.

create function public.awt_sync_week_atomic(
  p_week_start date,
  p_base_days jsonb,
  p_local_days jsonb,
  p_rate numeric default 400,
  p_ahead jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_user_id uuid := auth.uid();
  v_remote_raw jsonb;
  v_remote jsonb := '{}'::jsonb;
  v_merged jsonb := '{}'::jsonb;
  v_conflicts jsonb := '[]'::jsonb;
  v_day date;
  v_key text;
  v_base text;
  v_local text;
  v_remote_status text;
  v_status text;
  v_updated_at timestamptz;
  v_rate numeric;
  v_ahead jsonb;
begin
  if v_user_id is null then
    raise exception 'Authentication required';
  end if;
  if p_week_start is null or extract(dow from p_week_start) <> 0 then
    raise exception 'week_start must be a Sunday';
  end if;
  if jsonb_typeof(coalesce(p_base_days, '{}'::jsonb)) <> 'object'
     or jsonb_typeof(coalesce(p_local_days, '{}'::jsonb)) <> 'object' then
    raise exception 'base_days and local_days must be JSON objects';
  end if;

  -- Create an initial row if needed. ON CONFLICT plus row lock serializes concurrent devices.
  insert into public.work_weeks(user_id, week_start, days, ahead, rate, updated_at)
  values (v_user_id, p_week_start, coalesce(p_local_days, '{}'::jsonb), coalesce(p_ahead, '{}'::jsonb), coalesce(p_rate, 400), now())
  on conflict (user_id, week_start) do nothing;

  select days, updated_at, rate, ahead
    into v_remote_raw, v_updated_at, v_rate, v_ahead
    from public.work_weeks
   where user_id = v_user_id and week_start = p_week_start
   for update;

  if not found then
    raise exception 'Could not access the work week; check the existing RLS policies';
  end if;

  -- Backward compatibility: old app stored seven statuses as a JSON array.
  if jsonb_typeof(v_remote_raw) = 'array' then
    for v_key, v_status in
      select (p_week_start + (ordinality - 1)::integer)::text, value #>> '{}'
        from jsonb_array_elements(v_remote_raw) with ordinality
    loop
      v_remote := v_remote || jsonb_build_object(v_key, case when v_status in ('unknown','work','off','wl') then v_status else 'unknown' end);
    end loop;
  elsif jsonb_typeof(v_remote_raw) = 'object' then
    v_remote := v_remote_raw;
  end if;

  for v_day in select generate_series(p_week_start, p_week_start + 6, interval '1 day')::date loop
    v_key := v_day::text;
    v_base := coalesce(p_base_days ->> v_key, 'unknown');
    v_local := coalesce(p_local_days ->> v_key, v_base);
    v_remote_status := coalesce(v_remote ->> v_key, 'unknown');

    if v_base not in ('unknown','work','off','wl')
       or v_local not in ('unknown','work','off','wl')
       or v_remote_status not in ('unknown','work','off','wl') then
      raise exception 'Invalid day status for %', v_key;
    end if;

    if v_local = v_base then
      v_status := v_remote_status;
    elsif v_remote_status = v_base or v_local = v_remote_status then
      v_status := v_local;
    else
      v_conflicts := v_conflicts || jsonb_build_array(jsonb_build_object(
        'date', v_key, 'local', v_local, 'remote', v_remote_status
      ));
      v_status := v_remote_status;
    end if;
    v_merged := v_merged || jsonb_build_object(v_key, v_status);
  end loop;

  if jsonb_array_length(v_conflicts) > 0 then
    return jsonb_build_object('conflicts', v_conflicts, 'days', v_remote, 'updated_at', v_updated_at);
  end if;

  update public.work_weeks
     set days = v_merged,
         updated_at = now()
   where user_id = v_user_id and week_start = p_week_start
   returning updated_at, rate, ahead into v_updated_at, v_rate, v_ahead;

  return jsonb_build_object('conflicts', '[]'::jsonb, 'days', v_merged,
                            'updated_at', v_updated_at, 'rate', v_rate, 'ahead', v_ahead);
end;
$$;

revoke all on function public.awt_sync_week_atomic(date, jsonb, jsonb, numeric, jsonb) from public;
revoke all on function public.awt_sync_week_atomic(date, jsonb, jsonb, numeric, jsonb) from anon;
grant execute on function public.awt_sync_week_atomic(date, jsonb, jsonb, numeric, jsonb) to authenticated;
