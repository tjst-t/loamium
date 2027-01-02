import type { JSX } from 'react'
import { CAPABILITIES, grantsInMode, PRESETS, sortGrants, WEB_WARNING, type Capability } from '@loamium/shared'
import { useShell } from '@loamium/ui/src/feature'

export const same = (a: readonly Capability[], b: readonly Capability[]): boolean =>
  sortGrants(a).join() === sortGrants(b).join()

/** 権限を選ぶ欄 */
export function Grants({ granted, locked = false, onChange }: { granted: readonly Capability[]; locked?: boolean; onChange: (next: Capability[]) => void }): JSX.Element {
  const { mode } = useShell()
  const usable = grantsInMode(CAPABILITIES.map((item) => item.id), mode)
  const change = (next: readonly Capability[]): void => { onChange(sortGrants(next)) }
  return (
    <>
      <div className="agent-presets">
        {PRESETS.map((preset) => (
          <button key={preset.id} type="button" disabled={locked} aria-pressed={same(preset.grants, granted)} onClick={() => { change(preset.grants) }}>
            {preset.label}
          </button>
        ))}
      </div>
      {mode !== 'full' && (
        <p className="agent-popover-note">サーバーが{mode === 'read-only' ? '読み取り専用' : '追記のみ'}で動いているので、選べない権限は付けても使えません</p>
      )}
      <div className="agent-grants">
        {CAPABILITIES.map((item) => (
          <label key={item.id}>
            <input
              type="checkbox"
              disabled={locked || !usable.includes(item.id)}
              checked={granted.includes(item.id) && usable.includes(item.id)}
              onChange={(event) => { change(event.target.checked ? [...granted, item.id] : granted.filter((id) => id !== item.id)) }}
            />
            <span>{item.label}<small>{item.hint}</small></span>
          </label>
        ))}
      </div>
      <div role="status">{granted.includes('web') && <p className="dialog-warn agent-web-warning">{WEB_WARNING}</p>}</div>
    </>
  )
}
