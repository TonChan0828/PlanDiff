-- G-97: 既存の表と RLS を使い、空のメモは null で保持する。
alter table public.synced_events
  add column memo text check (char_length(memo) <= 1000),
  add column occurrence_edited boolean not null default false;
alter table public.recurring_rules
  add column memo text check (char_length(memo) <= 1000);

drop function public.update_recurring_rule(
  uuid, text, text, smallint[], time, time, text, date, date, timestamptz, date
);

create function public.update_recurring_rule(
  p_rule_id uuid,
  p_title text,
  p_pattern text,
  p_weekdays smallint[],
  p_start_time time,
  p_end_time time,
  p_timezone text,
  p_starts_on date,
  p_ends_on date,
  -- 「今日」の境界はタイムゾーン計算を伴うため、アプリ側(todayBoundary)で求めて渡す。
  -- p_threshold: ルールのタイムゾーンでの今日0時(UTC)、p_today: 同じ今日の日付
  p_threshold timestamptz,
  p_today date,
  p_memo text default null,
  p_set_memo boolean default false
)
returns boolean
language plpgsql
security invoker
set search_path = ''
as $$
declare
  updated_count integer;
  event_prefix text := 'rec:' || p_rule_id::text || ':';
begin
  if auth.uid() is null then
    raise exception 'Authentication required' using errcode = '28000';
  end if;

  update public.recurring_rules
  set title = p_title,
      memo = case when p_set_memo then p_memo else memo end,
      pattern = p_pattern,
      weekdays = p_weekdays,
      start_time = p_start_time,
      end_time = p_end_time,
      timezone = p_timezone,
      starts_on = p_starts_on,
      ends_on = p_ends_on,
      inactivity_since = pg_catalog.now(),
      pause_review_after = null
  where id = p_rule_id;
  get diagnostics updated_count = row_count;

  -- 存在しない・他人のルール(RLSで見えない)なら何も変更しない。
  if updated_count = 0 then
    return false;
  end if;

  -- like はワイルドカードを解釈するため、接頭辞は文字列の先頭一致で比べる。
  delete from public.synced_events
  where source = 'app'
    and pg_catalog.left(google_event_id, pg_catalog.length(event_prefix)) = event_prefix
    and start_at >= p_threshold;

  delete from public.recurring_exceptions
  where rule_id = p_rule_id
    and occurrence_date >= p_today;

  -- ここまでのどこかで失敗したら、上のルール更新も含めて全て取り消される。
  return true;
end;
$$;

revoke all on function public.update_recurring_rule(
  uuid, text, text, smallint[], time, time, text, date, date, timestamptz, date, text, boolean
) from public, anon, service_role;
grant execute on function public.update_recurring_rule(
  uuid, text, text, smallint[], time, time, text, date, date, timestamptz, date, text, boolean
) to authenticated;

-- G-106: ドラッグ対象の回から先の定期予定を一つのトランザクションで差し替える。
create function public.split_recurring_rule_for_drag(
  p_event_id uuid,
  p_expected_start timestamptz,
  p_expected_end timestamptz,
  p_new_start timestamptz,
  p_new_end timestamptz
)
returns text
language plpgsql
security invoker
set search_path = ''
as $$
declare
  occurrence public.synced_events%rowtype;
  rule public.recurring_rules%rowtype;
  event_prefix text;
  cutoff date;
  new_date date;
  new_start time;
  new_end time;
  day_shift integer;
  new_pattern text;
  new_weekdays smallint[];
