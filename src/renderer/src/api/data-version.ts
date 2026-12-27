import { createContext, use } from 'react'

/**
 * Goes up every time a sync writes data pulled from another device. Screens that show data add
 * it to their load effect so they reload; forms leave it out, so a sync never wipes a draft.
 */
export const DataVersionContext = createContext(0)

export function useDataVersion(): number {
  return use(DataVersionContext)
}
