import { QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider } from '@tanstack/react-router';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { router } from './app/router.tsx';
import './i18n/index.ts';
import { queryClient } from './lib/query.ts';
import { warnBeforeLosingChanges } from './lib/unsaved.ts';
import { clearUnsent, UNSENT_MAX_AGE_MS } from './lib/unsent-comment.ts';
import './styles/index.css';
import './styles/workspace.css';
import './styles/reference.css';
import './styles/controls.css';

warnBeforeLosingChanges(queryClient);
clearUnsent(UNSENT_MAX_AGE_MS);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  </StrictMode>,
);
