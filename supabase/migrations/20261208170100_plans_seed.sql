-- Plans, features and the plan/feature matrix (spec v0.2 "Plans and feature tiers").
-- Prices are Tim's to set: Super Admin > Plans edits these rows; Stripe prices are created
-- on first checkout from price_month_cents / price_year_cents (lookup key deleteme_<plan>_<interval>_<cents>).

insert into public.plans (id, name, description, price_month_cents, price_year_cents, trial_days, sort) values
  ('free', 'Free', 'Find and fix your riskiest accounts.', 0, 0, 0, 0),
  ('plus', 'Plus', 'Weekly monitoring and automated clean-up for a few Google accounts.', 600, 6000, 14, 1),
  ('pro',  'Pro',  'Daily monitoring, hands-off deletions and every extra, for up to 10 Google accounts.', 1500, 15000, 14, 2)
on conflict (id) do nothing;

insert into public.features (key, name, description, category, optional, sort) values
  ('google_accounts',      'Google accounts',                'How many Google accounts you can connect.', 'core', false, 10),
  ('inventory_items',      'Accounts in your inventory',     'How many site accounts DeleteMe tracks for you.', 'core', false, 20),
  ('password_checks',      'Password checks',                'Checks every saved password against known leaks, reuse and weakness. Limit = days between scheduled checks.', 'monitoring', false, 30),
  ('hibp_breaches',        'Breach alerts by email address', 'Uses your own Have I Been Pwned key to find breaches that include your email addresses.', 'monitoring', true, 40),
  ('guided_deletion',      'Guided deletion',                'Step-by-step help and direct links to delete an account yourself.', 'core', false, 50),
  ('request_letters',      'Privacy request letters',        'GDPR and CCPA deletion letters, drafted in your Gmail, with deadline tracking.', 'core', true, 60),
  ('automation_runs',      'Automated sign-in runs',         'DeleteMe signs in for you to remove data or delete the account. Limit = runs per month.', 'automation', true, 70),
  ('unattended_deletions', 'Pre-approved deletions',         'Let scheduled runs delete accounts you have pre-approved, without watching.', 'automation', true, 80),
  ('gmail_discovery',      'Find accounts in Gmail',         'Reads sign-up and receipt emails to find accounts you never saved a password for.', 'monitoring', true, 90),
  ('password_rotation',    'Password rotation',              'Changes leaked or reused passwords on accounts you keep.', 'automation', true, 100),
  ('unused_finder',        'Unused-account finder',          'Ranks accounts you probably no longer use.', 'extras', true, 110),
  ('subscription_cleanup', 'Subscription and card clean-up', 'Flags accounts with saved cards or active subscriptions before you delete them.', 'extras', true, 120),
  ('email_aliases',        'Email alias suggestions',        'Suggests a private alias for each account you keep.', 'extras', true, 130),
  ('mfa_guide',            'Two-step sign-in guide',         'Shows which kept accounts support an authenticator app or passkey and how to turn it on.', 'extras', true, 140),
  ('weekly_digest',        'Weekly digest',                  'One summary a week of score changes, new breaches and what needs you.', 'extras', true, 150),
  ('recovery_map',         'Recovery-path map',              'Shows which email or phone can recover which account, so you can secure the weak links.', 'extras', true, 160),
  ('phone_exposure',       'Phone number exposure',          'Finds accounts that text codes to your phone (SIM-swap risk).', 'extras', true, 170),
  ('data_brokers',         'Data broker opt-outs',           'Files removal requests with people-search sites and re-checks every 90 days.', 'extras', true, 180),
  ('family_mode',          'Family and legacy mode',         'Manage accounts for family members or a relative who has died.', 'extras', true, 190),
  ('sms_alerts',           'Text message alerts',            'Get alerts by text as well as by email and on your desktop.', 'extras', true, 200),
  ('encrypted_backup',     'Encrypted export',               'Download an encrypted copy of your inventory and history.', 'extras', true, 210)
on conflict (key) do nothing;

