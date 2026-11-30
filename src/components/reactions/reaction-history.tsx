"use client";

import { createContext, useCallback, useContext, useMemo, useState } from "react";
import { rankQuickReactions, recordReactionUse, type ReactionUse } from "./reaction-set";

interface Value {
  quick: string[];
  recordUse: (emoji: string) => void;
}

const Context = createContext<Value>({ quick: rankQuickReactions([]), recordUse: () => {} });

/**
 * The signed-in person's reaction habits, shared by every post on the page so
 * a newly used emoji moves into the quick row everywhere at once.
 */
export function ReactionHistoryProvider({ initial, children }: { initial: ReactionUse[]; children: React.ReactNode }) {
  const [history, setHistory] = useState(initial);
  const recordUse = useCallback((emoji: string) => setHistory((h) => recordReactionUse(h, emoji)), []);
  const value = useMemo(() => ({ quick: rankQuickReactions(history), recordUse }), [history, recordUse]);
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

export function useQuickReactions() {
  return useContext(Context);
}
