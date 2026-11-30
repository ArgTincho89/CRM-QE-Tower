import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.jsx';
import { NoticeProvider } from './NoticeContext.jsx';
import './styles.css';

createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <NoticeProvider>
      <App />
    </NoticeProvider>
  </React.StrictMode>,
);
