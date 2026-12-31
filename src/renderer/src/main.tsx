import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import { ConfirmProvider } from './components/ui'
import { AppProvider } from './state'
import './styles.css'

document.documentElement.dataset['platform'] = window.pm.platform

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AppProvider>
      <ConfirmProvider>
        <App />
      </ConfirmProvider>
    </AppProvider>
  </StrictMode>
)
