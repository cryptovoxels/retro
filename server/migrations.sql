 -- This file provides a method for applying incremental schema changes
-- to a PostgreSQL database.

-- Add your migrations at the end of the file, and run "psql -v ON_ERROR_STOP=1 -1f
-- migrations.sql yourdbname" to apply all pending migrations. The
-- "-1" causes all the changes to be applied atomically

-- Most Rails (ie. ActiveRecord) migrations are run by a user with
-- full read-write access to both the schema and its contents, which
-- isn't ideal. You'd generally run this file as a database owner, and
-- the contained migrations would grant access to less-privileged
-- application-level users as appropriate.

-- Refer to https://github.com/purcell/postgresql-migrations for info and updates

--------------------------------------------------------------------------------
-- A function that will apply an individual migration
--------------------------------------------------------------------------------
DO
$body$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_proc WHERE proname = 'apply_migration') THEN
    CREATE FUNCTION apply_migration (migration_name TEXT, ddl TEXT) RETURNS BOOLEAN
      AS $$
    BEGIN
      IF NOT EXISTS (SELECT FROM pg_catalog.pg_tables WHERE tablename = 'applied_migrations') THEN
        CREATE TABLE applied_migrations (
            identifier TEXT NOT NULL PRIMARY KEY
          , ddl TEXT NOT NULL
          , applied_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
        );
      END IF;
      LOCK TABLE applied_migrations IN EXCLUSIVE MODE;
      IF NOT EXISTS (SELECT 1 FROM applied_migrations m WHERE m.identifier = migration_name)
      THEN
        RAISE NOTICE 'Applying migration: %', migration_name;
        EXECUTE ddl;
        INSERT INTO applied_migrations (identifier, ddl) VALUES (migration_name, ddl);
        RETURN TRUE;
      END IF;
      RETURN FALSE;
    END;
    $$ LANGUAGE plpgsql;
  END IF;
END
$body$;

--------------------------------------------------------------------------------
-- Lots of migrations removed
--------------------------------------------------------------------------------

CREATE EXTENSION IF NOT EXISTS cube;

-- select apply_migration('remove-postgis-footprint-bounds-json',
-- $$

--   ALTER TABLE islands ADD COLUMN IF NOT EXISTS holes_geometry_json jsonb;
--   ALTER TABLE islands ADD COLUMN IF NOT EXISTS lakes_geometry_json jsonb;
--   ALTER TABLE islands ADD COLUMN IF NOT EXISTS content json;
--   ALTER TABLE islands ADD COLUMN IF NOT EXISTS other_name text;

--   ALTER TABLE properties ADD COLUMN IF NOT EXISTS geometry_json jsonb;
--   UPDATE properties
--   SET geometry_json = (COALESCE(geometry_json::jsonb, ST_AsGeoJSON(geometry)::jsonb))::json
--   WHERE geometry IS NOT NULL;

--   ALTER TABLE properties ADD COLUMN IF NOT EXISTS x1 integer;
--   ALTER TABLE properties ADD COLUMN IF NOT EXISTS x2 integer;
--   ALTER TABLE properties ADD COLUMN IF NOT EXISTS z1 integer;
--   ALTER TABLE properties ADD COLUMN IF NOT EXISTS z2 integer;

--   UPDATE properties
--   SET
--     x1 = round(ST_XMin(geometry) * 100)::integer,
--     x2 = round(ST_XMax(geometry) * 100)::integer,
--     z1 = round(ST_YMin(geometry) * 100)::integer,
--     z2 = round(ST_YMax(geometry) * 100)::integer
--   WHERE geometry IS NOT NULL;

--   ALTER TABLE properties ADD COLUMN IF NOT EXISTS bounds cube;
--   UPDATE properties
--   SET bounds = cube(
--     ARRAY[x1::float8, y1::float8, z1::float8],
--     ARRAY[x2::float8, y2::float8, z2::float8]
--   )
--   WHERE x1 IS NOT NULL AND y1 IS NOT NULL AND y2 IS NOT NULL;

--   ALTER TABLE islands ADD COLUMN IF NOT EXISTS geometry_json jsonb;
--   UPDATE islands
--   SET geometry_json = (COALESCE(geometry_json::jsonb, ST_AsGeoJSON(geometry)::jsonb))::json
--   WHERE geometry IS NOT NULL;

--   ALTER TABLE islands ADD COLUMN IF NOT EXISTS position_json jsonb;
--   UPDATE islands
--   SET position_json = (COALESCE(position_json::jsonb, ST_AsGeoJSON(ST_Centroid(geometry))::jsonb))::json
--   WHERE geometry IS NOT NULL;

--   ALTER TABLE suburbs ADD COLUMN IF NOT EXISTS position_json jsonb;
--   UPDATE suburbs
--   SET position_json = (COALESCE(position_json::jsonb, ST_AsGeoJSON("position")::jsonb))::json
--   WHERE "position" IS NOT NULL;

--   DROP TABLE IF EXISTS streets CASCADE;

--   DROP INDEX IF EXISTS idx_properties_geometry;

--   ALTER TABLE properties DROP COLUMN IF EXISTS geometry;
--   ALTER TABLE islands DROP COLUMN IF EXISTS geometry;
--   ALTER TABLE suburbs DROP COLUMN IF EXISTS "position";

--   DROP EXTENSION IF EXISTS postgis CASCADE;
-- $$
-- );


