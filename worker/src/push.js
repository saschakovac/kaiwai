const enc = new TextEncoder()

export function b64urlEncode(bytes) {
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)
  let bin = ''
  for (let i = 0; i < arr.length; i++) bin += String.fromCharCode(arr[i])
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export function b64urlDecode(str) {
  const pad = '='.repeat((4 - (str.length % 4)) % 4)
  const bin = atob(str.replace(/-/g, '+').replace(/_/g, '/') + pad)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

function concat(...arrays) {
  const total = arrays.reduce((n, a) => n + a.length, 0)
  const out = new Uint8Array(total)
  let off = 0
  for (const a of arrays) {
    out.set(a, off)
    off += a.length
  }
  return out
}

export async function getOrCreateVapid(db) {
  let row = await db.prepare("SELECT value FROM meta WHERE key = 'vapid_jwk'").first()
  if (!row) {
    const pair = await crypto.subtle.generateKey(
      { name: 'ECDSA', namedCurve: 'P-256' },
      true,
      ['sign', 'verify'],
    )
    const jwk = await crypto.subtle.exportKey('jwk', pair.privateKey)
    await db
      .prepare("INSERT OR IGNORE INTO meta (key, value) VALUES ('vapid_jwk', ?)")
      .bind(JSON.stringify(jwk))
      .run()
    row = await db.prepare("SELECT value FROM meta WHERE key = 'vapid_jwk'").first()
  }
  const jwk = JSON.parse(row.value)
  const privateKey = await crypto.subtle.importKey(
    'jwk',
    jwk,
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign'],
  )
  const pubRaw = concat(new Uint8Array([0x04]), b64urlDecode(jwk.x), b64urlDecode(jwk.y))
  return { privateKey, publicKey: b64urlEncode(pubRaw) }
}

async function makeVapidAuth(endpoint, vapid, subject) {
  const origin = new URL(endpoint).origin
  const header = b64urlEncode(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })))
  const claims = b64urlEncode(
    enc.encode(
      JSON.stringify({
        aud: origin,
        exp: Math.floor(Date.now() / 1000) + 12 * 3600,
        sub: subject,
      }),
    ),
  )
  const unsigned = `${header}.${claims}`
  const sig = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    vapid.privateKey,
    enc.encode(unsigned),
  )
  return `vapid t=${unsigned}.${b64urlEncode(sig)}, k=${vapid.publicKey}`
}

async function hkdf(salt, ikm, info, lengthBytes) {
  const key = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits'])
  const bits = await crypto.subtle.deriveBits(
    { name: 'HKDF', hash: 'SHA-256', salt, info },
    key,
    lengthBytes * 8,
  )
  return new Uint8Array(bits)
}

export async function encryptPushPayload(payloadText, p256dh, auth) {
  const uaPublic = b64urlDecode(p256dh)
  const authSecret = b64urlDecode(auth)
  const salt = crypto.getRandomValues(new Uint8Array(16))

  const asPair = await crypto.subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    ['deriveBits'],
  )
  const asPublic = new Uint8Array(await crypto.subtle.exportKey('raw', asPair.publicKey))
  const uaKey = await crypto.subtle.importKey(
    'raw',
    uaPublic,
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    [],
  )
  const shared = new Uint8Array(
    await crypto.subtle.deriveBits({ name: 'ECDH', public: uaKey }, asPair.privateKey, 256),
  )

  const keyInfo = concat(enc.encode('WebPush: info\0'), uaPublic, asPublic)
  const ikm = await hkdf(authSecret, shared, keyInfo, 32)
  const cek = await hkdf(salt, ikm, enc.encode('Content-Encoding: aes128gcm\0'), 16)
  const nonce = await hkdf(salt, ikm, enc.encode('Content-Encoding: nonce\0'), 12)

  const aesKey = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt'])
  const padded = concat(enc.encode(payloadText), new Uint8Array([2]))
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, aesKey, padded),
  )

  const rs = new Uint8Array([0x00, 0x00, 0x10, 0x00])
  const idlen = new Uint8Array([asPublic.length])
  return concat(salt, rs, idlen, asPublic, ciphertext)
}

export async function sendWebPush(sub, payloadObj, vapid, subject = 'mailto:kaiwai@users.noreply.github.com') {
  const body = await encryptPushPayload(JSON.stringify(payloadObj), sub.p256dh, sub.auth)
  const authHeader = await makeVapidAuth(sub.endpoint, vapid, subject)
  const res = await fetch(sub.endpoint, {
    method: 'POST',
    headers: {
      Authorization: authHeader,
      'Content-Encoding': 'aes128gcm',
      'Content-Type': 'application/octet-stream',
      TTL: '86400',
      Urgency: 'high',
    },
    body,
  })
  return res.status
}

export async function broadcastPush(db, payloadObj) {
  const { results } = await db.prepare('SELECT endpoint, p256dh, auth FROM push_subscriptions').all()
  if (!results.length) return
  const vapid = await getOrCreateVapid(db)
  await Promise.all(
    results.map(async (sub) => {
      try {
        const status = await sendWebPush(sub, payloadObj, vapid)
        if (status === 404 || status === 410) {
          await db.prepare('DELETE FROM push_subscriptions WHERE endpoint = ?').bind(sub.endpoint).run()
        }
      } catch (err) {
        console.error('push failed', err)
      }
    }),
  )
}
