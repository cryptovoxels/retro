import { useEffect, useRef, useState } from 'preact/hooks'
import qrcode from 'qrcode-generator'
import { startAuthentication, startRegistration } from '@simplewebauthn/browser'
import { isMobile, isOculusQuest } from '../../../common/helpers/detector'
import { consumeMetamaskLoginPending, hasMetamask, openMetamaskMobileDapp } from '../auth/login-helper'
import { login } from '../auth/state-login'
import { app, AppEvent } from '../state'
import { closePageSidebar } from '../sidebar-close'

const fetchParams = {
  headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
} as const

export async function postJSON(url: string, body: unknown, signal?: AbortSignal) {
  const f = await fetch(url, { ...fetchParams, method: 'POST', body: JSON.stringify(body), credentials: 'include', signal })
  let data: any
  try {
    data = await f.json()
  } catch {
    throw new Error('Bad response from server')
  }
  if (!f.ok) {
    const msg = typeof data?.error === 'string' ? data.error : typeof data?.message === 'string' ? data.message : `Request failed (${f.status})`
    throw new Error(msg)
  }
  return data
}

type Stage = 'email' | 'passkey' | 'code' | 'device'

function DeviceLogin({ close }: { close: () => void }) {
  const [request, setRequest] = useState<{ code: string; qr: string }>()
  const [error, setError] = useState('')
  const [attempt, retry] = useState(0)
  const quest = isOculusQuest()
  const url = location.origin + '/pair'

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    let timer: ReturnType<typeof setTimeout>
    let secret = ''
    setError('')
    setRequest(undefined)
    async function pair() {
      try {
        if (!secret) {
          const start = await postJSON('/api/devices/start', {}, signal)
          if (signal.aborted) return
          secret = start.secret
          let image = ''
          if (!quest) {
            const qr = qrcode(0, 'M')
            qr.addData(url + '?code=' + start.code)
            qr.make()
            image = qr.createDataURL(5)
          }
          setRequest({ code: start.code, qr: image })
        } else {
          const result = await postJSON('/api/devices/claim', { secret }, signal)
          if (signal.aborted) return
          if (result.token) {
            secret = ''
            app.onToken(result.token, result.name, false)
            close()
            return
          }
        }
        timer = setTimeout(pair, 3000)
      } catch (e: any) {
        if (!signal.aborted) setError(e.message || 'Could not connect. Try again.')
      }
    }
    void pair()
    return () => {
      controller.abort()
      clearTimeout(timer)
      if (secret) void postJSON('/api/devices/claim', { secret, cancel: true }).catch(() => {})
    }
  }, [attempt])

  return (
    <section class="login">
      <h1>{quest ? 'log in to Voxels' : 'log in with another device'}</h1>
      {error ? (
        <>
          <p role="alert">{error}</p>
          <button onClick={() => retry(attempt + 1)}>Get a new code</button>
        </>
      ) : request ? (
        <>
          {quest ? (
            <>
              <p>Lift your headset. On your phone or computer, open</p>
              <strong>voxels.com/pair</strong>
              <p>Enter this code and choose Approve.</p>
            </>
          ) : (
            <>
              <p>
                On a phone or computer where you're logged in, scan this or open <strong>{location.host}/pair</strong>.
              </p>
              <img style={{ width: 'auto' }} src={request.qr} alt="Scan to open the device approval page" />
            </>
          )}
          <h2>
            {request.code.slice(0, 3)} {request.code.slice(3)}
          </h2>
          <p role="status">{quest ? "You have 5 minutes. Put your headset back on after approval and we'll log you in automatically." : 'Waiting for approval. The code lasts 5 minutes.'}</p>
        </>
      ) : (
        <p>Getting your code...</p>
      )}
      <button type="button" onClick={close}>
        Cancel
      </button>
    </section>
  )
}

