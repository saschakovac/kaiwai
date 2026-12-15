import { useCallback, useEffect, useState } from 'react'
import './App.css'

const API = (import.meta.env.VITE_API_URL || 'http://localhost:8787').replace(/\/$/, '')
const PIN_KEY = 'kaiwai-pin'

const IDEAS = [
  { emoji: '🍝', label: 'food :)' },
  { emoji: '🎬', label: 'film!' },
  { emoji: '☕', label: 'snack c:' },
  { emoji: '🧺', label: 'picnic??' },
  { emoji: '🌙', label: 'fun walk' },
  { emoji: '🛋️', label: 'stay in and chill :)' },
  { emoji: '🎁', label: 'suprise!! (idk we figure it out)' },
]

const todayStr = () => {
  const d = new Date()
  d.setMinutes(d.getMinutes() - d.getTimezoneOffset())
  return d.toISOString().slice(0, 10)
}

const toDate = (date, time) => new Date(`${date}T${time || '19:00'}`)

const prettyWhen = (date, time) =>
  toDate(date, time).toLocaleString(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  })

const countdown = (date) => {
  const days = Math.round((new Date(`${date}T00:00`) - new Date(`${todayStr()}T00:00`)) / 86400000)
  if (days < 0) return 'past'
  if (days === 0) return 'today!'
  if (days === 1) return 'tomorrow'
  return `in ${days} days`
}

const downloadIcs = (d) => {
  const start = toDate(d.date, d.time)
  const end = new Date(start.getTime() + 2 * 60 * 60 * 1000)
  const fmt = (x) => x.toISOString().replace(/[-:]/g, '').split('.')[0] + 'Z'
  const ics = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//KaiWai//EN',
    'BEGIN:VEVENT',
    `UID:${d.id}@kaiwai`,
    `DTSTAMP:${fmt(new Date())}`,
    `DTSTART:${fmt(start)}`,
    `DTEND:${fmt(end)}`,
    `SUMMARY:${d.emoji} ${d.idea} date 💕`,
    `DESCRIPTION:${(d.note || '').replace(/\n/g, '\\n')}`,
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n')
  const url = URL.createObjectURL(new Blob([ics], { type: 'text/calendar' }))
  const a = document.createElement('a')
  a.href = url
  a.download = `date-${d.date}.ics`
  a.click()
  URL.revokeObjectURL(url)
}

const urlBase64ToUint8Array = (base64String) => {
  const pad = '='.repeat((4 - (base64String.length % 4)) % 4)
  const b64 = (base64String + pad).replace(/-/g, '+').replace(/_/g, '/')
  const raw = atob(b64)
  const out = new Uint8Array(raw.length)
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i)
  return out
}

