import { chatName } from '../../../common/utils'
import { route } from 'preact-router'
import { effect, signal } from '@preact/signals'
import { Fragment, JSX } from 'preact'
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'

import { isMobile, isOculusQuest } from '../../../common/helpers/detector'
import { InteractPopout } from './popout'
import { xr } from '../../controls/create'
import Icon from '../../../web/src/components/icons/interact'
import { resetMobileViewportLayout } from '../../controls/mobile/controls'
import { avatarSlug, type AvatarRef, type AvatarRefObj } from '../../../common/messages/avatar-ref'
import { sendChat } from '../../../web/src/shard-chat'
import { truncate } from '../../../web/src/lib/string-utils'
import { app, AppEvent } from '../../../web/src/state'
import { ChatMessageRecord, messageList } from '../../connector'
import { isHate } from '../../hate'
import { matcher } from '../../obscenity'
import { createEvent, TypedEventTarget } from '../../utils/EventEmitter'
import { snack } from '../../../web/src/components/snackbar'
import cachedFetch from '../../../web/src/helpers/cached-fetch'
import { exitPointerLock, hasPointerLock } from '../../../common/helpers/ui-helpers'

/** Recent conversation over the world. */
export function ChatOverlay({ enabled, floor }: { enabled: boolean; floor?: boolean }) {
  return <ChatPanel cap={10} variant="overlay" enabled={enabled} floor={floor} />
}

// game-HUD chat: messages show briefly then fade so the world stays visible.
// Unlocking the mouse recalls the full recent history.
const CHAT_FADE_MS = 15000
const CHAT_GONE_MS = 18000

async function nerfChat(id: string) {
  const res = await fetch(`/api/admin/chat/${id}/nerf`, { method: 'POST', credentials: 'include' })
  if (!res.ok) return
  const list = messageList.value.slice()
  const i = list.findIndex((m) => m.id === id)
  if (i < 0) return
  list[i] = { ...list[i], moderated: true }
  messageList.value = list
}

// string senders (wallet or name) resolved to full avatars. null = pending or unknown
const refCache = new Map<string, AvatarRefObj | null>()
const refsRev = signal(0)

function fetchRefs(list: readonly ChatMessageRecord[]) {
  const keys = new Set<string>()
  for (const m of list) {
    const k = typeof m.avatarRef === 'string' ? m.avatarRef.toLowerCase() : ''
    if (k && k !== 'anon' && !k.startsWith('guest:') && !refCache.has(k)) keys.add(k)
  }
  if (!keys.size) return
  for (const k of keys) refCache.set(k, null)
  fetch(`/api/avatars/refs.json?q=${encodeURIComponent([...keys].join(','))}`)
    .then((r) => r.json())
    .then((d) => {
      for (const a of d.avatars ?? []) {
        refCache.set(a.owner.toLowerCase(), a)
        if (a.name) refCache.set(a.name.toLowerCase(), a)
      }
      refsRev.value++
    })
    .catch(() => {})
}

function ChatWho({ m }: { m: ChatMessageRecord }) {
  let ref: AvatarRef | undefined = m.avatarRef
  if (typeof ref === 'string') ref = refCache.get(ref.toLowerCase()) || ref
  const avatar = m.avatar ? window.connector?.findAvatar(m.avatar) : null
  const name = chatName(ref || avatar?.name, m.avatar)
  const slug = avatarSlug(ref)
  const id = String(typeof ref === 'object' ? ref.id : ref && ref !== 'anon' ? ref.replace(/^guest:/, '') : m.avatar || name)
  let hue = 0
  for (const char of id) hue = (hue * 31 + char.charCodeAt(0)) % 360
  const words = name.match(/[\p{L}\p{N}]+/gu) || [name]
  const initials = words.length > 1 ? [...words[0]][0] + [...words[1]][0] : [...words[0]].slice(0, 2).join('')
  const href = slug && ref !== 'anon' && !slug.startsWith('guest:') ? `/u/${encodeURIComponent(slug)}` : undefined
  const Tag = href ? 'a' : 'span'
  return (
    <Tag class="chat-who" href={href} title={name} aria-label={name} style={{ '--chat-hue': hue }}>
      {[...initials.toUpperCase()].slice(0, 2).join('')}
    </Tag>
  )
}

function ChatLineBody({ m }: { m: ChatMessageRecord }) {
  return (
    <>
      <ChatWho m={m} /> <ChatText text={m.text} moderated={m.moderated} />
      {app.isAdmin() && m.id && !m.moderated && (
        <button type="button" class="chat-x" onClick={() => nerfChat(m.id!)}>
          x
        </button>
      )}
    </>
  )
}

