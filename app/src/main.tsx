import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { Provider } from 'react-redux'
import { RouterProvider } from 'react-router-dom'
import { store } from './store'
import { updatePreferences } from './store/slices/preferencesSlice'
import { syncKeysWithServer } from './services/storage'
import { router } from './routes'
import { ThemeProvider } from './context/ThemeProvider'
import './index.css'

// API keys saved by the sketcher server (~/.sketcher) survive updates; load them into the settings
syncKeysWithServer(store.getState().preferences).then(keys => {
  if (keys) store.dispatch(updatePreferences(keys))
})

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Provider store={store}>
      <ThemeProvider>
        <RouterProvider router={router} />
      </ThemeProvider>
    </Provider>
  </StrictMode>,
)
