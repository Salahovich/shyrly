const SECRET_FOLDERS = new Set([
  '.ssh',
  '.gnupg',
  '.aws',
  '.azure',
  '.kube',
  '.docker',
  '.password-store',
  'gcloud',
])

const SECRET_FILES = [
  /^\.env(\..+)?$/,
  /^id_(rsa|dsa|ecdsa|ed25519)/,
  /\.(pem|key|pfx|p12|ppk|jks|keystore|kdbx?|ovpn|tfvars|tfstate)$/,
  /^\.(netrc|npmrc|pypirc|pgpass|git-credentials)$/,
  /^_netrc$/,
  /^(credentials|secrets?|service-account.*)(\.(json|ya?ml|toml|txt|csv|ini))?$/,
  // Where browsers keep passwords and sessions.
  /^(login data|cookies|web data|local state|key4\.db|logins\.json|cookies\.sqlite)$/,
]

/**
 * Guesses from its name whether a file holds passwords or keys. It decides
 * when to ask again, so it is a safety net and not a guarantee.
 */
export function looksSecret(path: string): boolean {
  const segments = path.toLowerCase().split(/[\\/]+/)
  const name = segments.at(-1) ?? ''
  return (
    segments.slice(0, -1).some((segment) => SECRET_FOLDERS.has(segment)) ||
    SECRET_FILES.some((pattern) => pattern.test(name))
  )
}
