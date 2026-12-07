import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { useAppStore } from './store'
import { hydrateSecretVault } from './lib/secret-vault'
import { useAIStore } from './store/ai-store'

// Disable browser default right-click context menu globally
document.addEventListener('contextmenu', (e) => {
  e.preventDefault()
})


const root = createRoot(document.getElementById('root')!)

let appRendered = false
function renderApp() {
  if (appRendered) return
  appRendered = true
  root.render(
    <StrictMode>
      <App />
    </StrictMode>,
  )
}

let vaultReady = false
let storeReady = useAppStore.persist.hasHydrated()

function tryRenderApp() {
  if (vaultReady && storeReady) {
    renderApp()
  }
}

void hydrateSecretVault()
  .then(() => {
    useAIStore.getState().hydrateFromVault()
  })
  .catch(() => {
    /* ignore vault hydration errors */
  })
  .finally(() => {
    vaultReady = true
    tryRenderApp()
  })

// 首帧渲染前等待 persist 水合与密库解密水合完成：
// 1. 持久化设置与敏感凭据水合均完成后再渲染，避免界面初始闪烁；
// 2. 兜底 2 秒超时强制渲染，保证任何异常下应用都不会卡死白屏。
if (!storeReady) {
  useAppStore.persist.onFinishHydration(() => {
    storeReady = true
    tryRenderApp()
  })
}
setTimeout(renderApp, 2000)
tryRenderApp()
