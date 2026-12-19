-- Every Gig has a calendar date. A Performer may keep their Tracks for a number of
-- days and hours after that date. Null keep_days and keep_hours means the Tracks stay.
-- After expiry the Track rows and files go, and the Performer row stays.

alter table public.gigs add column gig_date date;

update public.gigs
set gig_date = (created_at at time zone 'utc')::date
where gig_date is null;

alter table public.gigs alter column gig_date set not null;

alter table public.performers
  add column keep_days integer,
  add column keep_hours integer,
  add column content_expired_at timestamptz;

alter table public.performers
  add constraint performers_keep_days_check
    check (keep_days is null or keep_days between 0 and 365),
  add constraint performers_keep_hours_check
    check (keep_hours is null or keep_hours between 0 and 23),
  add constraint performers_keep_pair_check check (
    (keep_days is null and keep_hours is null)
    or (
      keep_days is not null
      and keep_hours is not null
      and (keep_days > 0 or keep_hours > 0)
    )
  );
