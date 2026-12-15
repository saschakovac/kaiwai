import { broadcastPush, getOrCreateVapid, sendWebPush } from './push.js'

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const TIME_RE = /^\d{2}:\d{2}$/

let tablesReady = false

async function ensureTables(db) {
  if (tablesReady) return
  await db.batch([
    db.prepare(
      "CREATE TABLE IF NOT EXISTS dates (id TEXT PRIMARY KEY, emoji TEXT NOT NULL DEFAULT '💖', idea TEXT NOT NULL, date TEXT NOT NULL, time TEXT NOT NULL, note TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')))",
    ),
    db.prepare('CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)'),
    db.prepare(
      "CREATE TABLE IF NOT EXISTS push_subscriptions (endpoint TEXT PRIMARY KEY, p256dh TEXT NOT NULL, auth TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')))",
    ),
  ])
  tablesReady = true
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url)
    const cors = corsHeaders(request, env)

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: cors })
    }

    try {
      await ensureTables(env.DB)

      const feed = url.pathname.match(/^\/cal\/([^/]+)\.ics$/)
      if (feed && request.method === 'GET') {
        if (!env.FEED_TOKEN || !safeEqual(feed[1], env.FEED_TOKEN)) {
          return new Response('Not found', { status: 404 })
        }
        const { results } = await env.DB.prepare(
          'SELECT * FROM dates ORDER BY date, time',
        ).all()
        return new Response(buildIcs(results), {
          headers: {
            'Content-Type': 'text/calendar; charset=utf-8',
            'Cache-Control': 'no-cache, max-age=0',
          },
        })
      }

      if (!url.pathname.startsWith('/api/')) {
        return new Response('💕', { status: 404 })
      }

      if (!env.PIN || !safeEqual(request.headers.get('X-Pin') || '', env.PIN)) {
        await new Promise((r) => setTimeout(r, 800))
        return json({ error: 'Wrong PIN' }, 401, cors)
      }

      if (url.pathname === '/api/dates' && request.method === 'GET') {
        const [{ results }, vapid] = await Promise.all([
          env.DB.prepare('SELECT * FROM dates ORDER BY date, time').all(),
          getOrCreateVapid(env.DB),
        ])
        const feedUrl = env.FEED_TOKEN ? `${url.origin}/cal/${env.FEED_TOKEN}.ics` : null
        return json({ dates: results, feedUrl, vapidPublicKey: vapid.publicKey }, 200, cors)
      }

      if (url.pathname === '/api/dates' && request.method === 'POST') {
        const body = await request.json().catch(() => ({}))
        const entry = {
          id: crypto.randomUUID(),
          emoji: String(body.emoji || '💖').slice(0, 8),
          idea: String(body.idea || '').trim().slice(0, 80),
          date: String(body.date || ''),
          time: String(body.time || '19:00'),
          note: String(body.note || '').trim().slice(0, 500),
        }
        if (!entry.idea || !DATE_RE.test(entry.date) || !TIME_RE.test(entry.time)) {
          return json({ error: 'Missing or invalid fields' }, 400, cors)
        }
        await env.DB.prepare(
          'INSERT INTO dates (id, emoji, idea, date, time, note) VALUES (?, ?, ?, ?, ?, ?)',
        )
          .bind(entry.id, entry.emoji, entry.idea, entry.date, entry.time, entry.note)
          .run()

        const lines = [`${entry.emoji} ${entry.idea} · ${formatShortWhen(entry.date, entry.time)}`]
        if (entry.note) lines.push(`"${entry.note}"`)
        ctx.waitUntil(
          broadcastPush(env.DB, {
            title: 'new date planned!! 💕',
            body: lines.join('\n'),
          }),
        )

        return json({ date: entry }, 201, cors)
      }

      const del = url.pathname.match(/^\/api\/dates\/([\w-]+)$/)
      if (del && request.method === 'DELETE') {
        const existing = await env.DB.prepare('SELECT * FROM dates WHERE id = ?')
          .bind(del[1])
          .first()
        await env.DB.prepare('DELETE FROM dates WHERE id = ?').bind(del[1]).run()
        if (existing) {
          ctx.waitUntil(
            broadcastPush(env.DB, {
              title: 'date cancelled 💔',
              body: `${existing.emoji} ${existing.idea} (${formatShortWhen(existing.date, existing.time)})`,
            }),
          )
        }
        return json({ ok: true }, 200, cors)
      }

      if (url.pathname === '/api/push/subscribe' && request.method === 'POST') {
        const body = await request.json().catch(() => ({}))
        const endpoint = String(body.endpoint || '')
        const p256dh = String(body.keys?.p256dh || '')
        const auth = String(body.keys?.auth || '')
        if (!endpoint.startsWith('http') || !p256dh || !auth) {
          return json({ error: 'Invalid subscription' }, 400, cors)
        }
        await env.DB.prepare(
          'INSERT OR REPLACE INTO push_subscriptions (endpoint, p256dh, auth) VALUES (?, ?, ?)',
        )
          .bind(endpoint, p256dh, auth)
          .run()
        return json({ ok: true }, 200, cors)
      }

      if (url.pathname === '/api/push/unsubscribe' && request.method === 'POST') {
        const body = await request.json().catch(() => ({}))
        const endpoint = String(body.endpoint || '')
        if (endpoint) {
          await env.DB.prepare('DELETE FROM push_subscriptions WHERE endpoint = ?')
            .bind(endpoint)
            .run()
        }
        return json({ ok: true }, 200, cors)
      }

      if (url.pathname === '/api/push/test' && request.method === 'POST') {
        const body = await request.json().catch(() => ({}))
        const endpoint = String(body.endpoint || '')
        const sub = await env.DB.prepare(
          'SELECT endpoint, p256dh, auth FROM push_subscriptions WHERE endpoint = ?',
        )
          .bind(endpoint)
          .first()
        if (!sub) return json({ error: 'Subscription not found' }, 404, cors)
        const vapid = await getOrCreateVapid(env.DB)
        const status = await sendWebPush(
          sub,
          {
            title: 'kaiwai notifications work!! 💕',
            body: "you'll get a ping whenever a new date is set c:",
          },
          vapid,
        )
        return json({ ok: status >= 200 && status < 300, status }, 200, cors)
      }

      return json({ error: 'Not found' }, 404, cors)
    } catch (err) {
      console.error(err)
      return json({ error: 'Server error' }, 500, cors)
    }
  },
}