async function api(path, pin, options = {}) {
  const res = await fetch(`${API}${path}`, {
    ...options,
    headers: { 'Content-Type': 'application/json', 'X-Pin': pin, ...options.headers },
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    const err = new Error(data.error || 'Something went wrong')
    err.status = res.status
    throw err
  }
  return data
}

function PinGate({ onUnlock }) {
  const [pin, setPin] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  const submit = async (e) => {
    e.preventDefault()
    setBusy(true)
    setError('')
    try {
      const data = await api('/api/dates', pin)
      localStorage.setItem(PIN_KEY, pin)
      onUnlock(pin, data)
    } catch (err) {
      setError(err.status === 401 ? 'wrong pin 🙈' : "Can't reach the server 😢")
      setPin('')
    } finally {
      setBusy(false)
    }
  }

  return (
    <main className="app">
      <header>
        <div className="heart" aria-hidden="true">🔒</div>
        <h1>KaiWai</h1>
        <p className="sub">enter code!! :3</p>
      </header>
      <form className="card" onSubmit={submit}>
        <input
          className="input pin"
          type="password"
          inputMode="numeric"
          autoComplete="current-password"
          placeholder="••••"
          value={pin}
          onChange={(e) => setPin(e.target.value)}
          autoFocus
        />
        {error && <p className="error">{error}</p>}
        <button className="primary" type="submit" disabled={!pin || busy}>
          {busy ? 'Checking...' : 'Unlock 💕'}
        </button>
      </form>
    </main>
  )
}

function PushAlerts({ pin, vapidKey, onToast }) {
  const [open, setOpen] = useState(false)
  const [sub, setSub] = useState(null)
  const [busy, setBusy] = useState(false)

  const isIos = typeof navigator !== 'undefined' && /iphone|ipad|ipod/i.test(navigator.userAgent)
  const isStandalone =
    typeof window !== 'undefined' &&
    (window.matchMedia?.('(display-mode: standalone)').matches || window.navigator.standalone === true)
  const supported =
    typeof window !== 'undefined' &&
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    'Notification' in window

  useEffect(() => {
    if (!supported || !vapidKey) return
    let active = true
    const base = import.meta.env.BASE_URL
    navigator.serviceWorker
      .register(`${base}sw.js`, { scope: base })
      .then(() => navigator.serviceWorker.ready)
      .then((reg) => reg.pushManager.getSubscription())
      .then((existing) => {
        if (!active || !existing) return
        setSub(existing)
        api('/api/push/subscribe', pin, {
          method: 'POST',
          body: JSON.stringify(existing.toJSON()),
        }).catch(() => {})
      })
      .catch(() => {})
    return () => {
      active = false
    }
  }, [supported, vapidKey, pin])

  if (!vapidKey || (!supported && !isIos)) return null

  const enable = async () => {
    setBusy(true)
    try {
      const perm = await Notification.requestPermission()
      if (perm !== 'granted') {
        onToast('notifications blocked in browser settings 😢')
        return
      }
      const reg = await navigator.serviceWorker.ready
      let current = await reg.pushManager.getSubscription()
      if (!current) {
        current = await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(vapidKey),
        })
      }
      await api('/api/push/subscribe', pin, {
        method: 'POST',
        body: JSON.stringify(current.toJSON()),
      })
      setSub(current)
      onToast('notifications turned on!! 🔔')
    } catch {
      onToast('could not turn on notifications 😢')
    } finally {
      setBusy(false)
    }
  }

  const disable = async () => {
    if (!sub) return
    setBusy(true)
    try {
      await api('/api/push/unsubscribe', pin, {
        method: 'POST',
        body: JSON.stringify({ endpoint: sub.endpoint }),
      }).catch(() => {})
      await sub.unsubscribe()
      setSub(null)
      onToast('notifications turned off')
    } catch {
      onToast('could not turn off 😢')
    } finally {
      setBusy(false)
    }
  }

  const sendTest = async () => {
    if (!sub) return
    setBusy(true)
    try {
      await api('/api/push/test', pin, {
        method: 'POST',
        body: JSON.stringify({ endpoint: sub.endpoint }),
      })
      onToast('test ping sent! 💕')
    } catch {
      onToast('could not send test ping 😢')
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="card feed">
      <button className="feed-toggle" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        <span>{sub ? '🔔 notifications are on 💕' : '🔔 get notified when a date is set c:'}</span>
        <span className={`chev ${open ? 'up' : ''}`} aria-hidden="true">⌄</span>
      </button>
      {open && (
        <div className="feed-body">
          {!supported && isIos && !isStandalone ? (
            <p className="hint">
              on iphone, tap Share then "Add to Home Screen" first, and open KaiWai from there to turn on notifications :)
            </p>
          ) : sub ? (
            <>
              <p className="hint">this device gets a ping whenever a date is planned or cancelled :)</p>
              <button className="ghost" onClick={sendTest} disabled={busy}>
                {busy ? 'Sending...' : 'send test notification 🔔'}
              </button>
              <button className="link" onClick={disable} disabled={busy}>
                turn off on this device
              </button>
            </>
          ) : (
            <>
              <p className="hint">get a push notification right away whenever a new date is planned.</p>
              <button className="primary" onClick={enable} disabled={busy}>
                {busy ? 'Turning on...' : 'turn on notifications 💕'}
              </button>
            </>
          )}
        </div>
      )}
    </section>
  )
}

