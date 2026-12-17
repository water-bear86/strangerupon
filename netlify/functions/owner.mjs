import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { getDatabase } from '@netlify/database'
import {
  generateRegistrationOptions, verifyRegistrationResponse,
  generateAuthenticationOptions, verifyAuthenticationResponse
} from '@simplewebauthn/server'
import { readJson, reply } from '../../receipt-request.mjs'

export const config = {
  path: '/api/owner',
  method: 'POST',
  rateLimit: { action: 'rate_limit', aggregateBy: 'ip', windowSize: 60, windowLimit: 15 }
}

const denied = () => reply({ error: 'Owner authentication failed. Try your security key again.' }, 403)
const hash = value => createHash('sha256').update(value).digest()
const bearer = req => /^Bearer ([a-f0-9]{64})$/i.exec(req.headers.get('authorization') || '')?.[1]

// Existing security keys are scoped to this legacy relying-party hostname.
// The rebrand keeps the private queue here; changing it would invalidate sign-in.
export async function handleOwner(req, connect, env, origin = 'https://strangerupon.online') {
  const data = await readJson(req)
  if (data instanceof Response) return data
  if (new URL(req.url).origin !== origin || !['prepare', 'begin', 'finish'].includes(data.action)) return denied()
  const rpID = new URL(origin).hostname
  try {
    const { sql } = connect()
    const [owner] = await sql`SELECT credential_id, public_key, sign_count FROM ticket_owner`
    const key = bearer(req)
    // Only the local launcher sees the long-lived Keychain secret. Exchange it
    // for permission to pair one key, never for permission to read reports.
    if (data.action === 'prepare') {
      if (!key || !/^[a-f0-9]{64}$/i.test(env.TICKET_SETUP_SHA256) ||
          !timingSafeEqual(hash(key), Buffer.from(env.TICKET_SETUP_SHA256, 'hex'))) return denied()
      if (owner) return reply({ paired: true })
      const grant = randomBytes(32).toString('hex')
      await sql`WITH expired AS (DELETE FROM ticket_challenges WHERE expires_at <= now())
        INSERT INTO ticket_challenges (challenge, enrolling, expires_at)
        VALUES (${'pair:' + hash(grant).toString('hex')}, true, now() + interval '10 minutes')`
      return reply({ grant })
    }
    const approval = !owner && key ? 'pair:' + hash(key).toString('hex') : null
    if (!owner) {
      if (!approval) return data.action === 'begin' && !req.headers.has('authorization')
        ? reply({ setup: true }) : denied()
      const [active] = await sql`SELECT 1 FROM ticket_challenges
        WHERE challenge = ${approval} AND enrolling AND expires_at > now()`
      if (!active) return denied()
    }
    if (data.action === 'begin') {
      const options = owner
        ? await generateAuthenticationOptions({
            rpID, timeout: 100000, userVerification: 'required', allowCredentials: [{ id: owner.credential_id }]
          })
        : await generateRegistrationOptions({
            rpID, rpName: 'StrangerLinks', userName: 'Queue owner', timeout: 100000,
            preferredAuthenticatorType: 'securityKey', attestationType: 'none',
            authenticatorSelection: { residentKey: 'discouraged', userVerification: 'required' }
          })
      // Bind enrollment challenges to the particular Mac-approved pairing.
      const challenge = owner ? options.challenge : approval + ':' + options.challenge
      await sql`WITH expired AS (DELETE FROM ticket_challenges WHERE expires_at <= now())
        INSERT INTO ticket_challenges (challenge, enrolling) VALUES (${challenge}, ${!owner})`
      return reply({ options, setup: !owner })
    }
    if (typeof data.challenge !== 'string' || !/^[\w-]{43}$/.test(data.challenge) || !data.credential) return denied()
    const challenge = owner ? data.challenge : approval + ':' + data.challenge
    const [used] = await sql`DELETE FROM ticket_challenges
      WHERE challenge = ${challenge} AND enrolling = ${!owner} AND expires_at > now() RETURNING challenge`
    if (!used) return denied()
    const verification = {
      response: data.credential, expectedOrigin: origin, expectedRPID: rpID,
      expectedChallenge: data.challenge, requireUserVerification: true
    }
    if (!owner) {
      const result = await verifyRegistrationResponse(verification).catch(() => null)
      if (!result?.verified || result.registrationInfo.credentialDeviceType !== 'singleDevice' ||
          data.credential.authenticatorAttachment === 'platform') return denied()
      const { id, publicKey, counter } = result.registrationInfo.credential
      const [added] = await sql`WITH consumed AS (
          DELETE FROM ticket_challenges WHERE challenge = ${approval} AND enrolling AND expires_at > now()
          RETURNING challenge
        )
        INSERT INTO ticket_owner (credential_id, public_key, sign_count)
        SELECT ${id}, ${Buffer.from(publicKey).toString('base64url')}, ${counter} FROM consumed
        ON CONFLICT DO NOTHING RETURNING singleton`
      return added ? reply({ enrolled: true }) : denied()
    }
    if (data.credential.id !== owner.credential_id) return denied()
    const result = await verifyAuthenticationResponse({
      ...verification, credential: {
        id: owner.credential_id, publicKey: Buffer.from(owner.public_key, 'base64url'), counter: Number(owner.sign_count)
      }
    }).catch(() => null)
    if (!result?.verified || result.authenticationInfo.credentialDeviceType !== 'singleDevice') return denied()
    const token = randomBytes(32).toString('hex')
    const [started] = await sql`UPDATE ticket_owner SET sign_count = ${result.authenticationInfo.newCounter},
        session_hash = ${hash(token).toString('hex')}, session_until = now() + interval '15 minutes'
      WHERE credential_id = ${owner.credential_id} AND sign_count = ${owner.sign_count} RETURNING singleton`
    return started ? reply({ token }) : denied()
  } catch {
    return reply({ error: 'Couldn’t reach the owner queue. Try again.' }, 503)
  }
}

export default function handler(req) {
  return handleOwner(req, getDatabase, process.env)
}