begin
  if auth.uid() is null then
    raise exception 'Authentication required' using errcode = '28000';
  end if;

  -- タイマーの作成・停止と同じロックで、既に紐づく実績を確認する。
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('plandiff:timer:' || auth.uid()::text, 0)
  );
  select * into occurrence from public.synced_events
    where id = p_event_id and source = 'app'
      and google_event_id ~ '^rec:[0-9a-f-]{36}:[0-9]{4}-[0-9]{2}-[0-9]{2}$';
  if not found then return 'stale'; end if;

  select * into rule from public.recurring_rules
    where id = pg_catalog.split_part(occurrence.google_event_id, ':', 2)::uuid
    for update;
  if not found then return 'stale'; end if;

  event_prefix := 'rec:' || rule.id::text || ':';
  cutoff := pg_catalog.right(occurrence.google_event_id, 10)::date;
  if cutoff < rule.starts_on or (rule.ends_on is not null and cutoff > rule.ends_on)
    then return 'stale'; end if;

  -- 更新中の予定を待ち、確認から削除まで同じ行を保持する。
  perform 1 from public.synced_events
    where user_id = rule.user_id and source = 'app'
      and pg_catalog.left(google_event_id, pg_catalog.length(event_prefix)) = event_prefix
      and google_event_id >= event_prefix || cutoff::text
    for update;

  select * into occurrence from public.synced_events where id = p_event_id;
  if not found or occurrence.start_at is distinct from p_expected_start
    or occurrence.end_at is distinct from p_expected_end then return 'stale'; end if;

  if exists (
    select 1 from public.recurring_rule_pauses where rule_id = rule.id
      and (ends_on is null or ends_on > cutoff)
  ) then return 'paused'; end if;
  if exists (
    select 1 from public.recurring_exceptions where rule_id = rule.id
      and occurrence_date >= cutoff
  ) then return 'exception'; end if;
  if exists (
    select 1 from public.time_entries where user_id = rule.user_id
      and pg_catalog.left(google_event_id, pg_catalog.length(event_prefix)) = event_prefix
      and google_event_id >= event_prefix || cutoff::text
  ) then return 'linked'; end if;
  if exists (
    select 1 from public.synced_events e where e.user_id = rule.user_id and e.source = 'app'
      and pg_catalog.left(e.google_event_id, pg_catalog.length(event_prefix)) = event_prefix
      and e.google_event_id >= event_prefix || cutoff::text
      and (e.occurrence_edited or e.title is distinct from rule.title
        or e.memo is distinct from rule.memo
        or e.start_at is distinct from
          ((pg_catalog.right(e.google_event_id, 10)::date + rule.start_time) at time zone rule.timezone)
        or e.end_at is distinct from
          ((pg_catalog.right(e.google_event_id, 10)::date + rule.end_time) at time zone rule.timezone))
  ) then
    return 'edited';
  end if;

  new_date := (p_new_start at time zone rule.timezone)::date;
  new_start := (p_new_start at time zone rule.timezone)::time;
  new_end := (p_new_end at time zone rule.timezone)::time;
  if new_date is null or new_end is null or new_start >= new_end
    or new_date <> (p_new_end at time zone rule.timezone)::date then return 'invalid-time'; end if;
  day_shift := new_date - cutoff;
  new_pattern := rule.pattern;
  new_weekdays := rule.weekdays;
  if day_shift % 7 <> 0 and rule.pattern in ('weekly', 'weekdays') then
    new_pattern := 'weekly';
    select array_agg((((weekday + day_shift) % 7 + 7) % 7)::smallint order by ((weekday + day_shift) % 7 + 7) % 7)
      into new_weekdays
      from pg_catalog.unnest(case when rule.pattern = 'weekdays'
        then array[1,2,3,4,5]::smallint[] else rule.weekdays end) as weekday;
  end if;

  delete from public.synced_events where user_id = rule.user_id and source = 'app'
    and pg_catalog.left(google_event_id, pg_catalog.length(event_prefix)) = event_prefix
    and google_event_id >= event_prefix || cutoff::text;
  if cutoff = rule.starts_on then
    delete from public.recurring_rules where id = rule.id;
  else
    update public.recurring_rules set ends_on = cutoff - 1 where id = rule.id;
  end if;
  insert into public.recurring_rules (
    user_id, title, memo, pattern, weekdays, start_time, end_time, timezone,
    starts_on, ends_on, origin, auto_adjust_enabled, inactivity_since
  ) values (
    rule.user_id, rule.title, rule.memo, new_pattern, new_weekdays, new_start, new_end, rule.timezone,
    new_date, rule.ends_on + day_shift, rule.origin, rule.auto_adjust_enabled, pg_catalog.now()
  );
  return 'ok';
