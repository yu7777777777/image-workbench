import { startWorkbenchTabHeartbeat } from './lib/workbenchOwner'
import 'core-js/actual/array/at'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import 'streamdown/styles.css'
import 'katex/dist/katex.min.css'
import './index.css'
import { installMobileViewportGuards } from './lib/viewport'
import { connectAccountPool, isPoolBuild, poolFetch, setSharedProfilesAuth } from './lib/accountPool'
import { getStoredAuthKey } from './lib/authKey'

installMobileViewportGuards()

if ('serviceWorker' in navigator) {
  if (!isPoolBuild && import.meta.env.PROD) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`).catch((error) => {
        console.error('Service worker registration failed:', error)
      })
    })
  } else {
    navigator.serviceWorker.getRegistrations().then((registrations) => {
      registrations.forEach((registration) => registration.unregister())
    }).catch(() => undefined)
    if (isPoolBuild && 'caches' in window) {
      window.caches.keys().then((keys) => {
        keys
          .filter((key) => key.startsWith('gpt-image-playground-'))
          .forEach((key) => {
            void window.caches.delete(key)
          })
      }).catch(() => undefined)
    }
  }
}

// Configure the workbench before loading the store/App, which reads the owner-scoped key.
async function initializeWorkbenchAuth() {
  // The source image's standalone workbench uses explicit provider configuration.
  // Do not import the site's Web session or start the embedded account-pool bridge.
  if (import.meta.env.VITE_WORKBENCH_STANDALONE === 'true') return
  if (isPoolBuild) return connectAccountPool()
  const key = await getStoredAuthKey()
  if (!key) return
  setSharedProfilesAuth({ kind: 'bearer', token: key })
  window.fetch = poolFetch(window.fetch.bind(window), window.location.origin, () => key)
}
void initializeWorkbenchAuth().then(async () => {
  startWorkbenchTabHeartbeat()
  const { default: App } = await import('./App')
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  )
})