-- (plan, feature, enabled, limit, add-on price)
insert into public.plan_features (plan_id, feature_key, enabled, limit_value, addon_price_month_cents) values
  ('free', 'google_accounts', true, 1, null),   ('plus', 'google_accounts', true, 3, null),   ('pro', 'google_accounts', true, 10, null),
  ('free', 'inventory_items', true, 150, null), ('plus', 'inventory_items', true, 1000, null), ('pro', 'inventory_items', true, 5000, null),
  ('free', 'password_checks', true, 30, null),  ('plus', 'password_checks', true, 7, null),   ('pro', 'password_checks', true, 1, null),
  ('free', 'hibp_breaches', true, null, null),  ('plus', 'hibp_breaches', true, null, null),  ('pro', 'hibp_breaches', true, null, null),
  ('free', 'guided_deletion', true, null, null),('plus', 'guided_deletion', true, null, null),('pro', 'guided_deletion', true, null, null),
  ('free', 'request_letters', true, null, null),('plus', 'request_letters', true, null, null),('pro', 'request_letters', true, null, null),
  ('free', 'automation_runs', true, 3, null),   ('plus', 'automation_runs', true, 30, null),  ('pro', 'automation_runs', true, 150, null),
  ('free', 'unattended_deletions', false, null, null), ('plus', 'unattended_deletions', false, null, null), ('pro', 'unattended_deletions', true, null, null),
  ('free', 'gmail_discovery', false, null, null),('plus', 'gmail_discovery', true, null, null),('pro', 'gmail_discovery', true, null, null),
  ('free', 'password_rotation', false, null, null),('plus', 'password_rotation', true, null, null),('pro', 'password_rotation', true, null, null),
  ('free', 'unused_finder', false, null, null), ('plus', 'unused_finder', true, null, null),  ('pro', 'unused_finder', true, null, null),
  ('free', 'subscription_cleanup', false, null, null),('plus', 'subscription_cleanup', true, null, null),('pro', 'subscription_cleanup', true, null, null),
  ('free', 'email_aliases', true, null, null),  ('plus', 'email_aliases', true, null, null),  ('pro', 'email_aliases', true, null, null),
  ('free', 'mfa_guide', true, null, null),      ('plus', 'mfa_guide', true, null, null),      ('pro', 'mfa_guide', true, null, null),
  ('free', 'weekly_digest', true, null, null),  ('plus', 'weekly_digest', true, null, null),  ('pro', 'weekly_digest', true, null, null),
  ('free', 'recovery_map', false, null, null),  ('plus', 'recovery_map', false, null, null),  ('pro', 'recovery_map', true, null, null),
  ('free', 'phone_exposure', false, null, null),('plus', 'phone_exposure', false, null, null),('pro', 'phone_exposure', true, null, null),
  ('free', 'data_brokers', false, null, null),  ('plus', 'data_brokers', false, null, 500),   ('pro', 'data_brokers', false, null, 500),
  ('free', 'family_mode', false, null, null),   ('plus', 'family_mode', false, null, null),   ('pro', 'family_mode', true, 5, null),
  ('free', 'sms_alerts', false, null, null),    ('plus', 'sms_alerts', true, null, null),     ('pro', 'sms_alerts', true, null, null),
  ('free', 'encrypted_backup', false, null, null),('plus', 'encrypted_backup', true, null, null),('pro', 'encrypted_backup', true, null, null)
on conflict do nothing;

-- Shown once at sign-up for the user's country and state. Plain-language summaries, not legal advice.
insert into public.location_notices (country, region, severity, title, body, sort) values
  ('*', null, 'info', 'What DeleteMe does for you',
   'DeleteMe signs in to your own accounts only when you ask it to, and never deletes anything without your confirmation for that site. Some websites forbid automated sign-ins in their terms; DeleteMe warns you before the first automated run on each site.', 0),
  ('US', null, 'info', 'Your deletion rights depend on your state',
   'The United States has no single privacy law. Where your state has none, companies may refuse a deletion request; DeleteMe then uses the site''s own delete option or a polite request letter.', 10),
  ('US', 'CA', 'info', 'California: CCPA/CPRA deletion rights',
   'You can ask most businesses to delete your personal information. They must answer within 45 days (extendable once by 45 days). DeleteMe drafts these requests for you.', 20),
  ('US', 'VA', 'info', 'Virginia: deletion rights', 'Virginia''s privacy law lets you ask covered businesses to delete your data; they have 45 days to answer.', 20),
  ('US', 'CO', 'info', 'Colorado: deletion rights', 'Colorado''s privacy law lets you ask covered businesses to delete your data; they have 45 days to answer.', 20),
  ('US', 'CT', 'info', 'Connecticut: deletion rights', 'Connecticut''s privacy law lets you ask covered businesses to delete your data; they have 45 days to answer.', 20),
  ('US', 'MD', 'info', 'Maryland: deletion rights', 'Maryland''s Online Data Privacy Act lets you ask covered businesses to delete your data; they have 45 days to answer.', 20),
  ('GB', null, 'info', 'UK GDPR: right to erasure', 'You can ask organisations to erase your personal data. They must answer within one month.', 10),
  ('*', 'EU', 'info', 'GDPR: right to erasure', 'You can ask organisations to erase your personal data. They must answer within one month.', 10),
  ('US', null, 'warning', 'Text messages', 'Text alerts are optional and US numbers only. Message and data rates may apply; reply STOP to opt out.', 90);
