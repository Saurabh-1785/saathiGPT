// Entry of the chat page bundle: /c/{token}. It loads nothing from the console.
import './styles.css';
import { createRoot } from 'react-dom/client';
import { ChatPage } from './pages/Chat.tsx';

const token = location.pathname.split('/')[2] ?? '';
createRoot(document.getElementById('root')!).render(<ChatPage token={token} />);