export function ChatHistory({ query = '', author = '' }: { query?: string; author?: string }) {
  const [messages, setMessages] = useState<ChatMessageRecord[]>([])
  const [status, setStatus] = useState('Loading chats...')
  useEffect(() => {
    let active = true
    setStatus('Loading chats...')
    const timer = setTimeout(() => {
      cachedFetch(`/api/chat.json?${new URLSearchParams({ q: query, author })}`)
        .then((r) => r.json())
        .then((data) => {
          if (!active) return
          const list = data.messages.map((m: any) => ({ ...m, avatar: undefined, avatarRef: m.avatar && m.avatar !== 'anon' ? m.avatar : `guest:${m.uuid}`, timestamp: 0 }))
          setMessages(author ? list.slice(-20).reverse() : list)
          setStatus(list.length ? '' : 'No chats found.')
        })
        .catch(() => {
          if (active) setStatus('Could not load chats.')
        })
    }, 200)
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [query, author])
  return (
    <div class="chat-messages">
      {status ? (
        <p>{status}</p>
      ) : (
        messages.map((m) => (
          <p key={m.id}>
            <ChatLineBody m={m} />
          </p>
        ))
      )}
    </div>
  )
}

export function ChatPanel({ cap, variant = 'page', enabled = true, floor, class: className, style }: { cap: number; enabled?: boolean; floor?: boolean; variant?: 'overlay' | 'page'; class?: string; style?: string }) {
  const [, bump] = useState(0)
  const [query, setQuery] = useState('')
  const [focused, setFocused] = useState(false)
  const [lockedAt, setLockedAt] = useState(0)
  const box = useRef<HTMLDivElement>(null)
  const pinned = useRef(true)
  const chatRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (variant !== 'overlay') return
    const changed = () => setLockedAt(hasPointerLock() ? Date.now() : 0)
    changed()
    document.addEventListener('pointerlockchange', changed)
    return () => document.removeEventListener('pointerlockchange', changed)
  }, [variant])

  useEffect(() => {
    if (isOculusQuest()) return
    return effect(() => {
      refsRev.value
      fetchRefs(messageList.value)
      bump((n) => n + 1)
    })
  }, [])

  useEffect(() => {
    if (!enabled) setFocused(false)
  }, [enabled])

  // ticker so messages age out without new ones arriving
  useEffect(() => {
    if (variant !== 'overlay' || isOculusQuest()) return
    const t = setInterval(() => bump((n) => n + 1), 3000)
    return () => clearInterval(t)
  }, [variant])

  useLayoutEffect(() => {
    if (variant !== 'page') return
    const el = box.current
    if (!el) return
    const scroll = () => {
      if (pinned.current) el.scrollTop = el.scrollHeight
    }
    scroll()
    const resize = new ResizeObserver(scroll)
    resize.observe(el)
    return () => resize.disconnect()
  })

  // sit the input on top of the keyboard; don't let safari pan the world
  useEffect(() => {
    if (variant !== 'overlay' || !isMobile()) return
    const el = chatRef.current
    if (!el) return
    const pin = () => {
      window.scrollTo(0, 0)
      if (!focused) {
        el.style.bottom = ''
        return
      }
      const vv = window.visualViewport
      const inset = vv ? Math.max(0, window.innerHeight - vv.offsetTop - vv.height) : 0
      el.style.bottom = `${inset}px`
      if (vv) el.style.setProperty('--chat-height', `${vv.height}px`)
    }
    pin()
    window.visualViewport?.addEventListener('resize', pin)
    window.visualViewport?.addEventListener('scroll', pin)
    return () => {
      window.visualViewport?.removeEventListener('resize', pin)
      window.visualViewport?.removeEventListener('scroll', pin)
      el.style.bottom = ''
      el.style.removeProperty('--chat-height')
    }
  }, [variant, focused])

  const msgs = messageList.value.slice(-cap)
  const atCap = messageList.value.length >= cap

  if (variant === 'overlay') {
    const now = Date.now()
    const age = (m: ChatMessageRecord) => (m.timestamp <= lockedAt ? CHAT_FADE_MS + 1 + now - lockedAt : now - m.timestamp)
    const recalled = focused || (!isMobile() && !lockedAt)
    let shown = !enabled ? [] : recalled ? msgs : msgs.filter((m) => age(m) < CHAT_GONE_MS)
    if (floor) shown = shown.slice(focused ? -3 : -1)
    else if (isMobile() && !focused) shown = shown.slice(-3)
    const home = (
      <button
        type="button"
        title="home"
        aria-label="Home"
        onClick={() => {
          if (floor && location.pathname === '/') app.emit(AppEvent.Exploring)
          route('/')
        }}
      >
        <Icon name="home" />
        {floor && 'Home'}
      </button>
    )
    const quest = isOculusQuest()
    const vrLabel = quest ? 'Enter VR' : 'enter immersive'
    const immersive = xr && (
      <button
        type="button"
        class="enter-vr"
        title={vrLabel}
        aria-label={vrLabel}
        onClick={() => {
          exitPointerLock()
          void xr?.start()
        }}
      >
        <Icon name="immersive" />
        {quest && (
          <span>
            <strong>{vrLabel}</strong>
            <br />
            <small>Click left stick for help</small>
          </span>
        )}
      </button>
    )
    const view = (
      <>
        <button type="button" class="zoom" title="zoom [C]" onClick={() => window.connector?.controls.togglePerspective()}>
          <Icon name="zoom" />
          {floor && 'View'}
        </button>
        <button
          type="button"
          class="fly"
          title="press f to fly"
          onClick={(e) => {
            e.currentTarget.blur() // a focused BUTTON makes the keyboard handler eat F
            window.connector?.controls.toggleFlying()
          }}
        >
          <Icon name="fly" />
          {floor && (
            <>
              <span>Fly</span>
              <span>Land</span>
            </>
          )}
        </button>
      </>
    )
    return (
      <div ref={chatRef} class={'chat' + (floor && focused ? ' writing' : '') + (className ? ' ' + className : '')} style={style}>
        {!quest && (
          <div
            class={'chat-messages' + (atCap ? ' at-cap' : '')}
            role="link"
            tabIndex={0}
            aria-label="Open chat history"
            onClick={(e) => {
              if ((e.target as HTMLElement).closest('a, button')) return
              exitPointerLock()
              route('/chat')
            }}
            onKeyDown={(e) => {
              if (e.key !== 'Enter' || e.target !== e.currentTarget) return
              e.currentTarget.click()
            }}
          >
            {shown.map((m) => (
              <p key={m.id || m.timestamp} class={!recalled && age(m) >= CHAT_FADE_MS ? 'faded' : undefined}>
                <ChatLineBody m={m} />
              </p>
            ))}
          </div>
        )}
        <div class="interact-bar">
          {!floor && (
            <>
              {home}
              <InteractPopout />
              {immersive}
            </>
          )}
          <ChatInput
            tools={
              floor ? (
                <>
                  {home}
                  {view}
                  {immersive}
                </>
              ) : undefined
            }
            writing={focused}
            onFocusChange={(focused) => {
              setFocused(focused)
              if (!focused) return
              if (isMobile() && !floor) route('/chat')
              else if (!chatSettings.enabled) chatSettings.enabled = true
            }}
          />
          {!floor && view}
          {!isMobile() && (
            <button type="button" title={app.signedIn ? 'womp [P]' : 'sign in to take a womp'} class={app.signedIn ? '' : 'disabled'} disabled={!app.signedIn} onClick={() => (window as any).ui?.takeWomp((window as any).ui.props.scene)}>
              <Icon name="camera" />
            </button>
          )}
          {!isMobile() && (
            <button type="button" title="fullscreen" onClick={() => window.engine?.enterFullscreen(true)}>
              <Icon name="fullscreen" />
            </button>
          )}
          {snack.value && <p onClick={snack.value.onClick}>{snack.value.message}</p>}
        </div>
      </div>
    )
  }

  return (
    <div class={'chat-panel' + (className ? ' ' + className : '')} style={style}>
      <div class="f">
        <label htmlFor="chat-search">Search chat history</label>
        <input
          id="chat-search"
          type="search"
          value={query}
          onInput={(e) => {
            pinned.current = true
            setQuery(e.currentTarget.value)
          }}
        />
      </div>
      {query.trim() ? (
        <ChatHistory query={query.trim()} />
      ) : (
        <div
          ref={box}
          class={'chat-messages' + (atCap ? ' at-cap' : '')}
          onScroll={(e) => {
            const el = e.currentTarget
            pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40
          }}
        >
          {msgs.map((m, i) => {
            const prev = i > 0 ? msgs[i - 1] : null
            const gapMs = prev ? m.timestamp - prev.timestamp : 0
            const gapHours = gapMs > 3600_000 ? Math.round(gapMs / 3600_000) : 0
            return (
              <Fragment key={m.id || i}>
                {gapHours > 0 && (
                  <div class="chat-gap">
                    {gapHours} hour{gapHours > 1 ? 's' : ''} later
                  </div>
                )}
                <div class="chat-line">
                  {app.isAdmin() && m.id && !m.moderated && (
                    <button type="button" class="chat-x" onClick={() => nerfChat(m.id!)}>
                      x
                    </button>
                  )}
                  <ChatWho m={m} /> <ChatText text={m.text} moderated={m.moderated} />
                </div>
              </Fragment>
            )
          })}
        </div>
      )}
      <ChatInput keepFocus />
    </div>
  )
}

