import { lazy, Suspense } from 'react'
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
import { ErrorBoundary, installErrorReporting } from './errorReporting'
import { FeedbackBinder } from './feedback'

const Unsubscribe = lazy(() => import('./pages/Unsubscribe'))
const Survey = lazy(() => import('./pages/Survey'))

dayjs.locale('vi')
installErrorReporting()

createRoot(document.getElementById('root')!).render(
  <AppearanceProvider locale={viVN}>
    <AntApp>
      <FeedbackBinder />
      <BrowserRouter>
        {/* Trang hủy nhận tin, khảo sát công khai: không qua đăng nhập */}
        {location.pathname === '/unsubscribe' ? <Suspense fallback={null}><Unsubscribe /></Suspense>
          : location.pathname === '/survey' ? <Suspense fallback={null}><Survey /></Suspense> : (
          <AuthProvider>
            <ErrorBoundary><App /></ErrorBoundary>
          </AuthProvider>
        )}
      </BrowserRouter>
    </AntApp>
  </AppearanceProvider>,
)
