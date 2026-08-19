import { useEffect, type ReactNode } from 'react'
import { formatMoney } from '@shared/models/money'
import { splitOwnedIds, tabForScreen, useAppStore, type Screen, type TabKey } from './store/appStore'
import { HomeScreen } from './screens/HomeScreen'
import { CollectionsScreen } from './screens/CollectionsScreen'
import { AlbumScreen } from './screens/AlbumScreen'
import { ShopScreen } from './screens/ShopScreen'
import { PackRevealScreen } from './screens/PackRevealScreen'
import { ViceShopScreen } from './screens/ViceShopScreen'
import { SettingsScreen } from './screens/SettingsScreen'
import { GameSetupScreen } from './screens/GameSetupScreen'
import { GameMatchScreen } from './screens/GameMatchScreen'
import './theme/app.css'

const TABS: Array<{ key: TabKey; label: string; screen: Screen }> = [
  { key: 'home', label: 'Home', screen: { kind: 'home' } },
  { key: 'collections', label: 'Collections', screen: { kind: 'collections' } },
  { key: 'shop', label: 'Shop', screen: { kind: 'shop' } },
  { key: 'vice', label: 'Vice', screen: { kind: 'vice' } },
  { key: 'play', label: 'Play', screen: { kind: 'play' } },
  { key: 'settings', label: 'Settings', screen: { kind: 'settings' } }
]

export default function App(): ReactNode {
  const bootstrap = useAppStore((s) => s.bootstrap)
  const bootError = useAppStore((s) => s.bootError)
  const screen = useAppStore((s) => s.screen)
  const navigate = useAppStore((s) => s.navigate)
  const toasts = useAppStore((s) => s.toasts)
  const dismissToast = useAppStore((s) => s.dismissToast)
  const initialize = useAppStore((s) => s.initialize)

  useEffect(() => {
    void initialize()
  }, [initialize])

  if (bootError) {
    return (
      <div style={{ padding: 60 }}>
        <h1 style={{ fontFamily: 'var(--display-font)' }}>Sticker Album</h1>
        <p style={{ marginTop: 12, color: 'var(--stamp-red)' }}>{bootError}</p>
      </div>
    )
  }
  if (!bootstrap) {
    return (
      <div style={{ padding: 60, fontFamily: 'var(--meta-font)', color: 'var(--ink-soft)' }}>
        Loading…
      </div>
    )
  }

  const state = bootstrap.userState
  const uniqueOwned = splitOwnedIds(state).size
  const applied = Object.keys(state.placements).length
  const activeTab = tabForScreen(screen)

  return (
    <div className="shell">
      <header className="masthead">
        <div>
          <div className="masthead-title">Sticker Album</div>
          <div className="masthead-sub">
            {uniqueOwned} owned · {applied} pasted ·{' '}
            {bootstrap.catalog
              ? `${bootstrap.catalog.collections.length} album(s) installed`
              : 'no album installed'}
          </div>
        </div>
        <div className="savings-card">
          <div className="label">DEPOSITED SO FAR</div>
          <div className="amount">{formatMoney(state.totalSaved)}</div>
        </div>
      </header>

      <nav className="tab-row">
        {TABS.map((tab) => (
          <button
            key={tab.key}
            className={`tab${activeTab === tab.key ? ' active' : ''}`}
            onClick={() => navigate(tab.screen)}
          >
            {tab.label}
          </button>
        ))}
      </nav>

      <main className={`page${screen.kind === 'match' ? ' page-bleed' : ''}`}>
        {!bootstrap.catalog && screen.kind !== 'settings' ? (
          <EmptyCatalog onSettings={() => navigate({ kind: 'settings' })} />
        ) : (
          renderScreen(screen)
        )}
      </main>

      <div className="toasts">
        {toasts.map((toast) => (
          <div
            key={toast.id}
            className={`toast ${toast.kind}`}
            onClick={() => dismissToast(toast.id)}
          >
            {toast.message}
          </div>
        ))}
      </div>
    </div>
  )
}

function renderScreen(screen: Screen): ReactNode {
  switch (screen.kind) {
    case 'home':
      return <HomeScreen />
    case 'collections':
      return <CollectionsScreen />
    case 'album':
      return <AlbumScreen collectionId={screen.collectionId} />
    case 'shop':
      return <ShopScreen />
    case 'packResult':
      return <PackRevealScreen result={screen.result} />
    case 'vice':
      return <ViceShopScreen />
    case 'play':
      return <GameSetupScreen />
    case 'match':
      return <GameMatchScreen key={JSON.stringify(screen.setup)} setup={screen.setup} />
    case 'settings':
      return <SettingsScreen />
  }
}

function EmptyCatalog({ onSettings }: { onSettings: () => void }): ReactNode {
  return (
    <div className="panel" style={{ maxWidth: 560, margin: '60px auto', textAlign: 'center' }}>
      <h2 style={{ fontFamily: 'var(--display-font)', marginBottom: 10 }}>No album installed</h2>
      <p style={{ fontSize: 14, color: 'var(--ink-soft)', marginBottom: 16 }}>
        Sticker Album fills itself from World Hub publications. Install one to get your
        collection, packs, and characters.
      </p>
      <button className="ink-button" onClick={onSettings}>
        OPEN SETTINGS
      </button>
    </div>
  )
}
