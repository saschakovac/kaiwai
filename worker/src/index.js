// KaiWai API + calendar feed (Cloudflare Worker + D1)
//
//   GET    /api/dates          -> { dates, feedUrl }      (needs X-Pin header)
//   POST   /api/dates          -> { date }                (needs X-Pin header)
//   DELETE /api/dates/:id      -> { ok: true }            (needs X-Pin header)
//   GET    /cal/:token.ics     -> iCalendar feed          (token = FEED_TOKEN)

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const TIME_RE = /^\d{2}:\d{2}$/

export default {
  async fetch(request, env) {
    const url = new URL(request.url)
    const cors = corsHeaders(request, env)

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: cors })
    }

    try {
      // ---- calendar feed -------------------------------------------------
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

      // ---- API -----------------------------------------------------------
      if (!url.pathname.startsWith('/api/')) {
        return new Response('💕', { status: 404 })
      }

      if (!env.PIN || !safeEqual(request.headers.get('X-Pin') || '', env.PIN)) {
        await new Promise((r) => setTimeout(r, 800)) // slow down guessing
        return json({ error: 'Wrong PIN' }, 401, cors)
      }

      if (url.pathname === '/api/dates' && request.method === 'GET') {
        const { results } = await env.DB.prepare(
          'SELECT * FROM dates ORDER BY date, time',
        ).all()
        const feedUrl = env.FEED_TOKEN ? `${url.origin}/cal/${env.FEED_TOKEN}.ics` : null
        return json({ dates: results, feedUrl }, 200, cors)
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
        return json({ date: entry }, 201, cors)
      }

      const del = url.pathname.match(/^\/api\/dates\/([\w-]+)$/)
      if (del && request.method === 'DELETE') {
        await env.DB.prepare('DELETE FROM dates WHERE id = ?').bind(del[1]).run()
        return json({ ok: true }, 200, cors)
      }

      return json({ error: 'Not found' }, 404, cors)
    } catch (err) {
      console.error(err)
      return json({ error: 'Server error' }, 500, cors)
    }
  },
}

// ---------------------------------------------------------------------------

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

// ---- iCalendar ------------------------------------------------------------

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
      // "Floating" local times: shows at the same clock time on any phone.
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
  // Pure calendar math (no timezone) so floating times stay floating.
  const [y, mo, da] = date.split('-').map(Number)
  const [h, mi] = time.split(':').map(Number)
  const t = new Date(Date.UTC(y, mo - 1, da, h + hours, mi))
  const p = (n) => String(n).padStart(2, '0')
  return `${t.getUTCFullYear()}${p(t.getUTCMonth() + 1)}${p(t.getUTCDate())}T${p(t.getUTCHours())}${p(t.getUTCMinutes())}00`
}

function esc(s) {
  return s.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n')
}

// Fold lines at 75 bytes without splitting multi-byte characters (RFC 5545).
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
