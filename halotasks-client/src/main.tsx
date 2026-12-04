import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import './styles/tokens.css';
import './styles/app.css';
import { claimLegacyTaskList } from './offline/taskList';
import { takeInvitationFromAddress } from './invitations/pendingInvitation';
import { useAuthStore } from './store/authStore';

// A task list stored before lists named their owner goes to the restored session's account, or is emptied (see taskList.ts).
void claimLegacyTaskList(useAuthStore.getState().token ? (useAuthStore.getState().user?.id ?? null) : null).catch(() => undefined);

// An invitation link carries its token in the address fragment: move it into session storage and scrub the address before the
// router (or anything else) can see it.
takeInvitationFromAddress();

ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
