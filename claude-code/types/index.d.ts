/** What the plugin keeps with the conversation: Claude's notes, the table of the user's rules, the number of the current window, and the id of the last call that changed the notes. */
export type Saved = {
  sections: { state?: string; findings?: string; todo?: string }
  rules: { key: string; text: string; source: string; quote: string }[]
  retired: { key: string; text: string; by: string }[]
  window: number
  last?: string
}

declare module 'claude-code' {
  interface PluginState {
    'still-stands': { saved: Saved }
  }
}
