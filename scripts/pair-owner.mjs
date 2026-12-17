import { execFileSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'

// Preserve both the registered security-key origin and existing Keychain entry.
const origin = 'https://strangerupon.online'
const validKey = key => typeof key === 'string' && /^[a-f0-9]{64}$/.test(key)

export async function preparePairing(key, send = fetch) {
  if (!validKey(key)) throw new Error('Missing owner credential.')
  const response = await send(origin + '/api/owner', {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(12000),
    headers: { Origin: origin, Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'prepare' })
  })
  if (!response.ok) throw new Error('Owner verification failed.')
  const { paired, grant } = await response.json()
  if (paired === true) return origin + '/queue/'
  if (!validKey(grant) || grant === key) throw new Error('Invalid pairing response.')
  return origin + '/queue/#pair=' + grant
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const key = execFileSync('/usr/bin/security', [
      'find-generic-password', '-s', 'StrangerUpon Ticket Queue', '-a', 'owner', '-w'
    ], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
    const url = await preparePairing(key)
    // Pass the temporary link through stdin. Keep it out of shell history,
    // process arguments, clipboard, and logs. Use the normal system browser.
    execFileSync('/usr/bin/osascript', ['-l', 'JavaScript', '-e', `
      ObjC.import('AppKit')
      const input = $.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile
      const url = $.NSURL.URLWithString($.NSString.alloc.initWithDataEncoding(input, $.NSUTF8StringEncoding))
      if (!$.NSWorkspace.sharedWorkspace.openURL(url)) throw Error('Browser unavailable')
    `], { input: url, stdio: ['pipe', 'ignore', 'ignore'] })
    console.log('Opened the private queue in your default browser.')
  } catch {
    console.error('Could not open the queue. Check the owner Keychain entry and the site connection.')
    process.exitCode = 1
  }
}
