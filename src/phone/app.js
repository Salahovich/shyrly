const $ = (id) => document.getElementById(id)
const KEY = 'shyrly-key'
/** Files picked on this page, kept until the computer accepts them. */
const picked = new Map()
const uploads = new Map()
let version = ''
let view
let problem

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props)
  node.append(...children.filter((child) => child !== undefined && child !== ''))
  return node
}

async function api(method, path, body) {
  const key = localStorage.getItem(KEY)
  const response = await fetch(`/api/${path}`, {
    method,
    headers: { ...(key && { authorization: `Bearer ${key}` }) },
    body: body && JSON.stringify(body),
  })
  const data = await response.json()
  if (!response.ok) throw Object.assign(new Error(data.error), { status: response.status })
  return data
}

function describePhone() {
  const agent = navigator.userAgent
  if (/iPhone/.test(agent)) return { name: 'iPhone', platform: 'ios' }
  // iPads introduce themselves as Macs.
  if (/iPad/.test(agent) || (/Macintosh/.test(agent) && navigator.maxTouchPoints > 1)) {
    return { name: 'iPad', platform: 'ios' }
  }
  if (/Android/.test(agent)) {
    return { name: /Mobile/.test(agent) ? 'Android phone' : 'Android tablet', platform: 'android' }
  }
  return { name: 'Browser', platform: 'web' }
}

const units = ['KB', 'MB', 'GB', 'TB']
function formatBytes(bytes) {
  if (bytes < 1000) return `${bytes} B`
  let value = bytes / 1000
  let unit = 0
  while (value >= 999.5 && unit < units.length - 1) {
    value /= 1000
    unit++
  }
  return `${value < 10 ? value.toFixed(1) : Math.round(value)} ${units[unit]}`
}

function showMessage(title, text) {
  $('message').hidden = false
  $('message-title').textContent = title
  $('message-text').textContent = text
}

function statusText({ toPhone, status, error, doneBytes, totalBytes }) {
  const { computer } = view
  if (status === 'waiting') return toPhone ? '' : `Waiting for ${computer} to accept`
  if (status === 'active') {
    return toPhone ? '' : `${formatBytes(doneBytes)} of ${formatBytes(totalBytes)}`
  }
  if (status === 'done') return toPhone ? 'Saved' : 'Sent'
  if (status === 'declined') return toPhone ? 'You declined this' : `${computer} declined`
  if (status === 'cancelled') return 'Cancelled'
  return error ?? 'Failed'
}

function renderItem(item) {
  const name = item.kind === 'folder' ? `${item.name}.zip` : item.name
  const loading = item.sentBytes > 0 && !item.saved
  const size = loading
    ? `${formatBytes(item.sentBytes)} of ${formatBytes(item.size)}`
    : formatBytes(item.size)
  const row = el(
    'li',
    {},
    el('div', { className: 'item' }, el('span', { className: 'name', textContent: name }), el('small', { textContent: size })),
  )
  if (item.url) {
    const label = item.saved ? 'Save again' : 'Save'
    const save = el('a', { className: item.saved ? 'link' : 'primary small', href: item.url, download: name, textContent: label })
    save.setAttribute('aria-label', `${label} ${name}`)
    row.append(save)
  }
  return row
}

function renderTransfer(transfer) {
  const { id, toPhone, status, items, doneBytes, totalBytes } = transfer
  const open = status === 'waiting' || status === 'active'
  const card = el('article', { className: toPhone ? 'incoming' : 'outgoing' })
  card.dataset.status = status
  card.dataset.id = id
  const shown = items.slice(0, toPhone ? items.length : 5)
  card.append(el('ul', {}, ...shown.map(renderItem)))
  if (shown.length < items.length) {
    card.append(el('small', { textContent: `and ${items.length - shown.length} more` }))
  }
  if (status === 'active') card.append(el('progress', { max: 1, value: totalBytes ? doneBytes / totalBytes : 0 }))
  const line = el('p', { className: 'line' }, el('span', { textContent: statusText(transfer) }))
  if (open) {
    const label = toPhone && status === 'waiting' && doneBytes === 0 ? 'Decline' : 'Cancel'
    line.append(el('button', { className: 'link', textContent: label, onclick: () => cancel(id) }))
  }
  card.append(line)
  return card
}

function render() {
  $('status').textContent = problem ?? (view?.encrypted ? 'Connected, encrypted' : 'Connected, not encrypted')
  $('status').dataset.problem = problem ? 'yes' : ''
  if (!view) return
  document.title = `${view.computer} - Shyrly`
  $('computer').textContent = view.computer
  $('actions').hidden = false
  $('rename').textContent = `Shown as ${view.name}`
  $('message').hidden = true
  if (view.transfers.length === 0) {
    showMessage('Nothing shared yet', `Files sent from ${view.computer} show up here. Keep this page open.`)
  }
  // Newest first, within reach of the thumb that scrolls.
  updateCards([...view.transfers].reverse())
}