export function QuestLogin() {
  const [open, setOpen] = useState(false)
  const [signedIn, setSignedIn] = useState(app.signedIn)
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const update = () => setSignedIn(app.signedIn)
    app.on(AppEvent.Change, update)
    return () => app.off(AppEvent.Change, update)
  }, [])
  useEffect(() => {
    if (open) dialog.current?.showModal()
  }, [open])
  return (
    <div style={{ position: 'absolute', top: '1rem', right: '1rem', pointerEvents: 'auto' }}>
      {signedIn ? (
        <button type="button" onClick={() => app.signout()}>
          Log out
        </button>
      ) : (
        <button type="button" onClick={() => setOpen(true)}>
          Log in
        </button>
      )}
      {open && (
        <dialog class="pair" ref={dialog} onClose={() => setOpen(false)}>
          <DeviceLogin close={() => setOpen(false)} />
        </dialog>
      )}
    </div>
  )
}

export const AddPasskey = ({ username, onDone }: { username: string; onDone?: () => void }) => {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [done, setDone] = useState(false)

  const onAdd = async () => {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      const opts = await postJSON('/api/passkey/add/options', { username })
      if (!opts.success) {
        setError(opts.error || 'Failed')
        return
      }
      const attResp = await startRegistration({ optionsJSON: opts.options })
      const r = await postJSON('/api/passkey/add/verify', { username, attResp })
      if (!r.success) {
        setError(r.error || 'Failed')
        return
      }
      setDone(true)
      onDone?.()
    } catch (e: any) {
      setError(e?.message || 'Cancelled')
    } finally {
      setBusy(false)
    }
  }

  if (done) return <p>passkey added</p>

  return (
    <>
      {error && <p>{error}</p>}
      <button type="button" onClick={onAdd} disabled={busy}>
        {busy ? 'adding...' : 'add passkey'}
      </button>
    </>
  )
}