const CONGA_CMD_PATTERN = /\/conga\b/
const CHAT_INVITE_PATTERN = /\[\[(conga|show):([^\]]+)\]\]/gi
const VOXELS_LINK_PATTERN = /https?:\/\/(?:www\.)?(?:voxels\.com|cryptovoxels\.com)\/\S+/gi

/** Pasted voxels links become clickable: coords links teleport in place, the rest open in a new tab. */
function VoxelsLinks({ text }: { text: string }) {
  VOXELS_LINK_PATTERN.lastIndex = 0
  if (!VOXELS_LINK_PATTERN.test(text)) return <>{text}</>
  VOXELS_LINK_PATTERN.lastIndex = 0
  const parts: JSX.Element[] = []
  let last = 0
  let k = 0
  let m: RegExpExecArray | null
  while ((m = VOXELS_LINK_PATTERN.exec(text)) !== null) {
    if (m.index > last) parts.push(<Fragment key={k++}>{text.slice(last, m.index)}</Fragment>)
    const url = m[0]
    const onClick = (e: Event) => {
      e.preventDefault()
      // space coords don't resolve in the open world, and the chat-only page has no persona
      if (window.persona && !url.includes('/spaces/') && /[?&]coords=/.test(url)) {
        window.persona.teleport(url)
      } else {
        window.open(url, '_blank')
      }
    }
    parts.push(
      <a key={k++} href={url} onClick={onClick} style="color: inherit; text-decoration: none; cursor: pointer;">
        {truncate(url.replace(/^https?:\/\/(www\.)?/, ''), 40)}
      </a>,
    )
    last = m.index + m[0].length
  }
  if (last < text.length) parts.push(<Fragment key={k++}>{text.slice(last)}</Fragment>)
  return <>{parts}</>
}

