import '@fontsource-variable/dm-sans'
import { createRoot } from 'react-dom/client'
import type { ShyrlyApi } from '../../shared/types'
import { App } from './App'
import './styles.css'

declare global {
  interface Window {
    shyrly: ShyrlyApi
  }
}

document.documentElement.dataset.platform = window.shyrly.platform
createRoot(document.getElementById('root')!).render(<App />)