-- select apply_migration('drop-legacy-plpgsql-parcel-island-holes-hash',
-- $$
--   DO $d$
--   DECLARE r record;
--   BEGIN
--     FOR r IN
--       SELECT t.tgname
--       FROM pg_trigger t
--       JOIN pg_proc p ON p.oid = t.tgfoid
--       WHERE t.tgrelid = 'public.properties'::regclass
--         AND NOT t.tgisinternal
--         AND p.proname IN (
--           'recompute_island_holes_geometry_on_insert',
--           'recompute_island_holes_geometry_on_update',
--           'recompute_island_holes_geometry_on_truncate',
--           'update_properties_hash'
--         )
--     LOOP
--       EXECUTE format('DROP TRIGGER IF EXISTS %I ON public.properties', r.tgname);
--     END LOOP;
--   END $d$;

--   DROP FUNCTION IF EXISTS public.recompute_island_holes_geometry_on_truncate();
--   DROP FUNCTION IF EXISTS public.recompute_island_holes_geometry_on_insert();
--   DROP FUNCTION IF EXISTS public.recompute_island_holes_geometry_on_update();
--   DROP FUNCTION IF EXISTS public.compute_island_holes_geometry_json(text);
--   DROP FUNCTION IF EXISTS public.add_inner_parcels_to_arch_island();
--   DROP FUNCTION IF EXISTS public.move_inner_features_to_inner_parcels();
--   DROP FUNCTION IF EXISTS public.update_properties_hash();
-- $$
-- );

-- Create traffic schema
DO $$
BEGIN
    -- 1. Create the 'traffic' schema if it doesn't exist
    CREATE SCHEMA IF NOT EXISTS metrics;

    -- 2. Loop to create the 7 rotation tables
    FOR i IN 0..7 LOOP
        EXECUTE format('
            CREATE TABLE IF NOT EXISTS metrics.day_%s (
                client_id  BIGINT NOT NULL,
                action      "char" NOT NULL,
                parcel     INTEGER,
                position   CUBE NOT NUll,
                created_at TIMESTAMPTZ DEFAULT now() NOT NULL
            ) 
            WITH (
                autovacuum_enabled = false
            );
            
            -- BRIN index for high-speed time-series ingestion
            CREATE INDEX IF NOT EXISTS idx_day_%s_time 
            ON metrics.day_%s USING BRIN (created_at);
            
            -- B-Tree for specific parcel lookups
            CREATE INDEX IF NOT EXISTS idx_day_%s_parcel 
            ON metrics.day_%s (parcel);
        ', 
        LPAD(i::text, 2, '0'), 
        LPAD(i::text, 2, '0'), 
        LPAD(i::text, 2, '0'),
        LPAD(i::text, 2, '0'),
        LPAD(i::text, 2, '0'));
    END LOOP;
END $$;

select apply_migration('passkeys-table',
$$
  CREATE TABLE IF NOT EXISTS passkeys (
    username      text PRIMARY KEY,
    user_uuid     text NOT NULL,
    credential_id bytea NOT NULL UNIQUE,
    public_key    bytea NOT NULL,
    counter       bigint NOT NULL DEFAULT 0,
    transports    text[],
    created_at    timestamptz NOT NULL DEFAULT now()
  );
  CREATE INDEX IF NOT EXISTS passkeys_user_uuid_idx ON passkeys (user_uuid);
$$
);

