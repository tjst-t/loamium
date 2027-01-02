import { useSyncExternalStore, type JSX } from 'react'
import { ChevronLeft, ChevronRight, Settings, X } from 'lucide-react'
import { defineUiFeature, useShell } from '@loamium/ui/src/feature'
import { useIsMobile } from '@loamium/ui/src/use-media'

/**
 * 設定の画面 (task #40)。**何を設定できるかは知らない。** 機能が `settings` に出したものを並べるだけで、
 * 保存もそれぞれの機能がする (機能を外すと、その設定もここから消える)。
 */

/** 見ている項目。null = まだ選んでいない (スマホでは項目の一覧、PC では先頭) */
let current: string | null = null
const listeners = new Set<() => void>()
const choose = (id: string | null): void => {
  current = id
  for (const listener of listeners) listener()
}
const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

function CloseButton(): JSX.Element {
  const { openFeatureView } = useShell()
  return <button type="button" className="icon-button" aria-label="設定を閉じる" title="設定を閉じる" onClick={() => { openFeatureView(null) }}><X size={16} /></button>
}

function SettingsPage(): JSX.Element {
  const { settings, mode } = useShell()
  const isMobile = useIsMobile()
  const chosen = useSyncExternalStore(subscribe, () => current)
  const pane = settings.find(({ id }) => id === chosen) ?? (isMobile ? undefined : settings[0])

  return (
    <div className="settings-page">
      {pane === undefined && <div className="settings-head"><h2>設定</h2><CloseButton /></div>}
      {(!isMobile || pane === undefined) && (
        <nav className="settings-nav" aria-label="設定の項目">
          {settings.map((item) => (
            <button key={item.id} type="button" aria-current={item.id === pane?.id ? 'page' : undefined} onClick={() => { choose(item.id) }}>
              {item.icon}<span>{item.title}</span>{isMobile && <ChevronRight size={16} />}
            </button>
          ))}
        </nav>
      )}
      {pane !== undefined && (
        <section className="settings-pane" aria-labelledby="settings-title">
          <div className="settings-head">
            {isMobile && <button type="button" className="icon-button" aria-label="設定の一覧へ" onClick={() => { choose(null) }}><ChevronLeft size={20} /></button>}
            <h2 id="settings-title">{pane.title}</h2>
            <CloseButton />
          </div>
          {pane.sub !== undefined && <p className="dialog-sub">{pane.sub}</p>}
          {mode !== 'full' && (
            <p className="dialog-warn">サーバーが{mode === 'read-only' ? '読み取り専用' : '追記のみ'}で動いているので、設定は見るだけです</p>
          )}
          {/* 項目ごとに作り直す。打ちかけを別の項目へ持ち越さない */}
          <div key={pane.id}>{pane.render()}</div>
        </section>
      )}
    </div>
  )
}

function SettingsButton(): JSX.Element | null {
  const { settings, openFeatureView, dismiss } = useShell()
  if (settings.length === 0) return null
  return (
    <button type="button" className="icon-button" aria-label="設定" title="設定" onClick={() => { choose(null); openFeatureView('settings'); dismiss() }}>
      <Settings size={16} />
    </button>
  )
}

export default defineUiFeature({
  name: 'settings',
  sidebarAction: () => <SettingsButton />,
  view: { title: '設定', match: (route) => route.feature === 'settings', render: () => <SettingsPage /> },
  commands: (shell) => [
    { id: 'settings.open', title: '設定を開く', keys: 'Mod+,', run: () => { choose(null); shell.openFeatureView('settings'); shell.dismiss() } },
  ],
})
