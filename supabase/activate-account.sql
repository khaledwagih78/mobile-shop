-- Activate (or extend / cancel) a customer's SaaS account.
-- Run in the Supabase dashboard -> SQL Editor of the SaaS project.
--
-- Every account gets a 14-day full trial from its creation date. After that it
-- runs on the free plan until activated here. The activation lives in the
-- account's app_metadata, which ONLY the project owner can change (a customer's
-- app cannot edit it). The customer's devices pick it up within ~10 minutes.
--
-- plan:     'basic' | 'pro' | 'enterprise'
-- plan_exp: last day of the subscription ('YYYY-MM-DD'), or omit for no end date.

-- 1) Activate / renew (replace the email and the date):
update auth.users
set raw_app_meta_data = coalesce(raw_app_meta_data, '{}'::jsonb)
                        || jsonb_build_object('plan', 'pro', 'plan_exp', '2027-12-31')
where email = 'customer@example.com';

-- 1b) Activate with no end date (e.g. the owner's own shop):
-- update auth.users
-- set raw_app_meta_data = (coalesce(raw_app_meta_data, '{}'::jsonb) - 'plan_exp')
--                         || jsonb_build_object('plan', 'pro')
-- where email = 'customer@example.com';

-- 2) Cancel an activation (back to trial rules -> free after the 14 days):
-- update auth.users
-- set raw_app_meta_data = raw_app_meta_data - 'plan' - 'plan_exp'
-- where email = 'customer@example.com';

-- 3) See every account and its status:
-- select email, created_at::date as created,
--        created_at::date + 14 as trial_ends,
--        raw_app_meta_data->>'plan' as plan,
--        raw_app_meta_data->>'plan_exp' as plan_exp,
--        raw_user_meta_data->>'shop_name' as shop
-- from auth.users order by created_at desc;