select apply_migration('avatars-home-id',
$$
  ALTER TABLE avatars ADD COLUMN IF NOT EXISTS home_id integer;
$$
);

select apply_migration('wearables-is-free-default-bone',
$$
  ALTER TABLE wearables ADD COLUMN IF NOT EXISTS is_free boolean NOT NULL DEFAULT false;
  ALTER TABLE wearables ADD COLUMN IF NOT EXISTS default_bone text;
  CREATE INDEX IF NOT EXISTS wearables_is_free_idx ON wearables (is_free) WHERE is_free;

  -- Costumer uses these as starter items: hand/arm slot wearables that are not suppressed.
  -- Tune is_free in DB for your catalog; this is a sane default seed.
  UPDATE wearables SET is_free = true
  WHERE (lower(coalesce(category, '')) = 'hands' OR lower(coalesce(category, '')) = 'arms')
    AND suppressed IS DISTINCT FROM true
    AND token_id IS NOT NULL;

  UPDATE wearables SET default_bone = CASE
    WHEN lower(coalesce(name, '')) ~ 'right' THEN 'RightHand'
    WHEN lower(coalesce(name, '')) ~ 'left' THEN 'LeftHand'
    ELSE default_bone
  END
  WHERE is_free = true;

  UPDATE wearables SET default_bone = 'LeftHand'
  WHERE is_free = true AND (default_bone IS NULL OR default_bone = '')
    AND (abs(hashtext(id::text)) % 2) = 0;

  UPDATE wearables SET default_bone = 'RightHand'
  WHERE is_free = true AND (default_bone IS NULL OR default_bone = '');
$$
);

select apply_migration('parcel-events-location',
$$
  ALTER TABLE parcel_events ADD COLUMN IF NOT EXISTS location text;
$$
);

SELECT apply_migration('drop_suburb_cascading_foreign_key', $$
  ALTER TABLE properties DROP CONSTRAINT IF EXISTS suburb_cascading_foreign_key;
$$);

SELECT apply_migration('guest-passes', $$
  CREATE TABLE IF NOT EXISTS guest_passes (
    token        text PRIMARY KEY,
    parcel_id    integer NOT NULL,
    feature_uuid text NOT NULL,
    name         text NOT NULL,
    created_by   text NOT NULL,
    created_at   timestamptz NOT NULL DEFAULT now(),
    revoked_at   timestamptz
  );
  CREATE INDEX IF NOT EXISTS guest_passes_parcel_id_idx ON guest_passes (parcel_id);
$$);

SELECT apply_migration('asset-library-id-default', $$
  ALTER TABLE asset_library ALTER COLUMN id SET DEFAULT gen_random_uuid();
$$);

SELECT apply_migration('island-board', $$
  CREATE TABLE IF NOT EXISTS island_posts (
    id          serial PRIMARY KEY,
    island      text NOT NULL,
    author      text NOT NULL,
    content     text NOT NULL,
    created_at  timestamptz NOT NULL DEFAULT now()
  );
  CREATE INDEX IF NOT EXISTS island_posts_island_idx ON island_posts (island);
$$);


SELECT apply_migration('island-board-slots', $$
  -- one note per wallet per island (re-posting replaces it), optional parcel signature, hearts.
  -- keep only each author's newest post before the unique slot index lands.
  DELETE FROM island_posts p USING island_posts q
    WHERE p.island = q.island AND lower(p.author) = lower(q.author) AND p.id < q.id;
  ALTER TABLE island_posts ADD COLUMN IF NOT EXISTS parcel_id integer;
  CREATE UNIQUE INDEX IF NOT EXISTS island_posts_slot_idx ON island_posts (island, lower(author));
  CREATE TABLE IF NOT EXISTS island_post_hearts (
    post_id    integer NOT NULL REFERENCES island_posts (id) ON DELETE CASCADE,
    wallet     text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (post_id, wallet)
  );
$$);

SELECT apply_migration('blog', $$
  DROP TABLE IF EXISTS blog_comments; -- leftover from an earlier draft
  CREATE TABLE IF NOT EXISTS posts (
    slug       text PRIMARY KEY,
    title      text NOT NULL,
    body       text NOT NULL,
    author     text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
  );
$$);