export const Login = ({ reason, hideHeading }: { reason?: string; hideHeading?: boolean }) => {
  const [stage, setStage] = useState<Stage>('email')
  const [email, setEmail] = useState('')
  const [code, setCode] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [passkeyUsername, setPasskeyUsername] = useState('')
  const [mmHint, setMmHint] = useState('')

  useEffect(() => {
    const onErr = () => {
      setBusy(false)
      setMmHint('')
    }
    app.on(AppEvent.ErrorLogin, onErr)
    return () => app.off(AppEvent.ErrorLogin, onErr)
  }, [])

  useEffect(() => {
    if (!hasMetamask() || app.signedIn || !consumeMetamaskLoginPending()) return
    let dead = false
    setBusy(true)
    setMmHint('connecting wallet...')
    void login.startMetamaskLogin().finally(() => {
      if (dead) return
      setBusy(false)
      setMmHint('')
    })
    return () => {
      dead = true
    }
  }, [])

  const onContinue = async (e: Event) => {
    e.preventDefault()
    if (!email.trim() || busy) return
    setBusy(true)
    setError('')
    try {
      const r = await postJSON('/api/signin/check-email', { email })
      if (r.hasPasskey) {
        setPasskeyUsername(r.passkeyUsername)
        setStage('passkey')
      } else {
        await postJSON('/api/signin/code', { email })
        setStage('code')
      }
    } catch (e: any) {
      setError(e?.message || 'Error')
    } finally {
      setBusy(false)
    }
  }

  const onSubmitCode = async (e: Event) => {
    e.preventDefault()
    if (!code.trim() || busy) return
    setBusy(true)
    setError('')
    const r = await app.emailSignin(email, code)
    setBusy(false)
    if (!r) {
      setError('Invalid code')
      return
    }
    // new users pick their name in-world (src/ui/welcome.tsx) once the sidebar closes
    app.onToken(r.token, r.name, r.isNewUser)
    if (r.isNewUser) closePageSidebar()
  }

  const onPasskeyLogin = async () => {
    if (!passkeyUsername || busy) return
    setBusy(true)
    setError('')
    try {
      const opts = await postJSON('/api/passkey/login/options', { username: passkeyUsername })
      if (!opts.success) {
        setError(opts.error || 'Failed')
        return
      }
      const authResp = await startAuthentication({ optionsJSON: opts.options })
      const r = await postJSON('/api/passkey/login/verify', { username: passkeyUsername, authResp })
      if (!r.success) {
        setError(r.error || 'Failed')
        return
      }
      login.onToken(r.token, r.name ?? null, !!r.isNewUser)
      if (r.isNewUser) closePageSidebar()
    } catch (e: any) {
      setError(e?.message || 'Cancelled')
    } finally {
      setBusy(false)
    }
  }

  const onMetamask = async () => {
    if (busy) return
    if (!hasMetamask() && isMobile()) {
      setMmHint('opening metamask app...')
      openMetamaskMobileDapp()
      return
    }
    if (!hasMetamask()) {
      window.open('https://chrome.google.com/webstore/detail/metamask/nkbihfbeogaeaoehlefnkodbefgpgknn', '_blank', 'noopener')
      return
    }
    setBusy(true)
    setError('')
    setMmHint('approve in metamask if prompted')
    const ok = await login.startMetamaskLogin()
    setBusy(false)
    setMmHint('')
    if (!ok && !app.signedIn) setError('wallet login cancelled')
  }

  if (stage === 'device') return <DeviceLogin close={() => setStage('email')} />
  if (stage === 'passkey') {
    return (
      <section class="login">
        <h1>log in with passkey</h1>
        <p>{email}</p>
        {error && <p>{error}</p>}
        <button type="button" onClick={onPasskeyLogin} disabled={busy}>
          {busy ? 'authenticating...' : 'use passkey'}
        </button>
        <a
          href=""
          role="button"
          onClick={(e) => {
            e.preventDefault()
            setStage('code')
            postJSON('/api/signin/code', { email }).catch(() => {})
          }}
        >
          use email code instead
        </a>
      </section>
    )
  }

  if (stage === 'code') {
    return (
      <section class="login">
        <h1>enter code</h1>
        <p>sent to {email}</p>
        <form onSubmit={onSubmitCode}>
          <div class="f">
            <label>code</label>
            <input maxLength={6} inputMode="numeric" autocomplete="one-time-code" autofocus type="text" onInput={(e: any) => setCode(e.target.value)} />
          </div>
          {error && <p>{error}</p>}
          <button type="submit" disabled={busy}>
            {busy ? 'checking...' : 'log in'}
          </button>
          <a
            href=""
            role="button"
            onClick={(e) => {
              e.preventDefault()
              setStage('email')
            }}
          >
            back
          </a>
        </form>
      </section>
    )
  }

  return (
    <section class="login">
      {!hideHeading && <h1>log in{reason ? ` to ${reason}` : ''}</h1>}

      <form onSubmit={onContinue}>
        <div class="f">
          <label htmlFor="login-email">email</label>
          <input id="login-email" type="email" value={email} onInput={(e) => setEmail(e.currentTarget.value)} autocomplete="email" autocapitalize="none" autoFocus />
        </div>
        {error && <p>{error}</p>}
        <button type="submit" disabled={busy || !email.trim()}>
          {busy ? 'checking...' : 'continue'}
        </button>
      </form>

      <br />

      {location.pathname !== '/pair' && (
        <button type="button" onClick={() => setStage('device')}>
          Log in with another device
        </button>
      )}
      <h3>or connect a wallet</h3>
      <button type="button" onClick={onMetamask} disabled={busy}>
        <img src={'/images/metamask.png'} width={30} height={30} title={'Metamask'} alt="" />
        &nbsp;{busy ? 'connecting...' : 'Metamask'}
      </button>
      {mmHint && <p>{mmHint}</p>}
    </section>
  )
}
