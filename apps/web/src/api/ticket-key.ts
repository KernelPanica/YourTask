import { createContext, useContext } from "react";
export const TicketPrefix = createContext<string | undefined>(undefined);
/** Older servers omit installation metadata: show a neutral identifier example. */
export function useTicketKeyExample(number = 201) {
  const prefix = useContext(TicketPrefix);
  return prefix && /^[A-Z][A-Z0-9]{0,9}$/.test(prefix) ? `${prefix}-${number}` : String(number);
}
