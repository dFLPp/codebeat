import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './ui/screens/App';
import { loadSettings } from './persistence/settings';
import { applyChromeTheme, themeById } from './ui/theme';
import './style.css';

applyChromeTheme(themeById(loadSettings().theme));

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
