const $ = (id) => document.getElementById(id)
const KEY = 'shyrly-key'
/** Files picked on this page, kept until they are sent. */
const picked = new Map()
/** Running requests by transfer. */
const uploads = new Map()
/** Requests for files this page already answered. */
const answered = new Set()
/** Files waiting in the composer, each with an id. */
let staged = []
let stagedCount = 0
/** The device files go to. Stays the same while it is away, so nothing goes to another one by surprise. */
let recipient
let sending = false
let version = ''
let view
let problem

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props)
  node.append(...children.filter((child) => child !== undefined && child !== ''))
  return node
}

/** An icon from the sprite in index.html. */
function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.setAttribute('class', 'icon')
  svg.setAttribute('aria-hidden', 'true')
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use')
  use.setAttribute('href', `#icon-${name}`)
  svg.append(use)
  return svg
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

const isOpen = ({ status }) => status === 'waiting' || status === 'active'
const isOffer = (transfer) => transfer.toPhone && isOpen(transfer)
const countFiles = (count) => (count === 1 ? '1 file' : `${count} files`)

function statusText({ toPhone, peer, status, error, doneBytes, totalBytes }) {
  if (status === 'waiting') return `Waiting for ${peer}. Keep this page open.`
  if (status === 'active') return `${formatBytes(doneBytes)} of ${formatBytes(totalBytes)}`
  if (status === 'done') return toPhone ? 'Saved' : 'Sent'
  if (status === 'declined') return toPhone ? 'You declined this' : `${peer} declined`
  if (status === 'cancelled') return error ?? 'Cancelled'
  return error ?? 'Failed'
}

/** Folders arrive as zip files. */
const savedName = ({ kind, name }) => (kind === 'folder' ? `${name}.zip` : name)

function renderSave(item, className) {
  const label = item.saved ? 'Save again' : 'Save'
  const name = savedName(item)
  const save = el('a', { className, href: item.url, download: name, textContent: label })
  save.setAttribute('aria-label', `${label} ${name}`)
  return save
}

const renderItem = (item, ...actions) =>
  el(
    'li',
    { className: actions.length > 0 ? 'item-savable' : '' },
    icon(item.kind === 'folder' ? 'folder' : 'file'),
    el('span', { className: 'item-name', textContent: savedName(item) }),
    el('span', { className: 'item-size', textContent: formatBytes(item.size) }),
    ...actions,
  )

const renderProgress = ({ doneBytes, totalBytes }) =>
  el('progress', { max: 1, value: totalBytes ? doneBytes / totalBytes : 0 })

/** Files another device wants to give to this phone. */
function renderOffer(transfer) {
  const { id, peer, items, fileCount, totalBytes, doneBytes } = transfer
  const [only] = items.length === 1 ? items : []
  const button = (item) => renderSave(item, item.saved ? 'text-button' : 'button button-primary')
  const card = el(
    'article',
    { className: 'offer' },
    el('h2', { textContent: `${peer} wants to send you ${countFiles(fileCount)}, ${formatBytes(totalBytes)}` }),
    el('ul', { className: 'items' }, ...items.map((item) => renderItem(item, ...(only || !item.url ? [] : [button(item)])))),
  )
  if (doneBytes > 0) card.append(renderProgress(transfer))
  const actions = el('div', { className: 'offer-actions' })
  if (doneBytes > 0) actions.append(el('span', { textContent: `${formatBytes(doneBytes)} of ${formatBytes(totalBytes)}` }))
  actions.append(
    el('button', { className: 'button', textContent: doneBytes > 0 ? 'Cancel' : 'Decline', onclick: () => cancel(id) }),
  )
  if (only?.url) actions.append(button(only))
  card.append(actions)
  card.dataset.id = id
  return card
}

const MAX_ITEMS = 5

