// Clerk's OAuth Device Authorization Grant (RFC 8628), used to link a Telegram account to a
// Clerk user: we ask Clerk for a short user code and a link, the user opens the link and
// approves, and polling the token endpoint then tells us which Clerk user approved.
// Docs: https://clerk.com/docs/guides/configure/auth-strategies/oauth/device-authorization-grant
//
// The OAuth application ("Nexino Telegram") is a confidential client with the device grant
// enabled, created with the Clerk CLI. Its credentials are CLERK_OAUTH_CLIENT_ID and
// CLERK_OAUTH_CLIENT_SECRET.

const DEVICE_CODE_GRANT = 'urn:ietf:params:oauth:grant-type:device_code'

export type DeviceAuthorization = {
  // Secret: only used to poll. Never show it to the user.
  device_code: string
  user_code: string
  verification_uri: string
  verification_uri_complete?: string
  expires_in: number
  interval: number
}

export type PollResult =
  | { status: 'approved'; clerkUserId: string; email?: string }
  | { status: 'pending' }
  // Clerk asked us to poll less often.
  | { status: 'slow_down' }
  | { status: 'denied' }
  | { status: 'expired' }

type Metadata = {
  issuer: string
  device_authorization_endpoint?: string
  token_endpoint: string
}

function requireEnv(name: string) {
  const value = process.env[name]
  if (!value) throw new Error(`${name} is not set in this environment`)
  return value
}

// The Frontend API host is encoded in the publishable key: pk_test_<base64("host$")>.
function frontendApiUrl() {
  const encoded = requireEnv('CLERK_PUBLISHABLE_KEY').split('_')[2] ?? ''
  const host = Buffer.from(encoded, 'base64').toString('utf8').replace(/\$$/, '')
  if (!host) throw new Error('CLERK_PUBLISHABLE_KEY is not a valid publishable key')
  return `https://${host}`
}

let metadata: Promise<Metadata> | undefined

// Clerk advertises its endpoints in its OpenID metadata; use those rather than building URLs.
function clerkMetadata() {
  metadata ??= fetch(`${frontendApiUrl()}/.well-known/openid-configuration`)
    .then(async (res) => {
      if (!res.ok) throw new Error(`Clerk OpenID metadata request failed with HTTP ${res.status}`)
      const data = (await res.json()) as Metadata
      if (!data.device_authorization_endpoint) {
        throw new Error('Clerk does not advertise device authorization for this instance')
      }
      return data
    })
    .catch((err) => {
      metadata = undefined
      throw err
    })
  return metadata
}

async function postForm(url: string, body: Record<string, string>) {
  const clientId = requireEnv('CLERK_OAUTH_CLIENT_ID')
  const clientSecret = requireEnv('CLERK_OAUTH_CLIENT_SECRET')
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Authorization: `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString('base64')}`,
    },
    body: new URLSearchParams({ client_id: clientId, ...body }),
  })
  return { status: res.status, data: (await res.json().catch(() => ({}))) as Record<string, unknown> }
}

// Starts a request. `openid` tells us who approved; `email` adds their address to the ID
// token so the bot can say which account was connected.
export async function startDeviceAuthorization(): Promise<DeviceAuthorization> {
  const { device_authorization_endpoint } = await clerkMetadata()
  const { status, data } = await postForm(device_authorization_endpoint!, { scope: 'openid email' })
  if (status !== 200 || typeof data.device_code !== 'string') {
    throw new Error(`Clerk device authorization failed (HTTP ${status}): ${String(data.error ?? 'unknown error')}`)
  }
  return data as unknown as DeviceAuthorization
}

// Asks once whether the user has approved yet.
export async function pollDeviceAuthorization(deviceCode: string): Promise<PollResult> {
  const { issuer, token_endpoint } = await clerkMetadata()
  const { status, data } = await postForm(token_endpoint, {
    grant_type: DEVICE_CODE_GRANT,
    device_code: deviceCode,
  })

  if (status === 200 && typeof data.id_token === 'string') {
    return { status: 'approved', ...identityOf(data.id_token, issuer) }
  }
  switch (data.error) {
    case 'authorization_pending':
      return { status: 'pending' }
    case 'slow_down':
      return { status: 'slow_down' }
    case 'access_denied':
      return { status: 'denied' }
    case 'expired_token':
      return { status: 'expired' }
    default:
      throw new Error(`Clerk token request failed (HTTP ${status}): ${String(data.error ?? 'no id_token')}`)
  }
}

// The ID token's `sub` is the Clerk user id, and `email` their address (thanks to the
// email scope). The token came straight from Clerk's token endpoint over TLS, so checking
// its issuer and audience is enough here (OpenID Connect Core 3.1.3.7); the signature would
// need checking if it reached us any other way.
function identityOf(idToken: string, issuer: string) {
  const payload = JSON.parse(Buffer.from(idToken.split('.')[1] ?? '', 'base64url').toString('utf8')) as {
    iss?: string
    aud?: string | string[]
    sub?: string
    email?: string
  }
  const audiences = Array.isArray(payload.aud) ? payload.aud : [payload.aud]
  if (payload.iss !== issuer || !audiences.includes(process.env.CLERK_OAUTH_CLIENT_ID)) {
    throw new Error('Clerk ID token has an unexpected issuer or audience')
  }
  if (!payload.sub?.startsWith('user_')) throw new Error('Clerk ID token has no user id')
  return { clerkUserId: payload.sub, email: payload.email }
}
