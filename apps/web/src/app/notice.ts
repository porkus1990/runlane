import { createContext, useContext } from 'react';

/** Confirmation of a successful workspace action, including after navigation. */
export const Notice = createContext<(text: string) => void>(() => {});
export const useNotice = () => useContext(Notice);