SELECT apply_migration('blog-posts-to-posts', $$
  -- local DBs already applied 'blog' as blog_posts; rename once
  DO $d$
  BEGIN
    IF EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = 'blog_posts')
       AND NOT EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = 'posts') THEN
      ALTER TABLE blog_posts RENAME TO posts;
    ELSIF EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = 'blog_posts')
       AND EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = 'posts') THEN
      DROP TABLE blog_posts;
    END IF;
  END $d$;
$$);

SELECT apply_migration('chat-messages', $$
  CREATE TABLE IF NOT EXISTS chat_messages (
    id text PRIMARY KEY,
    uuid text NOT NULL,
    text text NOT NULL,
    avatar jsonb,
    created_at timestamptz NOT NULL DEFAULT now()
  );
  CREATE INDEX IF NOT EXISTS chat_messages_created_at_idx ON chat_messages (created_at DESC);
$$);

SELECT apply_migration('nfts-table', $$
  CREATE TABLE IF NOT EXISTS nfts (
    chain_id   integer NOT NULL,
    contract   text NOT NULL,
    token_id   text NOT NULL,
    immutable  jsonb NOT NULL,
    mutable    jsonb NOT NULL DEFAULT '{}'::jsonb,
    fetched_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (chain_id, contract, token_id)
  );
$$);

SELECT apply_migration('properties-sandbox-column', $$
  ALTER TABLE properties ADD COLUMN IF NOT EXISTS sandbox boolean NOT NULL DEFAULT false;
  CREATE INDEX IF NOT EXISTS properties_sandbox_idx ON properties (sandbox) WHERE sandbox = true;
  UPDATE properties SET sandbox = true
  WHERE minted = true
    AND island = 'Obscurity'
    AND lower(owner) = lower('0x36F1A7f48f4e7bbda9E2d8aEEfEE639cae2604bc');
$$);

SELECT apply_migration('ghosts-table', $$
  CREATE TABLE IF NOT EXISTS ghosts (
    id bigserial PRIMARY KEY,
    start_parcel integer NOT NULL,
    end_parcel integer NOT NULL,
    type integer NOT NULL,
    path bytea NOT NULL
  );
  CREATE INDEX IF NOT EXISTS ghosts_start_idx ON ghosts (start_parcel);
  CREATE INDEX IF NOT EXISTS ghosts_end_idx ON ghosts (end_parcel);
$$);

SELECT apply_migration('chat-moderated-at', $$
  ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS moderated_at timestamptz;
$$);

SELECT apply_migration('avatars-src', $$
  ALTER TABLE avatars ADD COLUMN IF NOT EXISTS src text;
$$);

SELECT apply_migration('posts-hash', $$
  ALTER TABLE posts ADD COLUMN IF NOT EXISTS hash text UNIQUE;
$$);

SELECT apply_migration('properties-compiled-at', $$
  ALTER TABLE properties ADD COLUMN IF NOT EXISTS compiled_at timestamp;
  CREATE INDEX IF NOT EXISTS properties_compiled_at_idx ON properties (compiled_at);
$$);

SELECT apply_migration('email-codes', $$
  CREATE TABLE IF NOT EXISTS email_codes (
    email citext PRIMARY KEY,
    code text NOT NULL,
    expires_at timestamptz NOT NULL,
    attempts integer NOT NULL DEFAULT 0
  );
$$);

SELECT apply_migration('parcel-transfers', $$
  CREATE TABLE IF NOT EXISTS parcel_transfers (
    hash text NOT NULL,
    log_index integer NOT NULL,
    block integer NOT NULL,
    parcel_id integer NOT NULL,
    from_wallet text NOT NULL,
    to_wallet text NOT NULL,
    created_at timestamptz NOT NULL,
    PRIMARY KEY (hash, log_index)
  );
  CREATE INDEX IF NOT EXISTS parcel_transfers_block_idx ON parcel_transfers (block DESC, log_index DESC);
  CREATE INDEX IF NOT EXISTS parcel_transfers_parcel_idx ON parcel_transfers (parcel_id, block DESC);
$$);

SELECT apply_migration('free-avatars', $$
  CREATE TABLE IF NOT EXISTS free_avatars (
    id serial PRIMARY KEY,
    name text NOT NULL,
    src text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
  );
$$);

SELECT apply_migration('grants', $$
  CREATE TABLE IF NOT EXISTS grants (
    key text PRIMARY KEY,
    token text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
  );
$$);

SELECT apply_migration('island-drafts', $$
  CREATE TABLE island_drafts (
    slug text PRIMARY KEY,
    settings jsonb NOT NULL
  );
$$);

