import { createRoot } from 'react-dom/client';
import { IconProvider } from '@meng/ui/components/icon-provider';
import { createWebMeng } from '@meng/client/web';
import { App } from './app.tsx';
import './styles.css';

const meng = createWebMeng({ baseUrl: window.location.origin, build: __MENG_BUILD__ });
createRoot(document.getElementById('root')!).render(<IconProvider><App meng={meng} /></IconProvider>);
