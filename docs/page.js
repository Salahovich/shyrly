const at = id => document.getElementById(id)
const file = at('file'), slot = at('slot'), get = at('get'), note = at('note'), there = at('there')

// The narrow page plays the tall version of the film
const film = at('film')
if (matchMedia('(max-width: 640px)').matches) film.poster = 'film-tall.jpg'

// The installer only helps on Windows. Everywhere else, offer to take the page there.
const onWindows = /win/i.test(navigator.userAgentData?.platform || navigator.platform)
if (!onWindows) {
  note.textContent = 'Shyrly runs on Windows 10 and 11. Open this page on your PC to install it, then connect this device from there.'
  get.textContent = navigator.share ? 'Share this page' : 'Copy the link'
  at('anyway').hidden = false
}

let x = 0, y = 0, start, dragged = false

function move(toX, toY, animate) {
  x = toX
  y = toY
  file.classList.toggle('moving', animate)
  file.style.transform = x || y ? `translate(${x}px, ${y}px)` : ''
}

/** How far the file's own place is from the one it lands on, also while it is on its way. */
function wayToSlot() {
  const from = file.offsetParent.getBoundingClientRect(), to = slot.getBoundingClientRect()
  return [to.left - from.left - file.offsetLeft, to.top - from.top - file.offsetTop]
}

function overThere() {
  const a = file.getBoundingClientRect(), b = slot.parentElement.getBoundingClientRect()
  const cx = a.left + a.width / 2, cy = a.top + a.height / 2
  return cx > b.left && cx < b.right && cy > b.top && cy < b.bottom
}

async function deliver(event) {
  move(...wayToSlot(), true)
  if (onWindows) {
    there.textContent = 'It’s there.'
    note.textContent = 'Your download has started. Open Shyrly-Setup.exe when it’s done. If nothing happened, press the button.'
    get.textContent = 'Download again'
    return
  }
  event.preventDefault()
  const url = location.href.split('#')[0]
  try {
    if (navigator.share) await navigator.share({ title: document.title, url })
    else {
      await navigator.clipboard.writeText(url)
      note.textContent = 'Link copied. Open it on your PC.'
    }
  } catch (error) {
    if (error.name !== 'AbortError') note.textContent = `Open ${url} on your PC.`
    move(0, 0, true)
  }
}

get.addEventListener('click', deliver)

file.addEventListener('click', event => {
  // A drag ends in a click too, and has been dealt with by then
  if (dragged) event.preventDefault()
  else deliver(event)
})

file.addEventListener('pointerdown', event => {
  if (event.button) return
  dragged = false
  start = [event.clientX - x, event.clientY - y, event.clientX, event.clientY]
  file.setPointerCapture(event.pointerId)
})

file.addEventListener('pointermove', event => {
  if (!start) return
  if (!dragged && Math.hypot(event.clientX - start[2], event.clientY - start[3]) < 6) return
  dragged = true
  file.classList.add('held')
  move(event.clientX - start[0], event.clientY - start[1], false)
  slot.classList.toggle('over', overThere())
})

function letGo(event) {
  if (!start) return
  start = undefined
  file.classList.remove('held')
  slot.classList.remove('over')
  if (!dragged) return
  if (event.type === 'pointerup' && overThere()) get.click()
  else move(0, 0, true)
}
file.addEventListener('pointerup', letGo)
file.addEventListener('pointercancel', letGo)

// Another layout puts the landing place somewhere else
addEventListener('resize', () => { if (x || y) move(0, 0, false) })
