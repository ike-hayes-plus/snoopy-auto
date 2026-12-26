import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { config as zodConfig } from 'zod';
import { DISPLAY_NAME } from '../shared/brand';
import { setLang } from '../shared/i18n';
import { api } from './lib/api';
import { App } from './App';
import { openLayer } from './components/Layer';
import { StoreProvider } from './store';
import './index.css';

// 界面受 CSP 限制不允许 eval，关闭 zod 的 JIT 试探，避免控制台报 CSP 违规
zodConfig({ jitless: true });
document.title = DISPLAY_NAME;
// 语言由主进程决定（环境变量、设置、系统语言），先拿到再渲染
const lang = await api().getLanguage();
setLang(lang);
document.documentElement.lang = lang === 'en' ? 'en' : 'zh-CN';
openLayer();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <StoreProvider>
      <App />
    </StoreProvider>
  </StrictMode>,
);
