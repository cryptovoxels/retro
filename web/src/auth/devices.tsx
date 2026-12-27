import { useEffect, useState } from 'preact/hooks'
import { app } from '../state'
import cachedFetch from '../helpers/cached-fetch'
import { postJSON } from './login'

type Device = { id: string; label: string; paired_at?: string }
const devices = '/api/devices'

export default function Devices() {
  const wallet = app.state.wallet
  const [code, setCode] = useState(() => new URLSearchParams(location.search).get('code') || '')
  const [pending, setPending] = useState<Device>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [list, setList] = useState<{ devices: Device[]; current?: string }>()

  async function refresh() {
    try {
      const response = await cachedFetch(devices, { cache: 'reload' }, 1)
      setList(await response.json())
    } catch {
      setError('Could not load devices. Reload to try again.')
    }
  }

  async function check() {
    if (busy) return
    setBusy(true)
    setMessage('')
    setError('')
    try {
      setPending(await postJSON(devices + '/check', { code }))
    } catch (e: any) {
      setError(e.message)
    } finally {
      setBusy(false)
    }
  }

  useEffect(() => {
    void refresh()
    if (/^[0-9]{6}$/.test(code)) void check()
  }, [])

  async function approve(allow: boolean) {
    if (!pending || busy) return
    setBusy(true)
    setError('')
    try {
      await postJSON(devices + '/approve', { id: pending.id, code, wallet, allow })
      setMessage(allow ? 'Approved. Go back to your ' + pending.label + ' to finish logging in.' : 'Request declined.')
      setCode('')
      if (allow) void refresh()
    } catch (e: any) {
      setError(e.message)
    } finally {
      setPending(undefined)
      setBusy(false)
    }
  }

  async function disconnect(device: Device) {
    if (busy || !confirm('Log out ' + device.label + '?')) return
    if (list?.current === device.id) return app.signout()
    setBusy(true)
    setError('')
    try {
      const response = await fetch(devices + '/' + device.id, { method: 'DELETE' })
      if (!response.ok) throw new Error()
      setMessage('Disconnected ' + device.label + '.')
      await refresh()
    } catch {
      setError('Could not disconnect this device. Try again.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <section>
      <h1>pair a device</h1>
      {pending ? (
        <>
          <h2>
            {pending.label} - {code.slice(0, 3)} {code.slice(3)}
          </h2>
          <p>
            Log this device in as <strong>{app.state.name || wallet}</strong>? It will have access to your account and can edit your parcels.
          </p>
          <p>Only approve if you started this login and the code matches the one on your device.</p>
          <button type="button" disabled={busy} onClick={() => approve(true)}>
            Approve
          </button>{' '}
          <button type="button" disabled={busy} onClick={() => approve(false)}>
            Decline
          </button>
        </>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault()
            void check()
          }}
        >
          <p>Choose "Log in with another device" on the device you want to connect.</p>
          <div class="f">
            <label htmlFor="device-code">6-digit code</label>
            <input id="device-code" type="text" inputMode="numeric" autoComplete="off" value={code} onInput={(e) => setCode(e.currentTarget.value.replace(/\D/g, '').slice(0, 6))} disabled={busy} />
          </div>
          <button type="submit" disabled={busy || code.length !== 6}>
            Continue
          </button>
        </form>
      )}
      {error && <p role="alert">{error}</p>}
      {message && <p role="status">{message}</p>}
      <h2>paired devices</h2>
      {list?.devices.length === 0 && <p>No paired devices.</p>}
      {list?.devices.map((device) => (
        <p key={device.id}>
          <strong>{device.label}</strong>
          {list.current === device.id && ' (this device)'} - {device.paired_at ? new Date(device.paired_at).toLocaleString() : 'approved'}{' '}
          <button type="button" disabled={busy} onClick={() => disconnect(device)}>
            Disconnect
          </button>
        </p>
      ))}
    </section>
  )
}
