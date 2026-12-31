import '@fontsource-variable/geist'
import { createRoot } from 'react-dom/client'
import '../app/styles.css'
import './styles.css'
import { Retail } from './Retail'

createRoot(document.getElementById('root')!).render(<Retail />)
