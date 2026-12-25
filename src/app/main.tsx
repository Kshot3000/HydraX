import '@fontsource-variable/geist'
import { createRoot } from 'react-dom/client'
import './styles.css'
import { App } from './App'
import { keepForOffline } from './Install'

createRoot(document.getElementById('root')!).render(<App />)
keepForOffline()
