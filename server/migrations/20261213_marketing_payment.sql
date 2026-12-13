-- Payment collection fields for marketing responses (idempotent).
alter table public.marketing_responses
  add column if not exists payment_taken boolean not null default false,
  add column if not exists payment_amount numeric(12,2),
  add column if not exists payment_mode text,
  add column if not exists upi_screenshot_url text,
  add column if not exists doctor_signature_url text,
  add column if not exists signed_at timestamptz;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'marketing_responses_payment_mode_check'
      and conrelid = 'public.marketing_responses'::regclass
  ) then
    alter table public.marketing_responses
      add constraint marketing_responses_payment_mode_check
      check (payment_mode is null or payment_mode in ('upi', 'cash', 'bank_transfer'));
  end if;
end $$;
