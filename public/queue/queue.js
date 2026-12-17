const byId = id => document.getElementById(id)
const unlock = byId('unlock')
const filters = byId('filters')
const view = byId('view')
const reference = byId('reference')
const inbox = byId('inbox')
const rows = byId('rows')
const notice = byId('notice')
const previous = byId('previous')
const next = byId('next-page')
let token = ''
let page = 0
let request
let idle
const unlockButton = unlock.querySelector('button')

// Keep the short-lived approval only in this page. The Mac has already
// verified the owner. Anyone arriving via the regular URL can only sign in.
let grant = ''
if (location.hash.startsWith('#pair=')) {
  grant = /^#pair=([a-f0-9]{64})$/.exec(location.hash)?.[1] || ''
  history.replaceState(null, '', location.pathname)
  if (grant) {
    unlockButton.textContent = 'Connect security key'
    notice.textContent = 'Your Mac approved pairing. Follow the browser prompts to connect your key and sign in.'
  }
}

async function send(body, signal, key = token, endpoint = 'tickets') {
  const headers = { 'Content-Type': 'application/json' }
  if (key) headers.Authorization = 'Bearer ' + key
  const res = await fetch('/api/' + endpoint, {
    method: 'POST', credentials: 'omit', referrerPolicy: 'strict-origin', redirect: 'error', signal,
    headers, body: JSON.stringify(body), keepalive: body.action === 'lock'
  })
  if (res.status === 403) throw new Error('Owner access required.')
  if (res.status === 429) throw new Error('Please wait a minute and retry.')
  if (!res.ok) throw new Error('Couldn’t load the queue. Try again.')
  return res.json()
}

function lock() {
  request?.abort()
  clearTimeout(idle)
  request = null
  if (token) send({ action: 'lock' }, AbortSignal.timeout(5000)).catch(() => {})
  token = ''
  page = 0
  grant = ''
  filters.reset()
  rows.replaceChildren()
  inbox.hidden = true
  unlock.hidden = false
  notice.textContent = ''
  unlockButton.textContent = 'Unlock with security key'
  unlockButton.disabled = false
  unlockButton.focus()
}

function resetTimer() {
  clearTimeout(idle)
  if (token) idle = setTimeout(lock, 15 * 60000)
}
window.addEventListener('pagehide', lock)
window.addEventListener('pointerdown', resetTimer)
window.addEventListener('keydown', resetTimer)
byId('lock').addEventListener('click', lock)

function element(tag, text, style) {
  const node = document.createElement(tag)
  node.textContent = text
  if (style) node.className = style
  return node
}

function ticket(row) {
  const item = document.createElement('article')
  if (row.category === 'child_safety') item.className = 'urgent'
  item.append(
    element('p', row.reference + ' · ' + new Date(row.created_at).toLocaleString(), 'meta'),
    element('h2', row.label),
    element('p', row.site_report ? 'Link quarantined' + (row.host ? ' on ' + row.host : '') + '.' : row.message, 'detail')
  )
  if (row.discord_user) {
    item.append(element('p', 'DM @' + row.discord_username + ' on Discord · User ID ' + row.discord_user))
  } else {
    item.append(element('p', row.opted_in ? 'Waiting for a Discord claim' : 'No follow-up', 'meta'))
  }
  const controls = document.createElement('form')
  controls.className = 'controls'
  const select = document.createElement('select')
  select.setAttribute('aria-label', 'Status for ' + row.reference)
  for (const [value, label] of [['open', 'Open'], ['reviewing', 'In review'], ['resolved', 'Resolved']]) {
    select.add(new Option(label, value, false, value === row.status))
  }
  controls.append(select, element('button', 'Save status'))
  controls.addEventListener('submit', event => {
    event.preventDefault()
    load(page, { action: 'status', reference: row.reference, status: select.value })
  })
  item.append(controls)
  return item
}

