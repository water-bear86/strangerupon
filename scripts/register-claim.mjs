import { pathToFileURL } from 'node:url'

export async function registerClaim(env, send = fetch) {
  const { DISCORD_APPLICATION_ID: app, DISCORD_GUILD_ID: guild, DISCORD_BOT_TOKEN: token } = env
  if (!/^\d{17,20}$/.test(app) || !/^\d{17,20}$/.test(guild) || !token) {
    throw new Error('Set DISCORD_APPLICATION_ID, DISCORD_GUILD_ID and DISCORD_BOT_TOKEN in your shell.')
  }
  const response = await send('https://discord.com/api/v10/applications/' + app + '/guilds/' + guild + '/commands', {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000),
    headers: { Authorization: 'Bot ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      type: 1, name: 'claim', description: 'Privately request a DM about your StrangerLinks ticket',
      options: [{ type: 3, name: 'number', description: 'Your private ticket number', required: true,
        min_length: 32, max_length: 32 }]
    })
  })
  if (!response.ok) throw new Error('Discord registration failed with HTTP ' + response.status)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await registerClaim(process.env)
  console.log('Registered /claim for this Discord server.')
}