end;
$$;

revoke all on function public.split_recurring_rule_for_drag(uuid, timestamptz, timestamptz, timestamptz, timestamptz)
  from public, anon, service_role;
grant execute on function public.split_recurring_rule_for_drag(uuid, timestamptz, timestamptz, timestamptz, timestamptz)
  to authenticated;

-- 分割前のルールを読んだ同時リクエストによる再挿入を、既存の休止チェックと同じロックで抑止する。
create or replace function public.guard_paused_recurring_event()
returns trigger language plpgsql security invoker set search_path = '' as $$
declare
  v_rule_id uuid;
  v_occurrence_date date;
begin
  if new.source <> 'app' or new.google_event_id !~ '^rec:[0-9a-f-]{36}:[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
    return new;
  end if;
  -- 学習側の再生成と重なっても、手動編集された回を上書きしない。
  if tg_op = 'UPDATE' and old.occurrence_edited and not new.occurrence_edited then
    return null;
  end if;
  v_rule_id := split_part(new.google_event_id, ':', 2)::uuid;
  v_occurrence_date := split_part(new.google_event_id, ':', 3)::date;
  perform 1 from public.recurring_rules r where r.id = v_rule_id and r.user_id = new.user_id
    and (tg_op = 'UPDATE' or (r.starts_on <= v_occurrence_date
      and (r.ends_on is null or r.ends_on >= v_occurrence_date)))
    for update;
  if tg_op = 'INSERT' and not found then return null; end if;
  if exists (select 1 from public.recurring_rule_pauses p
    where p.rule_id = v_rule_id and v_occurrence_date >= p.starts_on
      and (p.ends_on is null or v_occurrence_date < p.ends_on)) then
    return null;
  end if;
  return new;
end;
$$;

-- G-105: 別タブで開始された別のタイマーを、古いヘッダーから停止しない。
create function public.stop_timer_if_current(p_entry_id uuid)
returns boolean
language plpgsql
security invoker
set search_path = ''
as $$
declare
  timer_user_id uuid := auth.uid();
begin
  if timer_user_id is null then
    raise exception 'Authentication required' using errcode = '28000';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('plandiff:timer:' || timer_user_id::text, 0)
  );
  update public.time_entries set end_at = pg_catalog.clock_timestamp()
    where user_id = timer_user_id and id = p_entry_id and end_at is null;
  return found;
end;
$$;

revoke all on function public.stop_timer_if_current(uuid) from public, anon, service_role;
grant execute on function public.stop_timer_if_current(uuid) to authenticated;


-- 個別回への編集を学習補正で消さない。
create or replace function public.apply_recurring_rule_learning(
  p_rule_id uuid, p_previous_start time, p_previous_end time,
  p_new_start time, p_new_end time, p_now timestamptz default now()
) returns boolean language plpgsql security invoker set search_path = '' as $$
declare r public.recurring_rules%rowtype;
begin
  select * into r from public.recurring_rules
    where id = p_rule_id and user_id = (select auth.uid()) for update;
  if not found or not r.auto_adjust_enabled
    or r.start_time <> p_previous_start or r.end_time <> p_previous_end
    or (r.last_learned_at is not null and r.last_learned_at > p_now - interval '7 days')
    or exists (select 1 from public.recurring_rule_pauses p where p.rule_id = r.id
      and (p.ends_on is null or p.ends_on > (p_now at time zone r.timezone)::date))
  then return false; end if;
  if p_new_start is null and p_new_end is null then
    update public.recurring_rules set last_learned_at = p_now where id = r.id;
    return true;
  end if;
  if p_new_start is null or p_new_end is null or p_new_end <= p_new_start then return false; end if;
  update public.recurring_rules
    set start_time = p_new_start, end_time = p_new_end, last_learned_at = p_now where id = r.id;
  -- 開始済みの予定は保持する。今日の実績と予定の対応も崩さない。
  delete from public.synced_events where user_id = r.user_id and source = 'app' and not occurrence_edited
    and google_event_id like 'rec:' || r.id::text || ':%' and start_at >= p_now;
  return true;
end;
$$;
