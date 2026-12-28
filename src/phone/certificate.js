const agent = navigator.userAgent
const apple = /iPhone|iPad/.test(agent) || (/Macintosh/.test(agent) && navigator.maxTouchPoints > 1)
const platform = apple ? 'ios' : /Android/.test(agent) ? 'android' : undefined
if (platform) {
  for (const section of document.querySelectorAll('[data-for]')) section.hidden = section.dataset.for !== platform
}

const response = await fetch('/certificate.json')
if (response.ok) {
  const { network, expiresAt } = await response.json()
  document.getElementById('scope').textContent =
    `It only works for addresses from ${network}.1 to ${network}.254, until ` +
    `${new Date(expiresAt).toLocaleDateString()}. The key that could have made more certificates was deleted.`
}
