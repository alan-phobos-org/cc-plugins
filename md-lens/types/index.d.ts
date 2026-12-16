export type Table = { kind: 'table'; align: ('left' | 'right' | 'center')[]; head: string[]; rows: string[][] }
/** A run of markdown the engine draws, or a part the pane draws itself, to its own width. */
export type Block = { kind: 'text' | 'code'; text: string } | { kind: 'heading'; text: string; level: number } | { kind: 'rule' } | Table

export type Page = {
  path: string
  blocks: Block[]
  words: number
  /** The file's time of change when it was read. */
  at: number
  /** Whether the file was too long to draw whole. */
  isCut: boolean
}

export type File = { path: string; at: number }

export type View = {
  mode: 'files' | 'page' | 'contents'
  root: string
  /** The markdown files under `root`, latest first; null until looked for. */
  files: File[] | null
  page: Page | null
  /** The pages that led here by links, the last one first to go back to. */
  trail: string[]
  filter: string
  isSearching: boolean
  /** The row picked out in a list. */
  row: number
  now: number
}

declare module 'claude-code' {
  interface PluginState {
    'md-lens': { view: Shaped<View> }
  }
}
