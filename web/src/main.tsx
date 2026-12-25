// Entry of the home page at / and the console at /ops.
import './console.css';
import { createRoot } from 'react-dom/client';
import { Console } from './pages/Console.tsx';
import { HomePage } from './pages/Home.tsx';

const root = document.getElementById('root')!;
if (/^\/ops(?:\/|$)/.test(location.pathname)) {
  document.title = 'Dellivery NDR console';
  createRoot(root).render(<Console />);
} else createRoot(root).render(<HomePage />);