SELECT apply_migration('island-ground', $$
  ALTER TABLE island_drafts ADD COLUMN ground bytea;
  ALTER TABLE islands ADD COLUMN ground bytea;
$$);

SELECT apply_migration('island-draft-content', $$
  ALTER TABLE island_drafts ADD COLUMN content jsonb;
$$);

SELECT apply_migration('texas-street-rats', $$
  CREATE TABLE creatures (
    id serial PRIMARY KEY, island text NOT NULL, species text NOT NULL,
    name text NOT NULL, named_by text, named_by_wallet text, cap boolean NOT NULL DEFAULT false,
    x real NOT NULL, z real NOT NULL, home integer NOT NULL, food integer NOT NULL,
    carrying boolean NOT NULL DEFAULT false
  );
  -- x/z are world metres. Home and food index the half-metre Texas street grid.
  INSERT INTO creatures (island, species, name, cap, x, z, home, food) VALUES
    ('draft:texas', 'rat', 'Dave-o', true, 111.25, -1057.75, 820, 1223),
    ('draft:texas', 'rat', 'Pip', false, 110.25, -1055.75, 978, 418),
    ('draft:texas', 'rat', 'Crumb', false, 112.25, -1059.75, 662, 1137);
$$);

SELECT apply_migration('texas-street-eagles', $$
  ALTER TABLE creatures ADD COLUMN respawn_at double precision NOT NULL DEFAULT 0;
  INSERT INTO creatures (island,species,name,x,z,home,food)
    SELECT 'draft:texas','eagle',name,111,-1058,820,820
    FROM unnest(ARRAY['henry','dave','ralph','peter','bjork']) AS name;
$$);

SELECT apply_migration('texas-keep-henry', $$
  DELETE FROM creatures WHERE island = 'draft:texas' AND species = 'eagle'
    AND name IN ('dave', 'ralph', 'peter', 'bjork');
$$);

SELECT apply_migration('search-all-world-parcels', $$
  CREATE MATERIALIZED VIEW search_with_parcels AS
    WITH src(id, title, description, created_at, kind) AS (
      SELECT id::text, coalesce(name, address), id::text, minted_at, 'parcel' FROM properties
      UNION ALL SELECT id::text, name, description, created_at, 'wearable' FROM wearables
      UNION ALL SELECT owner, coalesce(name, owner), CASE WHEN name IS NOT NULL THEN owner END, created_at, 'avatar' FROM avatars
      UNION ALL SELECT id::text, name, NULL, created_at, 'space' FROM spaces WHERE unlisted IS DISTINCT FROM true
      UNION ALL SELECT id::text, name, description, created_at, 'asset' FROM asset_library
    )
    SELECT *, setweight(to_tsvector('english', title), 'A') || setweight(to_tsvector('english', coalesce(description, '')), 'B') AS search_tsv FROM src;
  DROP MATERIALIZED VIEW IF EXISTS search_corpus;
  ALTER MATERIALIZED VIEW search_with_parcels RENAME TO search_corpus;
$$);

SELECT apply_migration('refresh-recent-parcel-hashes', $$
  UPDATE properties
  SET memoized_hash = md5(content::text)
  WHERE updated_at >= now() - interval '1 month'
    AND memoized_hash IS DISTINCT FROM md5(content::text);
$$);

SELECT apply_migration('island-english-names', $$
  UPDATE islands SET other_name = name WHERE nullif(trim(other_name), '') IS NULL;
  UPDATE islands SET other_name = 'Chongqing' WHERE name = U&'\91CD\5E86';
  UPDATE islands SET other_name = 'Osaka' WHERE name = U&'\5927\962A\5E02';
$$);

SELECT apply_migration('costume-listings', $$
  CREATE TABLE costume_listings (
    hash text PRIMARY KEY, costume_id integer NOT NULL, seller text NOT NULL,
    listing jsonb NOT NULL, expires timestamptz NOT NULL, closed boolean NOT NULL DEFAULT false
  );
  CREATE UNIQUE INDEX costume_live ON costume_listings (costume_id) WHERE NOT closed;
  ALTER TABLE costumes ADD COLUMN look_hash text;
  CREATE UNIQUE INDEX costume_saved ON costumes (lower(wallet), look_hash) WHERE look_hash IS NOT NULL;
$$);
