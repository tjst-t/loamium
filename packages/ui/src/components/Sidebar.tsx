import { Fragment, useState, type JSX } from 'react'
import type { SidebarTab, UiFeature } from '../feature'
import { AppMenuButton } from './AppMenuButton'
import { LogoMark } from './LogoMark'

/** ビルドのときに vite が埋め込む (テストでは無い) */
declare const __APP_VERSION__: string | undefined
const version = typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : ''

const TAB_KEY = 'loamium.sidebar-tab'
const TABS: { id: SidebarTab; label: string }[] = [
  { id: 'notes', label: 'ノート' },
  { id: 'smart', label: 'スマート' },
]

/** 機能が頭に出すボタン。デスクトップではロゴの右、モバイルではドロワーの頭 */
export function SidebarActions({ features }: { features: readonly UiFeature[] }): JSX.Element {
  return (
    <>
      {features.map((feature) => (
        feature.sidebarAction === undefined ? null : <Fragment key={feature.name}>{feature.sidebarAction()}</Fragment>
      ))}
    </>
  )
}

/** サイドバーの頭。ロゴと、機能が出す操作 (検索など) */
export function SidebarBrand({ features }: { features: readonly UiFeature[] }): JSX.Element {
  return (
    <div className="sidebar-header">
      <AppMenuButton>
        <LogoMark />
        <h1 className="brand-name">Loamium</h1>
      </AppMenuButton>
      <span className="brand-version" title={version}>{version.replace(/-(\d+)-g[0-9a-f]+$/, '+$1')}</span>
      <SidebarActions features={features} />
    </div>
  )
}

/** 左の面の中身。デスクトップではサイドバー、モバイルではドロワーに入る */
export function SidebarBody({ features }: { features: readonly UiFeature[] }): JSX.Element {
  const [chosen, setChosen] = useState(() => window.localStorage.getItem(TAB_KEY))
  const tabs = TABS.filter((tab) => features.some((feature) => feature.sidebarView?.tab === tab.id))
  const current = tabs.find((tab) => tab.id === chosen) ?? tabs[0]
  const views = features.filter((feature) => feature.sidebarView !== undefined && feature.sidebarView.tab === current?.id)

  return (
    <>
      {features.map((feature) => (
        feature.sidebarItem === undefined ? null : <Fragment key={feature.name}>{feature.sidebarItem()}</Fragment>
      ))}
      {current !== undefined && (
        <>
          <div className="sidebar-views">
            <div className="segments" role="tablist" aria-label="サイドバーの表示">
              {tabs.map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={tab.id === current.id}
                  onClick={() => { setChosen(tab.id); window.localStorage.setItem(TAB_KEY, tab.id) }}
                >
                  {tab.label}
                </button>
              ))}
            </div>
            <div className="sidebar-view-actions">
              {views.map((feature) => <Fragment key={feature.name}>{feature.sidebarView?.actions?.()}</Fragment>)}
            </div>
          </div>
          <div className="sidebar-view" role="tabpanel" aria-label={current.label}>
            {views.map((feature) => <Fragment key={feature.name}>{feature.sidebarView?.render()}</Fragment>)}
          </div>
          <div className="sidebar-footer">
            {views.map((feature) => <Fragment key={feature.name}>{feature.sidebarView?.footer?.()}</Fragment>)}
          </div>
        </>
      )}
    </>
  )
}
