import { createContext, useContext } from 'react';

/** A way out of what the notice reports, e.g. undo. */
export interface NoticeAction {
  label: string;
  run: () => void;
}

/** Confirmation of a successful workspace action, including after navigation. */
export const Notice = createContext<(text: string, action?: NoticeAction) => void>(() => {});
export const useNotice = () => useContext(Notice);
