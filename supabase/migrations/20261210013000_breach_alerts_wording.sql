-- Plain-language name for the Have I Been Pwned feature (shown on Plans, Features and pricing).
update public.features
set name = 'Data breach alerts',
    description = 'Tells you when a company is hacked and your email address is in the stolen data: which company, when and what was taken. Needs your own Have I Been Pwned key ($4.39 a month, paid to them).'
where key = 'hibp_breaches';
