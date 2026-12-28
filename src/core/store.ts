import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

/** Small JSON file with atomic, debounced writes. */
export class JsonFile<T extends object> {
  value: T
  private timer?: NodeJS.Timeout

  constructor(
    private readonly path: string,
    fallback: T,
  ) {
    this.value = fallback
    try {
      const saved = JSON.parse(readFileSync(path, 'utf8'))
      this.value = Array.isArray(fallback) ? saved : { ...fallback, ...saved }
    } catch {
      // Missing or unreadable: start from the fallback.
    }
  }

  save(): void {
    this.timer ??= setTimeout(() => this.flush(), 250)
  }

  flush(): void {
    clearTimeout(this.timer)
    this.timer = undefined
    mkdirSync(dirname(this.path), { recursive: true })
    const temporary = `${this.path}.tmp`
    writeFileSync(temporary, JSON.stringify(this.value, null, 2), { mode: 0o600 })
    renameSync(temporary, this.path)
  }
}
