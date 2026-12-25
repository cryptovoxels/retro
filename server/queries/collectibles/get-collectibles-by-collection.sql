select 
  wearables.id,
  wearables.updated_at,
  wearables.name,
  token_id,
  category,
  default_bone,
  wearables.description,
  issues,
  COALESCE(
    (SELECT row_to_json(sub) FROM (SELECT a.id, a.name, a.owner, a.created_at FROM avatars a WHERE lower(a.owner) = lower(wearables.author) LIMIT 1) sub),
    to_json(wearables.author)
  ) as author,
  hash
from 
  wearables 
where
  collection_id = $1
order by
  wearables.created_at desc nulls last, wearables.id
limit
  $2::int
offset
  $3::int * $2::int;
