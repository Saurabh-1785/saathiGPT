// Entry of the demo page bundle: /demo.
import './styles.css';
import { createRoot } from 'react-dom/client';
import { DemoPage } from './pages/Demo.tsx';

createRoot(document.getElementById('root')!).render(<DemoPage />);
