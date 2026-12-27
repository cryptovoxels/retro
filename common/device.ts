type Device = { device?: string; wallet?: string; account?: string }
type Database = { query: (name: string, sql: string, values: string[]) => Promise<{ rows: any[] }> }

export async function validDevice(db: Database, user: Device) {
  if (!user.device) return true
  const owner = user.account || user.wallet
  if (!owner) return false
  const result = await db.query('devices/active', 'SELECT 1 FROM device_sessions WHERE id = $1 AND owner = $2 AND paired_at IS NOT NULL AND expires_at > now()', [user.device, owner.toLowerCase()])
  return result.rows.length > 0
}

// A socket can stay open long after the owner disconnects this device.
export function watchDevice(db: Database, user: Device, close: () => void) {
  const timer = setInterval(async () => {
    if (!(await validDevice(db, user).catch(() => false))) {
      clearInterval(timer)
      close()
    }
  }, 15000)
  return () => clearInterval(timer)
}