function decodeChatHtmlEntities(encoded: string): string {
  const el = document.createElement('textarea')
  el.innerHTML = encoded
  return el.value
}

/** Linkify /conga only (no [[conga:uuid]] tokens in this slice). */
function SlashCongaLinks({ text }: { text: string }) {
  const match = text.match(CONGA_CMD_PATTERN)
  if (!match) return <VoxelsLinks text={text} />

  const before = text.slice(0, match.index)
  const after = text.slice((match.index || 0) + match[0].length)

  const onClick = (e: Event) => {
    e.preventDefault()
    window.connector.sendMessage('/conga')
  }

  return (
    <>
      <VoxelsLinks text={before} />
      <a href="#" onClick={onClick} style="color: white; text-decoration: underline; cursor: pointer;">
        /conga
      </a>
      <VoxelsLinks text={after} />
    </>
  )
}

const ChatText = ({ text, moderated }: { text: string; moderated?: boolean }) => {
  const decoded = decodeChatHtmlEntities(text)
  if (moderated) {
    return <s class="profanity">{decoded}</s>
  }
  if (isHate(decoded)) {
    return <s class="profanity">{decoded}</s>
  }
  const matches = matcher.getAllMatches(decoded, true)
  const parts: JSX.Element[] = []
  let last = 0
  let k = 0

  for (const match of matches) {
    const [start, end] = [match.startIndex, match.endIndex + 1]
    if (start < last) continue
    if (start > last)
      parts.push(
        <Fragment key={k++}>
          <CongaText text={decoded.slice(last, start)} />
        </Fragment>,
      )
    const word = decoded.slice(start, end)
    parts.push(
      <s key={k++} class="profanity">
        {word}
      </s>,
    )
    last = end
  }
  if (last < decoded.length)
    parts.push(
      <Fragment key={k++}>
        <CongaText text={decoded.slice(last)} />
      </Fragment>,
    )

  return <>{parts}</>
}

