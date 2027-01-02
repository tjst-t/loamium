import { useSyncExternalStore } from 'react'
import { apiJson } from '@loamium/ui/src/api'
import { setNewNoteFolder } from '@loamium/ui/src/new-note-folder'
import { setTheme } from '@loamium/ui/src/theme'
import { generalApi, type GeneralChange, type GeneralSettings } from './contract'

/** 届くまでは null (テーマは、この端末が憶えているもので見えている) */
let settings: GeneralSettings | null = null
let latest = 0
const listeners = new Set<() => void>()
const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

/** 後から出した要求の答えだけを使う */
async function request(init?: RequestInit): Promise<void> {
  const turn = ++latest
  const next = await apiJson<GeneralSettings>(generalApi.settings(), init)
  if (turn !== latest) return
  setTheme(next.theme)
  setNewNoteFolder(next.newNoteFolder)
  if (JSON.stringify(next) === JSON.stringify(settings)) return
  settings = next
  for (const listener of listeners) listener()
}

export const loadGeneral = (): Promise<void> => request()
export const saveGeneral = (change: GeneralChange): Promise<void> =>
  request({ method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(change) })
export const useGeneral = (): GeneralSettings | null => useSyncExternalStore(subscribe, () => settings)