function CalendarFeed({ feedUrl, onToast }) {
  const [open, setOpen] = useState(false)
  if (!feedUrl) return null
  const webcal = feedUrl.replace(/^https?:/, 'webcal:')
  const google = `https://calendar.google.com/calendar/render?cid=${encodeURIComponent(webcal)}`

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(feedUrl)
      onToast('Calendar link copied 📋')
    } catch {
      onToast('Could not copy 😢')
    }
  }

  return (
    <section className="card feed">
      <button className="feed-toggle" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        <span>📅 put all our dates in your calendar c:</span>
        <span className={`chev ${open ? 'up' : ''}`} aria-hidden="true">⌄</span>
      </button>
      {open && (
        <div className="feed-body">
          <p className="hint">
            Subscribe once and every date shows up automatically, even ones planned later.
          </p>
          <a className="primary as-btn" href={webcal}>
            iPhone / Mac calendar
          </a>
          <a className="ghost as-btn" href={google} target="_blank" rel="noreferrer">
            Google Calendar
          </a>
          <button className="link" onClick={copy}>
            Copy link (Outlook and other apps)
          </button>
        </div>
      )}
    </section>
  )
}

function App() {
  const [pin, setPin] = useState(() => localStorage.getItem(PIN_KEY) || '')
  const [unlocked, setUnlocked] = useState(false)
  const [checking, setChecking] = useState(!!pin)
  const [dates, setDates] = useState([])
  const [feedUrl, setFeedUrl] = useState(null)
  const [vapidKey, setVapidKey] = useState(null)

  const [idea, setIdea] = useState(IDEAS[0])
  const [custom, setCustom] = useState('')
  const [date, setDate] = useState('')
  const [time, setTime] = useState('19:00')
  const [note, setNote] = useState('')
  const [saving, setSaving] = useState(false)
  const [justBooked, setJustBooked] = useState(null)
  const [toast, setToast] = useState('')

  const applyData = (data) => {
    setDates(data.dates || [])
    setFeedUrl(data.feedUrl || null)
    setVapidKey(data.vapidPublicKey || null)
  }

  const lock = useCallback(() => {
    localStorage.removeItem(PIN_KEY)
    setPin('')
    setUnlocked(false)
  }, [])

  const refresh = useCallback(
    async (p = pin) => {
      try {
        applyData(await api('/api/dates', p))
        setUnlocked(true)
      } catch (err) {
        if (err.status === 401) lock()
        else setToast("Can't reach the server 😢")
      }
    },
    [pin, lock],
  )

  useEffect(() => {
    if (!pin) return
    refresh().finally(() => setChecking(false))
    const onFocus = () => document.visibilityState === 'visible' && refresh()
    document.addEventListener('visibilitychange', onFocus)
    return () => document.removeEventListener('visibilitychange', onFocus)
  }, [pin, refresh])

  useEffect(() => {
    if (!toast) return
    const t = setTimeout(() => setToast(''), 2200)
    return () => clearTimeout(t)
  }, [toast])

  if (checking) {
    return (
      <main className="app">
        <div className="heart center" aria-label="Loading">💕</div>
      </main>
    )
  }

  if (!unlocked) {
    return (
      <PinGate
        onUnlock={(p, data) => {
          setPin(p)
          applyData(data)
          setUnlocked(true)
        }}
      />
    )
  }

  const ideaLabel = idea ? idea.label : custom.trim()
  const canSubmit = ideaLabel && date && !saving

  const submit = async (e) => {
    e.preventDefault()
    if (!canSubmit) return
    setSaving(true)
    try {
      const { date: entry } = await api('/api/dates', pin, {
        method: 'POST',
        body: JSON.stringify({
          emoji: idea ? idea.emoji : '💖',
          idea: ideaLabel,
          date,
          time,
          note: note.trim(),
        }),
      })
      setDates((prev) =>
        [...prev, entry].sort((a, b) => toDate(a.date, a.time) - toDate(b.date, b.time)),
      )
      setJustBooked(entry)
      setDate('')
      setNote('')
      setCustom('')
    } catch (err) {
      if (err.status === 401) lock()
      else setToast('Could not save 😢 Try again?')
    } finally {
      setSaving(false)
    }
  }

  const remove = async (d) => {
    if (!confirm(`Cancel ${d.idea} on ${prettyWhen(d.date, d.time)}?`)) return
    const before = dates
    setDates((prev) => prev.filter((x) => x.id !== d.id))
    try {
      await api(`/api/dates/${d.id}`, pin, { method: 'DELETE' })
    } catch {
      setDates(before)
      setToast('Could not remove 😢')
    }
  }

  const upcoming = dates.filter((d) => countdown(d.date) !== 'past')

  return (
    <main className="app">
      <header>
        <div className="heart" aria-hidden="true">💕</div>
        <h1>hello angel :)</h1>
        <p className="sub">wanna go out with me maybe? 0.0</p>
      </header>

      {justBooked ? (
        <section className="card done">
          <div className="big" aria-hidden="true">{justBooked.emoji}</div>
          <h2>it's a date!</h2>
          <p className="when">
            {justBooked.idea} · {prettyWhen(justBooked.date, justBooked.time)}
          </p>
          {justBooked.note && <p className="note">"{justBooked.note}"</p>}
          <p className="hint">i'll see it here, and it'll pop up in our subscribed calendars :)</p>
          <div className="actions">
            <button className="ghost" onClick={() => downloadIcs(justBooked)}>
              Add just this one to calendar 🗓️
            </button>
            <button className="link" onClick={() => setJustBooked(null)}>
              Plan another
            </button>
          </div>
        </section>
      ) : (
        <form className="card" onSubmit={submit}>
          <label className="label">What should we do?</label>
          <div className="chips">
            {IDEAS.map((i) => (
              <button
                type="button"
                key={i.label}
                className={`chip ${idea?.label === i.label ? 'on' : ''}`}
                onClick={() => setIdea(i)}
              >
                <span aria-hidden="true">{i.emoji}</span> {i.label}
              </button>
            ))}
            <button
              type="button"
              className={`chip ${!idea ? 'on' : ''}`}
              onClick={() => setIdea(null)}
            >
              <span aria-hidden="true">✏️</span> Other
            </button>
          </div>
          {!idea && (
            <input
              className="input"
              placeholder="anything you want <3"
              value={custom}
              onChange={(e) => setCustom(e.target.value)}
              maxLength={80}
              autoFocus
            />
          )}

          <div className="row">
            <label className="field">
              <span className="label">When?</span>
              <input
                className="input"
                type="date"
                min={todayStr()}
                value={date}
                onChange={(e) => setDate(e.target.value)}
                required
              />
            </label>
            <label className="field">
              <span className="label">What time?</span>
              <input
                className="input"
                type="time"
                value={time}
                onChange={(e) => setTime(e.target.value)}
                required
              />
            </label>
          </div>

          <label className="field">
            <span className="label">A little note (optional)</span>
            <textarea
              className="input"
              rows={2}
              placeholder="i love my baby :)"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              maxLength={500}
            />
          </label>

          <button className="primary" type="submit" disabled={!canSubmit}>
            {saving ? 'Saving...' : 'set the date!!'}
          </button>
        </form>
      )}

      {upcoming.length > 0 && (
        <section className="list">
          <h3>Our upcoming dates</h3>
          <ul>
            {upcoming.map((d) => (
              <li key={d.id}>
                <span className="emoji" aria-hidden="true">{d.emoji}</span>
                <div className="info">
                  <strong>{d.idea}</strong>
                  <span>{prettyWhen(d.date, d.time)}</span>
                  {d.note && <em>{d.note}</em>}
                </div>
                <span className="pill">{countdown(d.date)}</span>
                <button className="icon" onClick={() => remove(d)} aria-label="Cancel date">
                  ✕
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      <PushAlerts pin={pin} vapidKey={vapidKey} onToast={setToast} />
      <CalendarFeed feedUrl={feedUrl} onToast={setToast} />

      <footer>
        made with 💗 for Kai ·{' '}
        <button className="link small" onClick={lock}>
          lock
        </button>
      </footer>

      {toast && <div className="toast">{toast}</div>}
    </main>
  )
}

export default App
