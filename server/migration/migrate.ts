import db from '../pg'

export async function runMigrations() {
  await db.query(
    'embedded/texas-mint-sandboxes',
    `SELECT apply_migration('texas-mint-sandboxes', $$
       UPDATE properties SET sandbox = false, updated_at = now()
       WHERE island = 'Texas' AND minted AND sandbox AND is_common IS NOT TRUE
     $$)`,
  )
}
