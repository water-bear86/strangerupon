import { createPublicKey, verify } from 'node:crypto'
import { getDatabase } from '@netlify/database'
import { reply } from '../../receipt-request.mjs'
import { linkDiscord, alertOwner } from '../../tickets.mjs'

export const config = { path: '/api/discord', method: 'POST' }

async function verifiedInteraction(req, publicKey) {
  const time = req.headers.get('x-signature-timestamp')
  const signature = req.headers.get('x-signature-ed25519')
  if (req.method !== 'POST' || !/^[a-f0-9]{64}$/i.test(publicKey) || !/^[a-f0-9]{128}$/i.test(signature) ||
      !/^\d{10}$/.test(time) || Math.abs(Date.now() - Number(time) * 1000) > 300000 ||
      Number(req.headers.get('content-length')) > 65536) return null
  try {
    const body = Buffer.from(await req.arrayBuffer())
    if (body.length > 65536) return null
    const key = createPublicKey({
      key: Buffer.from('302a300506032b6570032100' + publicKey, 'hex'), format: 'der', type: 'spki'
    })
    if (!verify(null, Buffer.concat([Buffer.from(time), body]), key, Buffer.from(signature, 'hex'))) return null
    return JSON.parse(body)
  } catch {
    return null
  }
}

// Ephemeral acknowledgements only. No report data or code is ever echoed.
const privateReply = content => reply({ type: 4, data: { flags: 64, allowed_mentions: { parse: [] }, content } })

export async function handleDiscord(req, context, connect, env) {
  const event = await verifiedInteraction(req, env.DISCORD_PUBLIC_KEY)
  if (!event) return reply({ error: 'Invalid signature.' }, 401)
  if (event.type === 1) return reply({ type: 1 })
  if (event.type !== 2 || event.data?.name !== 'claim' ||
      !env.DISCORD_APPLICATION_ID || event.application_id !== env.DISCORD_APPLICATION_ID ||
      !env.DISCORD_GUILD_ID || event.guild_id !== env.DISCORD_GUILD_ID ||
      !env.DISCORD_TICKET_CHANNEL_ID || event.channel_id !== env.DISCORD_TICKET_CHANNEL_ID) {
    return privateReply('Use /claim in the StrangerLinks ticket channel.')
  }
  const option = event.data.options?.[0]
  const number = option?.name === 'number' && option.type === 3 && typeof option.value === 'string'
    ? option.value.trim().toLowerCase() : ''
  try {
    const linked = await linkDiscord(connect().sql, number, event.member?.user)
    if (!linked) return privateReply('That number is invalid, already claimed or expired. Keep it out of chat.')
    if (linked === 'linked') alertOwner(context, true, env)
    return privateReply('Ticket claimed. The StrangerLinks owner can now follow up by DM. Please allow direct messages.')
  } catch {
    return privateReply('Couldn’t claim your ticket right now. Try /claim again in a minute.')
  }
}

export default function handler(req, context) {
  return handleDiscord(req, context, getDatabase, process.env)
}