/**
 * Updates cards in place. Replacing a button between touch and release would
 * swallow the tap, and progress arrives several times a second.
 */
function update(current, next) {
  if (current.nodeName !== next.nodeName) return current.replaceWith(next)
  if (current.nodeType === Node.TEXT_NODE) {
    if (current.data !== next.data) current.data = next.data
    return
  }
  for (const { name } of [...current.attributes]) if (!next.hasAttribute(name)) current.removeAttribute(name)
  for (const { name, value } of next.attributes) {
    if (current.getAttribute(name) !== value) current.setAttribute(name, value)
  }
  current.onclick = next.onclick
  const wanted = [...next.childNodes]
  while (current.childNodes.length > wanted.length) current.lastChild.remove()
  wanted.forEach((child, index) => {
    const existing = current.childNodes[index]
    if (existing) update(existing, child)
    else current.append(child)
  })
}

function updateCards(transfers) {
  const list = $('transfers')
  const existing = new Map([...list.children].map((card) => [card.dataset.id, card]))
  transfers.forEach((transfer, index) => {
    const next = renderTransfer(transfer)
    const card = existing.get(transfer.id)
    existing.delete(transfer.id)
    if (card) update(card, next)
    if (list.children[index] !== (card ?? next)) list.insertBefore(card ?? next, list.children[index] ?? null)
  })
  existing.forEach((card) => card.remove())
}

function cancel(id) {
  picked.delete(id)
  uploads.get(id)?.abort()
  api('POST', `cancel/${id}`).catch(() => {})
}

function put(id, index, file) {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest()
    uploads.set(id, request)
    request.open('PUT', `/api/upload/${id}/${index}`)
    request.setRequestHeader('authorization', `Bearer ${localStorage.getItem(KEY)}`)
    request.onload = () => (request.status === 200 ? resolve() : reject(new Error('Refused')))
    request.onerror = request.onabort = () => reject(new Error('Interrupted'))
    request.send(file)
  })
}

async function upload(id, files) {
  try {
    for (const [index, file] of files.entries()) await put(id, index, file)
  } catch {
    // The computer reports how the transfer ended.
  } finally {
    uploads.delete(id)
  }
}

function startAccepted() {
  for (const { id, status } of view.transfers) {
    const files = picked.get(id)
    if (!files || status === 'waiting') continue
    picked.delete(id)
    if (status === 'active') void upload(id, files)
  }
}

$('send').onclick = () => $('files').click()
$('files').onchange = async () => {
  const files = [...$('files').files]
  $('files').value = ''
  if (files.length === 0) return
  try {
    const { id } = await api('POST', 'offer', {
      files: files.map(({ name, size }) => ({ path: name, size })),
      items: files.map(({ name, size }) => ({ name, kind: 'file', size, fileCount: 1 })),
    })
    picked.set(id, files)
    if (view) startAccepted()
  } catch (error) {
    alert(error.status ? error.message : 'The computer did not answer. Try again.')
  }
}

$('rename').onclick = async () => {
  const name = prompt('Name for this phone', view.name)
  if (name?.trim()) await api('POST', 'name', { name }).catch(() => {})
}

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function pair() {
  const code = location.hash.slice(1)
  if (!code) return
  // Keeps the code out of the history and away from a reload.
  history.replaceState(null, '', '/')
  try {
    const { key } = await api('POST', 'pair', { code, ...describePhone() })
    if (key) localStorage.setItem(KEY, key)
  } catch (error) {
    // A phone that already has a key can carry on without the code.
    if (!localStorage.getItem(KEY)) throw error
  }
}

async function follow() {
  for (;;) {
    try {
      const update = await api('GET', `state?v=${version}`)
      problem = undefined
      const changed = version !== update.version
      version = update.version
      view = update.view
      if (changed || $('status').dataset.problem) render()
      startAccepted()
      await pause(150)
    } catch (error) {
      if (error.status === 401) {
        localStorage.removeItem(KEY)
        throw error
      }
      problem = 'Reconnecting'
      version = ''
      render()
      await pause(1500)
    }
  }
}

async function start() {
  try {
    await pair()
    if (!localStorage.getItem(KEY)) throw Object.assign(new Error(), { status: 401 })
    await follow()
  } catch (error) {
    $('actions').hidden = true
    $('transfers').replaceChildren()
    $('status').textContent = 'Not connected'
    showMessage(
      'Connect this phone',
      error.message && error.status === 403
        ? error.message
        : 'In Shyrly on your computer, choose Connect phone and scan the code.',
    )
  }
}

// Scanning a new code while the page is open only changes the part after #.
addEventListener('hashchange', () => location.hash.length > 1 && location.reload())
void start()
