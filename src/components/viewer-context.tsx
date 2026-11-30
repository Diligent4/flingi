"use client";

import { createContext, useContext } from "react";

const ViewerContext = createContext<{ id: string | null; isAdmin: boolean }>({ id: null, isAdmin: false });

/** Who's signed in and what they may do, for showing or hiding controls. The server checks again on every action. */
export function ViewerProvider({ id, isAdmin, children }: { id: string; isAdmin: boolean; children: React.ReactNode }) {
  return <ViewerContext.Provider value={{ id, isAdmin }}>{children}</ViewerContext.Provider>;
}

export function useViewer() {
  return useContext(ViewerContext);
}
