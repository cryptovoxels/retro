import db from '../pg'

export async function runMigrations() {
  await db.query(
    'embedded/device-sessions',
    `SELECT apply_migration('device-sessions', $$
       CREATE TABLE device_sessions (
         id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
         code text UNIQUE,
         secret text UNIQUE,
         label text NOT NULL,
         owner text,
         wallet text,
         paired_at timestamptz,
         expires_at timestamptz NOT NULL DEFAULT now() + interval '5 minutes'
       );
       CREATE INDEX device_sessions_owner ON device_sessions(owner);
       CREATE INDEX device_sessions_expiry ON device_sessions(expires_at)
     $$)`,
  )
  await db.query(
    'embedded/texas-mint-sandboxes',
    `SELECT apply_migration('texas-mint-sandboxes', $$
       UPDATE properties SET sandbox = false, updated_at = now()
       WHERE island = 'Texas' AND minted AND sandbox AND is_common IS NOT TRUE
     $$)`,
  )
  await db.query(
    'embedded/costume-listings',
    `SELECT apply_migration('costume-listings', $$
       CREATE TABLE costume_listings (
         hash text PRIMARY KEY, costume_id integer NOT NULL, seller text NOT NULL,
         listing jsonb NOT NULL, expires timestamptz NOT NULL, closed boolean NOT NULL DEFAULT false
       );
       CREATE UNIQUE INDEX costume_live ON costume_listings (costume_id) WHERE NOT closed;
       ALTER TABLE costumes ADD COLUMN look_hash text;
       CREATE UNIQUE INDEX costume_saved ON costumes (lower(wallet), look_hash) WHERE look_hash IS NOT NULL;
     $$);`,
  )
}