function renderTransfer(transfer) {
  const { id, toPhone, peer, status, items } = transfer
  const shown = items.slice(0, MAX_ITEMS)
  const list = el(
    'ul',
    { className: 'items' },
    ...shown.map((item) => renderItem(item, ...(item.url ? [renderSave(item, 'text-button')] : []))),
  )
  if (shown.length < items.length) {
    list.append(el('li', { className: 'items-rest', textContent: `and ${items.length - shown.length} more` }))
  }
  const bubble = el('div', { className: 'bubble' }, list)
  if (status === 'active') bubble.append(renderProgress(transfer))
  const foot = el('footer', {}, el('span', { className: 'transfer-status', textContent: statusText(transfer) }))
  if (isOpen(transfer)) {
    foot.append(el('button', { className: 'text-button', textContent: 'Cancel', onclick: () => cancel(id) }))
  }
  const row = el('article', { className: 'transfer' }, el('h3', { textContent: `${toPhone ? 'From' : 'To'} ${peer}` }), bubble, foot)
  Object.assign(row.dataset, { id, status, direction: toPhone ? 'in' : 'out' })
  return row
}

const platforms = { win32: 'Windows', darwin: 'Mac', linux: 'Linux' }

function renderDevice({ id, name, kind, platform, through }) {
  const type = kind === 'phone' ? 'Phone' : (platforms[platform] ?? 'Computer')
  const button = el(
    'button',
    { className: 'device', onclick: () => choose(id) },
    icon(kind === 'phone' ? 'smartphone' : 'monitor'),
    el('span', { className: 'device-name', textContent: name }),
    el('span', { className: 'device-status', textContent: through ? `${type} through ${through}` : type }),
  )
  button.setAttribute('aria-pressed', String(id === recipient.id))
  const entry = el('li', {}, button)
  entry.dataset.id = id
  return entry
}

function choose(id) {
  recipient = view.devices.find((device) => device.id === id) ?? recipient
  render()
}

function renderChip({ id, file }) {
  const remove = el('button', { type: 'button', onclick: () => unstage(id) }, icon('x'))
  remove.setAttribute('aria-label', `Remove ${file.name}`)
  const chip = el(
    'li',
    { className: 'chip' },
    icon('file'),
    el('span', { className: 'chip-name', textContent: file.name }),
    el('span', { className: 'chip-size', textContent: formatBytes(file.size) }),
    remove,
  )
  chip.dataset.id = id
  return chip
}

function unstage(id) {
  staged = staged.filter((entry) => entry.id !== id)
  renderComposer()
}

function renderComposer() {
  const online = view.devices.some(({ id }) => id === recipient.id)
  const { name } = recipient
  $('hint').textContent = !online
    ? `${name} is offline. Choose another device.`
    : staged.length > 0
      ? `To ${name}`
      : `Add files to send to ${name}`
  updateList($('chips'), staged.map(renderChip))
  $('send').disabled = !online || staged.length === 0 || sending
}

function showError(text) {
  $('error').hidden = !text
  $('error-text').textContent = text ?? ''
}

function renderStatus() {
  const encrypted = view?.encrypted
  const text = problem ?? (encrypted ? 'Encrypted' : 'Not encrypted')
  // It is read aloud when it changes, so it is only touched then.
  if ($('status').textContent !== text) $('status').replaceChildren(...(problem ? [] : [icon(encrypted ? 'lock' : 'lock-open')]), text)
  $('status').dataset.problem = problem ? 'yes' : ''
}

function render() {
  renderStatus()
  if (!view) return
  const { computer, devices, name, transfers } = view
  document.title = `${computer} - Shyrly`
  recipient = devices.find(({ id }) => id === recipient?.id) ?? recipient ?? devices[0]
  for (const id of ['dock', 'devices', 'self']) $(id).hidden = false
  updateList($('targets'), devices.map(renderDevice))
  $('self-name').textContent = name
  $('message').hidden = true
  if (transfers.length === 0) {
    showMessage('Nothing shared yet', 'Files sent to this phone show up here. Keep this page open.')
  }
  // Newest first, within reach of the thumb that scrolls.
  const newest = [...transfers].reverse()
  updateList($('offers'), newest.filter(isOffer).map(renderOffer))
  updateList($('transfers'), newest.filter((transfer) => !isOffer(transfer)).map(renderTransfer))
  renderComposer()
}

