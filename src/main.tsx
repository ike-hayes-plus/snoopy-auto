import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { config as zodConfig } from 'zod';
import { DISPLAY_NAME } from '../shared/brand';
import { App } from './App';
import { StoreProvider } from './store';
import './index.css';

// 界面受 CSP 限制不允许 eval，关闭 zod 的 JIT 试探，避免控制台报 CSP 违规
zodConfig({ jitless: true });
document.title = DISPLAY_NAME;

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <StoreProvider>
      <App />
    </StoreProvider>
  </StrictMode>,
);
