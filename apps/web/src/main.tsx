import { createRoot } from 'react-dom/client'
import { App as AntApp } from 'antd'
import viVN from 'antd/locale/vi_VN'
import dayjs from 'dayjs'
import 'dayjs/locale/vi'
import { BrowserRouter } from 'react-router-dom'
import App from './App'
import { AuthProvider } from './auth'
import { AppearanceProvider } from './appearance'
import './styles.css'

dayjs.locale('vi')

createRoot(document.getElementById('root')!).render(
  <AppearanceProvider locale={viVN}>
    <AntApp>
      <BrowserRouter>
        <AuthProvider>
          <App />
        </AuthProvider>
      </BrowserRouter>
    </AntApp>
  </AppearanceProvider>,
)
