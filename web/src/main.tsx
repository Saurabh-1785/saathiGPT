// Entry of the home page and the console. The home page is still a placeholder; the console is /ops.
import './console.css';
import { createRoot } from 'react-dom/client';
import { Console } from './pages/Console.tsx';

const root = document.getElementById('root')!;
if (/^\/ops(?:\/|$)/.test(location.pathname)) {
  document.title = 'Dellivery NDR console';
  createRoot(root).render(<Console />);
} else root.textContent = 'Dellivery NDR Rescue';
