import { create } from 'zustand'

export type ToastTone = 'success' | 'error' | 'info'
export interface ToastItem { id: number; text: string; tone: ToastTone }

let seq = 0
export const useToasts = create<{ items: ToastItem[]; dismiss: (id: number) => void }>((set) => ({
  items: [],
  dismiss: (id) => set((s) => ({ items: s.items.filter((t) => t.id !== id) })),
}))

/** Show a short message in the bottom-right corner. Disappears by itself. */
export function toast(text: string, tone: ToastTone = 'success', ms = 3000) {
  const id = ++seq
  useToasts.setState((s) => ({ items: [...s.items.slice(-3), { id, text, tone }] }))
  setTimeout(() => useToasts.getState().dismiss(id), ms)
}
