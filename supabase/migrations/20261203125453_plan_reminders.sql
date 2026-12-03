alter table public.profiles
  add column plan_reminder_mode text not null default 'off'
  check (plan_reminder_mode in ('off', 'start', 'end', 'both'));

create table public.plan_reminder_deliveries (
  subscription_id uuid not null references public.push_subscriptions(id) on delete cascade,
  event_key text not null,
  kind text not null check (kind in ('start', 'end')),
  scheduled_at timestamptz not null,
  claimed_at timestamptz not null default now(),
  outcome text not null default 'claimed' check (outcome in ('claimed', 'accepted', 'failed', 'expired')),
  primary key (subscription_id, event_key, kind)
);

alter table public.plan_reminder_deliveries enable row level security;
revoke all on public.plan_reminder_deliveries from public, anon, authenticated;
grant select, insert, update on public.plan_reminder_deliveries to service_role;

create index profiles_plan_reminder_enabled_idx on public.profiles (id)
  where plan_reminder_mode <> 'off';
create index synced_events_user_end_idx on public.synced_events (user_id, end_at);

-- Service-only lookup. Accounts without a subscription need no calendar reads.
create function public.list_plan_reminder_accounts(p_after timestamptz, p_through timestamptz)
returns table (user_id uuid, mode text)
language sql stable security invoker set search_path = '' as $$
  select p.id, p.plan_reminder_mode
  from public.profiles p
  where p.plan_reminder_mode <> 'off'
    and exists (select 1 from public.push_subscriptions s where s.user_id = p.id)
    and (
      exists (select 1 from public.recurring_rules r where r.user_id = p.id)
      or (p.plan_reminder_mode in ('start', 'both') and exists (
        select 1 from public.synced_events e
        where e.user_id = p.id and e.start_at > p_after and e.start_at <= p_through
      ))
      or (p.plan_reminder_mode in ('end', 'both') and exists (
        select 1 from public.synced_events e
        where e.user_id = p.id and e.end_at > p_after and e.end_at <= p_through
      ))
    );
$$;

revoke all on function public.list_plan_reminder_accounts(timestamptz, timestamptz)
  from public, anon, authenticated;
grant execute on function public.list_plan_reminder_accounts(timestamptz, timestamptz)
  to service_role;

-- Recheck the account mode and subscription ownership when claiming each send.
create function public.claim_plan_reminder(
  p_user_id uuid, p_subscription_id uuid, p_event_key text, p_kind text,
  p_scheduled_at timestamptz, p_virtual boolean
)
returns boolean
language sql volatile security invoker set search_path = '' as $$
  with inserted as (
    insert into public.plan_reminder_deliveries (subscription_id, event_key, kind, scheduled_at)
    select s.id, p_event_key, p_kind, p_scheduled_at
    from public.push_subscriptions s
    join public.profiles p on p.id = s.user_id
    left join public.synced_events e on e.user_id = s.user_id and e.google_event_id = p_event_key
    where s.id = p_subscription_id and s.user_id = p_user_id
      and p.plan_reminder_mode in (p_kind, 'both')
      and (
        (case p_kind when 'start' then e.start_at when 'end' then e.end_at end) = p_scheduled_at
        or (e.id is null and p_virtual and exists (
          select 1 from public.recurring_rules r
          where r.user_id = s.user_id and r.id::text = split_part(p_event_key, ':', 2)
        ))
      )
      and (
        p_event_key not like 'rec:%'
        or not exists (
          select 1 from public.recurring_exceptions x
          where x.user_id = s.user_id
            and x.rule_id::text = split_part(p_event_key, ':', 2)
            and x.occurrence_date::text = split_part(p_event_key, ':', 3)
        ) and not exists (
          select 1 from public.recurring_rule_pauses pause
          where pause.user_id = s.user_id
            and pause.rule_id::text = split_part(p_event_key, ':', 2)
            and pause.starts_on::text <= split_part(p_event_key, ':', 3)
            and (pause.ends_on is null or pause.ends_on::text > split_part(p_event_key, ':', 3))
        )
      )
      and p_scheduled_at <= statement_timestamp()
      and p_scheduled_at > statement_timestamp() - interval '2 minutes'
      and (p_scheduled_at at time zone s.timezone)::date
        = (statement_timestamp() at time zone s.timezone)::date
    on conflict (subscription_id, event_key, kind) do nothing
    returning 1
  )
  select exists (select 1 from inserted);
$$;

revoke all on function public.claim_plan_reminder(uuid, uuid, text, text, timestamptz, boolean)
  from public, anon, authenticated;
grant execute on function public.claim_plan_reminder(uuid, uuid, text, text, timestamptz, boolean)
  to service_role;

create extension if not exists pg_net with schema extensions;
create extension if not exists supabase_vault with schema vault;

-- Registered explicitly after the API and Vault secrets have been deployed.
create function private.request_plan_reminders()
returns bigint
language sql volatile security invoker set search_path = '' as $$
  select net.http_post(
    url := origin.decrypted_secret || '/api/cron/plan-reminders',
    headers := jsonb_build_object('Authorization', 'Bearer ' || secret.decrypted_secret),
    timeout_milliseconds := 55000
  )
  from vault.decrypted_secrets origin
  cross join vault.decrypted_secrets secret
  where origin.name = 'plan_reminder_app_origin'
    and secret.name = 'plan_reminder_cron_secret'
    and origin.decrypted_secret <> ''
    and secret.decrypted_secret <> '';
$$;

revoke all on function private.request_plan_reminders() from public, anon, authenticated;