async function load(targetPage, change) {
  request?.abort()
  const current = request = new AbortController()
  const signal = AbortSignal.any([current.signal, AbortSignal.timeout(15000)])
  notice.textContent = change ? 'Saving…' : 'Loading…'
  try {
    if (change) await send(change, signal)
    const data = await send({ action: 'list', resolved: view.value === 'resolved', page: targetPage,
      reference: reference.value.trim().toUpperCase() }, signal)
    if (current !== request) return
    if (targetPage && !data.tickets.length) return load(targetPage - 1)
    rows.replaceChildren(...data.tickets.map(ticket))
    page = targetPage
    previous.hidden = !page
    next.hidden = !data.more
    unlock.hidden = true
    inbox.hidden = false
    notice.textContent = !data.tickets.length ? 'No tickets here.' : change ? 'Status saved.' : ''
    resetTimer()
  } catch (error) {
    if (current !== request) return
    if (inbox.hidden || error.message === 'Owner access required.') lock()
    notice.textContent = error.constructor === Error ? error.message : 'Queue unavailable. Try again.'
  }
}

async function authenticate(current) {
  const signal = AbortSignal.any([current.signal, AbortSignal.timeout(120000)])
  const { setup, options } = await send({ action: 'begin' }, signal, grant, 'owner')
  if (request !== current) return
  if (setup && !options) {
    notice.textContent = 'This queue needs a security key. Start pairing from the owner’s Mac.'
    return
  }
  if (!setup) grant = ''
  notice.textContent = setup ? 'Touch your security key to connect it.' : 'Touch your security key to unlock your queue.'
  const credential = setup
    ? await navigator.credentials.create({ publicKey: PublicKeyCredential.parseCreationOptionsFromJSON(options), signal })
    : await navigator.credentials.get({
        publicKey: PublicKeyCredential.parseRequestOptionsFromJSON({ ...options, hints: ['security-key'] }), signal
      })
  const result = await send({ action: 'finish', credential, challenge: options.challenge }, signal, grant, 'owner')
  if (request !== current) return
  if (setup && result.enrolled) {
    grant = ''
    unlockButton.textContent = 'Unlock with security key'
    notice.textContent = 'Key connected. Confirm sign-in with the same key.'
    // Pairing alone never grants access. Obtain a signed assertion immediately.
    return authenticate(current)
  }
  if (!result.token) throw new Error('Owner access required.')
  token = result.token
  await load(0)
}

unlock.addEventListener('submit', async event => {
  event.preventDefault()
  if (unlockButton.disabled) return
  if (!window.PublicKeyCredential?.parseCreationOptionsFromJSON || !PublicKeyCredential.parseRequestOptionsFromJSON) {
    notice.textContent = 'Open this page in a current browser that supports security keys.'
    return
  }
  const current = request = new AbortController()
  unlockButton.disabled = true
  notice.textContent = 'Checking owner access…'
  try {
    await authenticate(current)
  } catch (error) {
    if (request !== current) return
    if (grant && error.message === 'Owner access required.') {
      notice.textContent = 'Pairing approval expired or was declined. Start pairing again from the owner’s Mac.'
    } else if (error.name === 'NotAllowedError' || error.name === 'AbortError') {
      notice.textContent = 'The browser stopped the key check. Choose your USB security key and try again.'
    } else {
      notice.textContent = error.constructor === Error ? error.message : 'Security key check incomplete. Try again.'
    }
  } finally {
    unlockButton.disabled = false
  }
})
filters.addEventListener('submit', event => {
  event.preventDefault()
  const ref = reference.value.trim().toUpperCase()
  if (ref && !/^SU-[A-F0-9]{12}$/.test(ref)) {
    notice.textContent = 'Use the full SU- reference or clear the field to show all.'
    return
  }
  load(0)
})
view.addEventListener('change', () => {
  reference.value = ''
  load(0)
})
byId('refresh').addEventListener('click', () => load(page))
previous.addEventListener('click', () => load(page - 1))
next.addEventListener('click', () => load(page + 1))