/**
 * Updates entries in place. Replacing a button between touch and release would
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

/** Entries keep their own element, so a tap never lands on the device that took another one's place. */
function updateList(list, entries) {
  const existing = new Map([...list.children].map((entry) => [entry.dataset.id, entry]))
  entries.forEach((next, index) => {
    const entry = existing.get(next.dataset.id)
    existing.delete(next.dataset.id)
    if (entry) update(entry, next)
    if (list.children[index] !== (entry ?? next)) list.insertBefore(entry ?? next, list.children[index] ?? null)
  })
  existing.forEach((entry) => entry.remove())
}

function cancel(id) {
  picked.delete(id)
  uploads.get(id)?.forEach((request) => request.abort())
  api('POST', `cancel/${id}`).catch(() => {})
}

function put(id, path, file) {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest()
    const running = uploads.get(id) ?? new Set()
    uploads.set(id, running.add(request))
    request.onloadend = () => running.delete(request)
    request.open('PUT', `/api/${path}`)
    request.setRequestHeader('authorization', `Bearer ${localStorage.getItem(KEY)}`)
    request.onload = () => (request.status === 200 ? resolve() : reject(new Error('Refused')))
    request.onerror = request.onabort = () => reject(new Error('Interrupted'))
    request.send(file)
  })
}

async function upload(id, files) {
  try {
    for (const [index, file] of files.entries()) await put(id, `upload/${id}/${index}`, file)
  } catch {
    // The computer reports how the transfer ended.
  } finally {
    uploads.delete(id)
  }
}

function startAccepted() {
  for (const { id, status, relayed } of view.transfers) {
    const files = picked.get(id)
    // Other devices ask for each file when they are ready for it.
    if (!files || status === 'waiting' || (relayed && status === 'active')) continue
    picked.delete(id)
    if (status === 'active') void upload(id, files)
  }
}

/** Returns whether there was anything to send. */
function sendWanted() {
  let sent = false
  for (const { ticket, transferId, index, start, end } of view.wanted ?? []) {
    const file = picked.get(transferId)?.[index]
    if (!file || answered.has(ticket)) continue
    answered.add(ticket)
    sent = true
    // The computer reports how the transfer ended.
    put(transferId, `wanted/${ticket}`, file.slice(start, end + 1)).catch(() => {})
  }
  return sent
}

$('add').onclick = () => $('files').click()
$('files').onchange = () => {
  staged.push(...[...$('files').files].map((file) => ({ id: String(++stagedCount), file })))
  $('files').value = ''
  renderComposer()
}

$('composer').onsubmit = async (event) => {
  event.preventDefault()
  if (sending || staged.length === 0) return
  const sent = staged
  const files = sent.map(({ file }) => file)
  sending = true
  showError()
  renderComposer()
  try {
    const { id } = await api('POST', 'offer', {
      to: recipient.id,
      files: files.map(({ name, size }) => ({ path: name, size })),
      items: files.map(({ name, size }) => ({ name, kind: 'file', size, fileCount: 1 })),
    })
    picked.set(id, files)
    staged = staged.filter((entry) => !sent.includes(entry))
    startAccepted()
    sendWanted()
  } catch (error) {
    showError(error.status ? error.message : 'The computer did not answer. Try again.')
  } finally {
    sending = false
    renderComposer()
  }
}
$('dismiss').onclick = () => showError()

$('self').onclick = () => {
  $('name').value = view.name
  $('rename').showModal()
}
$('rename-cancel').onclick = () => $('rename').close()
$('rename-form').onsubmit = () => {
  const name = $('name').value.trim()
  if (name && name !== view.name) {
    api('POST', 'name', { name }).catch(() => showError('The name could not be changed. Try again.'))
  }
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
      // The next file is often wanted right after this one.
      await pause(sendWanted() ? 20 : 150)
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
    for (const id of ['dock', 'devices', 'self']) $(id).hidden = true
    if ($('rename').open) $('rename').close()
    $('offers').replaceChildren()
    $('transfers').replaceChildren()
    $('status').textContent = 'Not connected'
    $('status').dataset.problem = ''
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