const CongaText = ({ text }: { text: string }) => {
  if (CHAT_INVITE_PATTERN.test(text)) {
    CHAT_INVITE_PATTERN.lastIndex = 0
    const parts: JSX.Element[] = []
    let last = 0
    let k = 0
    let m: RegExpExecArray | null
    while ((m = CHAT_INVITE_PATTERN.exec(text)) !== null) {
      if (m.index > last)
        parts.push(
          <Fragment key={k++}>
            <SlashCongaLinks text={text.slice(last, m.index)} />
          </Fragment>,
        )
      const kind = m[1]
      const payload = m[2] as string
      const onClick = (e: Event) => {
        e.preventDefault()
        if (kind === 'conga') window.connector.joinCongaFromInvitation(payload)
        else window.connector.joinShowFromInvitation(payload)
      }
      parts.push(
        <a key={k++} href="#" onClick={onClick} style="text-decoration: underline; cursor: pointer;">
          {kind === 'conga' ? 'Join' : 'Watch'}
        </a>,
      )
      last = m.index + m[0].length
    }
    if (last < text.length)
      parts.push(
        <Fragment key={k++}>
          <SlashCongaLinks text={text.slice(last)} />
        </Fragment>,
      )
    return <>{parts}</>
  }
  return <SlashCongaLinks text={text} />
}

const ChatInput = ({ keepFocus, onFocusChange, tools, writing }: { keepFocus?: boolean; onFocusChange?: (focused: boolean) => void; tools?: JSX.Element; writing?: boolean }) => {
  const [currentMessage, setMessage] = useState<string>('')
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!keepFocus) return
    if (isMobile()) inputRef.current?.focus()
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Enter' || e.shiftKey || e.metaKey || e.ctrlKey || e.altKey) return
      const t = e.target as HTMLElement
      if (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable) return
      e.preventDefault()
      inputRef.current?.focus()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [keepFocus])

  const say = (e: Event) => {
    e.preventDefault()
    const msg = currentMessage
    if (!msg?.trim()) return

    if (window.connector) {
      setMessage('')
      window.connector.sendMessage(msg)
    } else if (sendChat(msg)) {
      setMessage('')
    }

    if (keepFocus) {
      inputRef.current?.focus()
    } else {
      blur()
    }
  }

  const blur = () => {
    inputRef.current?.blur()
    if (isMobile()) resetMobileViewportLayout()
  }

  // Enter submits via the form's implicit submission (single text input)
  const onChatKeydown = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      setMessage('')
      blur()
    }
  }

  const form = (
    <form onSubmit={say}>
      <input
        type="text"
        placeholder={tools && !writing && currentMessage ? 'Draft' : 'Chat'}
        aria-label="Chat"
        enterkeyhint="send"
        onKeyDown={onChatKeydown}
        onFocus={() => onFocusChange?.(true)}
        onBlur={() => {
          onFocusChange?.(false)
          isMobile() && resetMobileViewportLayout()
        }}
        value={tools && !writing ? '' : currentMessage}
        onInput={(e) => setMessage((e.target as HTMLInputElement).value)}
        ref={inputRef}
      />
      {tools && writing && (
        <>
          <button type="submit" onMouseDown={(e) => e.preventDefault()}>
            Send
          </button>
          <button type="button" aria-label="Close chat" onMouseDown={(e) => e.preventDefault()} onClick={blur}>
            x
          </button>
        </>
      )}
    </form>
  )
  if (!tools) return form
  return (
    <InteractPopout tools={tools} insert={writing ? (emoji) => setMessage((text) => text + emoji) : undefined}>
      {form}
    </InteractPopout>
  )
}

export class ChatSettings extends TypedEventTarget<{ changed: { enabled: boolean } }> {
  constructor() {
    super()
    const settings = this.getSavedSettings()
    if ('enabled' in settings) {
      this._enabled = !!settings.enabled
    }
  }

  private _enabled = true

  get enabled() {
    return this._enabled
  }

  set enabled(value: boolean) {
    this._enabled = value
    this.saveSettings({ enabled: value })
    this.dispatchEvent(createEvent('changed', { enabled: value }))
  }

  private getSavedSettings() {
    if (typeof localStorage === 'undefined') return {}
    try {
      return JSON.parse(localStorage.getItem('chat') || '{}') || {}
    } catch {
      return {}
    }
  }

  private saveSettings(settings: { enabled: boolean }) {
    if (typeof localStorage === 'undefined') return
    localStorage.setItem('chat', JSON.stringify(settings))
  }
}

export const chatSettings = new ChatSettings()
