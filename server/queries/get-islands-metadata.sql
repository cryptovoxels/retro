select id,
       name,
       coalesce(nullif(other_name, ''), name) as other_name,
       position_json as position
from islands
order by id asc;