function formatShortWhen(date, time) {
  const [y, m, d] = date.split('-').map(Number)
  const [hh, mm] = time.split(':').map(Number)
  const dt = new Date(Date.UTC(y, m - 1, d, hh, mm))
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
  const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
  const h12 = hh % 12 || 12
  const ampm = hh >= 12 ? 'PM' : 'AM'
  const min = String(mm).padStart(2, '0')
  return `${days[dt.getUTCDay()]}, ${months[m - 1]} ${d} at ${h12}:${min} ${ampm}`
}

function json(data, status, headers) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...headers, 'Content-Type': 'application/json' },
  })
}

function corsHeaders(request, env) {
  const origin = request.headers.get('Origin') || ''
  const allowed = (env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim())
  return {
    'Access-Control-Allow-Origin': allowed.includes(origin) ? origin : allowed[0] || '',
    'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, X-Pin',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  }
}

function safeEqual(a, b) {
  const enc = new TextEncoder()
  const x = enc.encode(a)
  const y = enc.encode(b)
  let diff = x.length ^ y.length
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    diff |= (x[i] || 0) ^ (y[i] || 0)
  }
  return diff === 0
}

function buildIcs(rows) {
  const stamp = new Date().toISOString().replace(/[-:]/g, '').split('.')[0] + 'Z'
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//KaiWai//Dates//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'X-WR-CALNAME:KaiWai 💕',
    'REFRESH-INTERVAL;VALUE=DURATION:PT1H',
    'X-PUBLISHED-TTL:PT1H',
  ]
  for (const d of rows) {
    const start = `${d.date.replace(/-/g, '')}T${d.time.replace(':', '')}00`
    lines.push(
      'BEGIN:VEVENT',
      `UID:${d.id}@kaiwai`,
      `DTSTAMP:${stamp}`,
      // floating time so it shows at the same clock time everywhere
      `DTSTART:${start}`,
      `DTEND:${addHours(d.date, d.time, 2)}`,
      `SUMMARY:${esc(`${d.emoji} ${d.idea} date 💕`)}`,
      ...(d.note ? [`DESCRIPTION:${esc(d.note)}`] : []),
      'BEGIN:VALARM',
      'ACTION:DISPLAY',
      'DESCRIPTION:Date soon 💕',
      'TRIGGER:-PT2H',
      'END:VALARM',
      'END:VEVENT',
    )
  }
  lines.push('END:VCALENDAR')
  return lines.map(fold).join('\r\n') + '\r\n'
}

function addHours(date, time, hours) {
  const [y, mo, da] = date.split('-').map(Number)
  const [h, mi] = time.split(':').map(Number)
  const t = new Date(Date.UTC(y, mo - 1, da, h + hours, mi))
  const p = (n) => String(n).padStart(2, '0')
  return `${t.getUTCFullYear()}${p(t.getUTCMonth() + 1)}${p(t.getUTCDate())}T${p(t.getUTCHours())}${p(t.getUTCMinutes())}00`
}

function esc(s) {
  return s.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n')
}

// ics lines max out at 75 bytes
function fold(line) {
  const enc = new TextEncoder()
  if (enc.encode(line).length <= 75) return line
  const out = []
  let cur = ''
  let bytes = 0
  for (const ch of line) {
    const n = enc.encode(ch).length
    const limit = out.length === 0 ? 75 : 74
    if (bytes + n > limit) {
      out.push(cur)
      cur = ''
      bytes = 0
    }
    cur += ch
    bytes += n
  }
  out.push(cur)
  return out.join('\r\n ')
}
