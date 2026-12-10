-- DeleteMe is now BEraced: update the product name in plan, feature and location-note text.
-- ('JustDeleteMe', the public directory the site list comes from, keeps its name.)
update public.plans set description = regexp_replace(description, '(?<!Just)DeleteMe', 'BEraced', 'g') where description ~ 'DeleteMe';
update public.features set name = regexp_replace(name, '(?<!Just)DeleteMe', 'BEraced', 'g'),
  description = regexp_replace(description, '(?<!Just)DeleteMe', 'BEraced', 'g')
  where name ~ 'DeleteMe' or description ~ 'DeleteMe';
update public.location_notices set title = regexp_replace(title, '(?<!Just)DeleteMe', 'BEraced', 'g'),
  body = regexp_replace(body, '(?<!Just)DeleteMe', 'BEraced', 'g')
  where title ~ 'DeleteMe' or body ~ 'DeleteMe';
