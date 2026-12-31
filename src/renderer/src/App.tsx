import { useCallback, useEffect, useRef, useState } from 'react'
import { hasOpenOverlay } from '@/lib/escape'
import { Toaster, toast } from 'sonner'
import { SelectionSum } from '@/components/SelectionSum'

// An error says what went wrong and what to do about it — longer than the
// two seconds a confirmation needs. Set once here so every toast.error in the
// app gets it, unless a call asks for its own duration.
{
  const plainError = toast.error
  toast.error = ((message: Parameters<typeof plainError>[0], data?: Parameters<typeof plainError>[1]) =>
    plainError(message, { duration: 4500, ...(data || {}) })) as typeof toast.error
}
import { Download, LogOut, RefreshCw, WifiOff } from 'lucide-react'
import { Sidebar, HOTKEY, type Page } from './components/Sidebar'
import { LoginScreen } from './components/LoginScreen'
import { LoadingSplash } from './components/LoadingSplash'
import { DbSetupScreen } from './components/DbSetupScreen'
import { Dashboard } from './pages/Dashboard'
import { Settings } from './pages/Settings'
import { UserAccess } from './pages/UserAccess'
import { UserActivity } from './pages/UserActivity'
import { WorkAssignments } from './pages/WorkAssignments'
import { MobileMenuProvider } from './lib/mobileMenu'
import { Bargains } from './pages/Bargains'
import { Orders } from './pages/Orders'
import { Consignment } from './pages/Consignment'
import { GateEntry } from './pages/GateEntry'
import { Trading } from './pages/Trading'
import { Accounts } from './pages/Accounts'
import { Treasury } from './pages/Treasury'
import { BankReconciliation } from './pages/BankReconciliation'
import { Products } from './pages/Products'
import { Categories } from './pages/Categories'
import { Formulation } from './pages/Formulation'
import { Production } from './pages/Production'
import { Stock } from './pages/Stock'
import { Sales, SalesBargains } from './pages/Sales'
import { Suppliers } from './pages/Suppliers'
import { Transporters } from './pages/Transporters'
import { Customers } from './pages/Customers'
import { Ports } from './pages/Ports'
import { Banks } from './pages/Banks'
import { Brokers } from './pages/Brokers'
import { Packaging } from './pages/Packaging'
import { Approvals } from './pages/Approvals'
import { Notifications } from './pages/Notifications'
import { Companies } from './pages/Companies'
import { Factories } from './pages/Factories'
import { NotificationBell } from './components/NotificationBell'
import { DailyWorkPopup } from './components/DailyWorkPopup'
import { HostingAlert } from './components/HostingAlert'
import { GlobalDateRangeDialog } from './components/GlobalDateRangeDialog'
import { GlobalDateRangeProvider } from './lib/globalDateRange'
import { CompanyProvider, HeaderExtrasProvider } from './lib/companyContext'
import { clearUser, loadUser, saveUser, type AppUser } from './lib/session'
import { useLiveRefresh } from './lib/useLiveRefresh'
import { MODULES, canAccess } from './lib/modules'
import { clearEntryWindows } from './lib/useEntryWindow'
import { useIsMobile } from './lib/useIsMobile'

// Full-width bar pinned above the sidebar+page area — visible on every page,
// not just once the download finishes, so no one is caught mid-task on a
// stale build. Shows as soon as `update-available` fires and stays up
// through download; turns into a one-click restart once ready.
function UpdateTopBar(): React.JSX.Element | null {
  const [status, setStatus] = useState<{ state: string; version?: string; percent?: number } | null>(null)
  useEffect(
    () =>
      window.api.updates.onStatus((s) => {
        const state = String(s.state || '')
        if (state === 'available' || state === 'downloading' || state === 'downloaded') {
          setStatus({ state, version: s.version, percent: s.percent })
        } else if (state === 'none' || state === 'error') {
          setStatus(null)
        }
      }),
    []
  )
  if (!status) return null
  const ready = status.state === 'downloaded'
  return (
    <div
      className={`flex items-center justify-center gap-3 px-4 py-1.5 text-sm font-medium text-white ${ready ? 'bg-emerald-600' : 'bg-amber-600'}`}
    >
      <Download className="h-4 w-4" />
      {ready ? (
        <>
          <span>Version {status.version} is ready to install.</span>
          <button
            onClick={() => window.api.updates.install()}
            className="rounded-full bg-white/20 px-3 py-0.5 font-semibold hover:bg-white/30"
          >
            Restart & update
          </button>
        </>
      ) : (
        <span>
          {status.state === 'downloading'
            ? `Downloading version ${status.version || ''}${status.percent != null ? ` — ${status.percent}%` : ''}…`
            : `A new version${status.version ? ` (${status.version})` : ''} is available and downloading in the background…`}
        </span>
      )}
    </div>
  )
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type CompanyRow = Record<string, any>

function App(): React.JSX.Element {
  // CTRL+A SAVES ANY OPEN WINDOW: the topmost dialog's button marked
  // data-ctrl-a is pressed (Tally's Accept). Pages with their own Ctrl+A
  // (Accounting) handle it first and mark the event handled.
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.defaultPrevented || !(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || e.code !== 'KeyA') return
      const dlgs = document.querySelectorAll('[role="dialog"],[role="alertdialog"]')
      if (!dlgs.length) return
      const btn = dlgs[dlgs.length - 1].querySelector<HTMLButtonElement>('[data-ctrl-a]')
      if (!btn || btn.disabled || btn.offsetParent === null) return
      e.preventDefault()
      btn.click()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  const [user, setUser] = useState<AppUser | null>(() => loadUser())
  const [booting, setBooting] = useState(false)
  // On the website, the URL is the source of truth for which page loads —
  // a refresh on /sales has to stay on Sales, not bounce to the dashboard.
  // Desktop has no such URL (file://) so it always starts at 'dashboard',
  // same as before.
  const [page, setPage] = useState<Page>(() => {
    if (__WEB__) {
      const seg = window.location.pathname.replace(/^\/+/, '')
      if (seg) return seg as Page
    }
    return 'dashboard'
  })
  const [dbState, setDbState] = useState<'checking' | 'ok' | 'setup' | 'offline'>('checking')
  const [companies, setCompanies] = useState<CompanyRow[]>([])
  const [companyId, setCompanyId] = useState<number>(0)
  const [companyReady, setCompanyReady] = useState(false)
  // Deep-link from the Ledgers page to a specific source document.
  // 'lc' is not a page — it is a register inside Treasury — but it is a drill
  // -through target like any other, so it rides here beside the pages.
  const [focus, setFocus] = useState<{ page: Page | 'lc' | 'bd'; id: number } | null>(null)
  // Where "Back" returns to after a drill-through (e.g. Ledgers → the source
  // document → Back → Ledgers, with the ledger it opened from still showing).
  const [returnTo, setReturnTo] = useState<Page | null>(null)
  // Accounts unmounts when you drill out of it, so it would come back on the
  // Gateway with the ledger you were reading forgotten. It hands over where it
  // was on the way out, and gets it back on the way in.
  // The page a party's ledger was opened from (Trading payments), while it is up.
  const ledgerFrom = useRef<Page | null>(null)
  const [accountsResume, setAccountsResume] = useState<{ screen: string; ledgerId: number | null; companyId?: number; voucherId?: number | null; external?: boolean } | null>(null)
  // On the website at phone width, Sidebar renders a tap-to-open trigger
  // instead of the desktop hover-to-expand rail — see its `mobile` prop.
  const isMobile = useIsMobile()

  // Opens a document from somewhere else — a ledger line, a bargain — and
  // remembers enough to come back.
  //
  // The company matters. Accounting keeps its own book selector, so a ledger
  // can be read for KR FINMARK while the app is working in KR FOODS. Drilling
  // into a purchase then landed on a page loading the OTHER company's invoices,
  // where the one being asked for does not exist and nothing opened at all.
  // So the book follows the document.
  //
  // WHERE THE CLICK CAME FROM, IN THE SHAPE THE CALLER SENDS IT.
  //
  // This used to take { resume: {...}, companyId } while Accounting — the only
  // caller that HAS a place to come back to — passed { screen, ledgerId,
  // companyId } flat. Assignable either way, so it typechecked and silently
  // did nothing: opts.resume was always undefined, no resume was ever kept,
  // and Back from a drilled-into bill landed on the Gateway with the ledger
  // you were reading forgotten. One shape now, and a screen is what marks a
  // caller as having somewhere to return to.
  function openRecord(
    target: 'orders' | 'sales' | 'lc' | 'bd' | 'trading',
    id: number,
    from?: { screen?: string; ledgerId?: number | null; companyId?: number; voucherId?: number | null }
  ): void {
    setReturnTo(page)
    if (from?.screen)
      setAccountsResume({ screen: from.screen, ledgerId: from.ledgerId ?? null, companyId: from.companyId, voucherId: from.voucherId ?? null })
    // A bargain draws on invoices across every company at its site — a
    // tanker billed by a sibling company, say — so the invoice a click opens
    // is not necessarily one this desk's active company can even see. Switch
    // first, or the target page opens empty and looks like the click did
    // nothing.
    const want = from?.companyId
    // A login without the page cannot be sent there — say so rather than land
    // on the Dashboard and look as if the button did nothing.
    const dest = target === 'lc' || target === 'bd' ? 'treasury' : target
    if (!canAccess(user, dest)) {
      toast.error(`This login has no access to ${dest === 'orders' ? 'Purchases' : dest === 'sales' ? 'Sales' : dest === 'trading' ? 'Trading' : 'Treasury'} — ask an admin in User Access`)
      return
    }
    const go = (): void => {
      setFocus({ page: target, id })
      // Neither a letter of credit nor a discounted bill is a page of its own —
      // both are registers inside Treasury, which opens the one it is handed on
      // the right tab. Everything else is named the same as the page it lives on.
      setPage(dest)
    }
    // Switch FIRST and then open: opened at once, the page loaded the old
    // company's list, did not find the record, and sat there — the "Open Sale
    // does nothing" complaint.
    if (want && Number(want) !== Number(companyId)) void switchCompany(String(want)).then(go)
    else go()
  }

  // A VOUCHER FROM ANOTHER PAGE (Trading payments): Accounting opens it in
  // its own book, and closing it (Esc) comes straight back here.
  function openVoucher(entryId: number, voucherCompanyId?: number): void {
    ledgerFrom.current = null
    setReturnTo(page)
    setAccountsResume({ screen: 'external', ledgerId: null, companyId: voucherCompanyId ?? companyId ?? undefined, voucherId: entryId })
    setPage('accounts')
  }

  // Esc returns from a drill-through, because that is what Esc means
  // everywhere else in this app — the Back button was the only way out, and a
  // keyboard-driven desk does not reach for it.
  //
  // Ignored while a dialog is open: Esc belongs to the dialog then, and closing
  // a voucher would otherwise also leave the page it was opened from.
  useEffect(() => {
    function onKey(e: KeyboardEvent): void {
      if (e.key !== 'Escape' || !returnTo) return
      // A ledger opened from another page: Accounting answers Esc itself (a
      // voucher closes back to the ledger, the ledger back to that page).
      if (page === 'accounts' && ledgerFrom.current) return
      if (hasOpenOverlay()) return
      // Spent by something else — unless all that took it was a window that
      // has already closed and is only still fading out (data-state closed):
      // that one must not keep the desk from going back.
      if (e.defaultPrevented && !document.querySelector('[role="dialog"][data-state="closed"]')) return
      // Two stages, because a voucher form is nothing but inputs and the first
      // version of this refused to fire in any of them — which is exactly where
      // you are when you want to leave.
      //
      // Focus in a field: the first Esc steps out of the field, so typing can
      // still be abandoned without abandoning the page. A second Esc, with
      // nothing focused, goes back. That keeps both meanings of the key and
      // makes leaving deliberate rather than a slip.
      const el = document.activeElement as HTMLElement | null
      const typing = el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable)
      if (typing) {
        el.blur()
        return
      }
      e.preventDefault()
      goBack()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [returnTo, page])

  // Manual navigation (sidebar) always clears any pending drill-through context.
  function navigate(p: Page): void {
    ledgerFrom.current = null
    setReturnTo(null)
    setFocus(null)
    // Going somewhere deliberately is not coming back from a drill-through.
    setAccountsResume(null)
    setPage(p)
  }

  function goBack(): void {
    const t = returnTo || 'accounts'
    // Back from a bill to a ledger that was itself opened from another page:
    // leaving that ledger still goes to that page.
    if (page !== 'accounts' && t === 'accounts' && ledgerFrom.current && accountsResume?.screen === 'ledger') {
      setReturnTo(ledgerFrom.current)
      setAccountsResume({ ...accountsResume, external: true })
      setFocus(null)
      setPage(t)
      return
    }
    ledgerFrom.current = null
    setReturnTo(null)
    setFocus(null)
    setPage(t)
  }

  // Human label of the page a drill-through came from (for the Back button).
  const backLabel = returnTo ? MODULES.find((m) => m.key === returnTo)?.label || 'previous page' : ''

  // Website only: keep the address bar in step with `page`, so the current
  // screen is a real, shareable, refreshable URL rather than in-memory state
  // that a reload always resets to the dashboard.
  useEffect(() => {
    if (!__WEB__) return
    const path = `/${page}`
    if (window.location.pathname !== path) window.history.pushState({ page }, '', path)
  }, [page])

  // Browser back/forward — read the URL the user landed on and follow it,
  // rather than leaving the app showing a page the address bar disagrees with.
  useEffect(() => {
    if (!__WEB__) return
    function onPopState(): void {
      const seg = window.location.pathname.replace(/^\/+/, '')
      if (seg) setPage(seg as Page)
    }
    window.addEventListener('popstate', onPopState)
    return () => window.removeEventListener('popstate', onPopState)
  }, [])

  // Alt+F2 (Tally's period-change key) — works from anywhere in the app, not
  // just one page, since every date-range filter listens for the same broadcast.
  const [periodOpen, setPeriodOpen] = useState(false)
  useEffect(() => {
    function onKey(e: KeyboardEvent): void {
      // Alt+F2, or on a Mac ⌥⌃2 — read by position, since Option turns the 2
      // into "™" there.
      const mac = /mac|iphone|ipad|ipod/i.test(navigator.platform || navigator.userAgent || '')
      if (e.altKey && (e.key === 'F2' || (mac && e.ctrlKey && e.code === 'Digit2'))) {
        // Caught on the way DOWN and kept to itself, so no page's own key
        // handling — a voucher's F2 (its date), a cell that keeps its keys —
        // can either swallow the period or act on it as well.
        e.preventDefault()
        e.stopPropagation()
        setPeriodOpen(true)
      }
    }
    // The same dialog, opened by clicking a page's period control instead of
    // knowing the shortcut. A window event rather than threading a setter
    // down through every page's props for the one page that needs it: the
    // pages with their own From/To inputs never have to ask.
    function onOpen(): void {
      setPeriodOpen(true)
    }
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('open-period', onOpen)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('open-period', onOpen)
    }
  }, [])

  // On launch, test the (auto-configured) connection. No internet → a friendly
  // "check your connection" screen (NOT the credentials screen); any other
  // failure → setup. While offline, keep retrying so it recovers by itself.
  const checkDb = useCallback(async () => {
    if (!navigator.onLine) {
      setDbState('offline')
      return
    }
    const r = await window.api.dbPing().catch(() => ({ ok: false, offline: true, message: '' }))
    setDbState(r.ok ? 'ok' : (r as { offline?: boolean }).offline ? 'offline' : 'setup')
  }, [])
  useEffect(() => {
    checkDb()
  }, [checkDb])
  useEffect(() => {
    if (dbState !== 'offline') return
    const timer = setInterval(checkDb, 5000)
    window.addEventListener('online', checkDb)
    return () => {
      clearInterval(timer)
      window.removeEventListener('online', checkDb)
    }
  }, [dbState, checkDb])

  // Pick the active company (remembered per machine) BEFORE any page loads data
  // — every scoped query in the main process filters by it.
  useEffect(() => {
    if (!user || dbState !== 'ok') return
    let cancelled = false
    ;(async () => {
      const list = await window.api.company.list().catch(() => [] as CompanyRow[])
      // Default new devices to the OLDEST active company (the original one),
      // not the alphabetically first — a remembered choice always wins.
      const active = [...list.filter((c) => c.active)].sort((a, b) => Number(a.id) - Number(b.id))
      const stored = Number(localStorage.getItem('companyId') || 0)
      const pick = active.find((c) => Number(c.id) === stored) || active[0] || list[0]
      const id = Number(pick?.id || 1)
      await window.api.company.setActive(id).catch(() => {})
      if (cancelled) return
      setCompanies(list)
      setCompanyId(id)
      localStorage.setItem('companyId', String(id))
      setCompanyReady(true)
    })()
    return () => {
      cancelled = true
    }
  }, [user, dbState])

  // Instant switch: set the active company in the main process and remount the
  // pages (via key) so every screen refetches — no full app reload needed.
  // Purchases / Sales "All companies" (header switch); kept across reloads.
  const [allCompanies, setAllCompaniesState] = useState<boolean>(() => {
    try {
      return localStorage.getItem('page.allCompanies') === '1'
    } catch {
      return false
    }
  })
  const setAllCompanies = (v: boolean): void => {
    setAllCompaniesState(v)
    try {
      localStorage.setItem('page.allCompanies', v ? '1' : '0')
    } catch {
      /* per-viewer convenience only */
    }
  }
  async function switchCompany(id: string): Promise<void> {
    localStorage.setItem('companyId', id)
    try {
      await window.api.company.setActive(Number(id))
    } catch {
      // main process falls back to company 1; the UI below still updates
    }
    setCompanyId(Number(id))
    const name = companies.find((c) => String(c.id) === id)?.name
    if (name) toast.success(`Working in ${name}`)
  }

  // Which pages this login can actually reach. Note it is built by FILTERING
  // MODULES, not by asking canAccess about the current page — so a page that is
  // not in MODULES can never be reached at all: the effect below sends it to
  // allowed[0] and the `view` fallback sends it there again. That is what took
  // every click on User Access straight to the Dashboard.
  //
  // User Access is deliberately NOT a module. MODULES is the grantable set —
  // every key in it becomes a row on the rights grid — and user management is
  // admin-only by design, so a row for it would let one admin hand out the
  // power to hand out power. It is appended here instead: admins reach it,
  // nobody else has it in `allowed`, and it stays off the grid.
  //
  // Appended rather than prepended, so allowed[0] is still the Dashboard and
  // the fallback lands where it always did.
  const allowed = user
    ? [
        ...MODULES.filter((m) => canAccess(user, m.key)).map((m) => m.key),
        // Work assignments is the one page every login reaches BY DEFAULT. It
        // is still not in MODULES — a row on the rights grid would come with
        // create/edit/delete flags that make no sense for it — but it is no
        // longer unconditional: modules.ts special-cases it exactly like
        // Approvals and Notifications, default-allow, with a single stored
        // `false` (set from User Access) the only thing that takes it away
        // from one person.
        ...(__WEB__ && canAccess(user, 'workAssignments') ? ['workAssignments'] : []),
        ...(__WEB__ && user.role === 'admin' ? ['userAccess', 'userActivity'] : [])
      ]
    : []

  // If the current page isn't permitted, fall back to the first one that is.
  useEffect(() => {
    if (user && allowed.length > 0 && !allowed.includes(page)) {
      setPage(allowed[0] as Page)
    }
  }, [user, allowed, page])

  // A — straight to Accounting, as Tally's gateway key would; R — Treasury.
  // Only a bare letter pressed with nothing to type into: a field, a dropdown
  // or an open dialog keeps the letter, and a page that already handled the
  // key wins. Not on Accounting itself, where every letter is its own menu
  // (R there is Fr. Inward Working).
  // The same goes for every page with a letter in the sidebar (HOTKEY):
  // P Purchase, S Sales, G Gate, T Trading, B bargains, C consignment, D
  // dashboard — each only for a user allowed that page.
  const allowedKey = allowed.join(',')
  useEffect(() => {
    if (page === 'accounts') return
    const byKey = new Map(
      Object.entries(HOTKEY)
        .filter(([id]) => allowed.includes(id) && id !== page)
        .map(([id, k]) => [String(k).toLowerCase(), id as Page])
    )
    function onKey(e: KeyboardEvent): void {
      if (e.defaultPrevented || e.repeat || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return
      const to = byKey.get(e.key.toLowerCase())
      if (!to) return
      const t = e.target as HTMLElement | null
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.closest('[role="combobox"],[role="listbox"],[role="menu"]'))) return
      if (document.querySelector('[role="dialog"],[role="alertdialog"],[role="menu"],[role="listbox"]')) return
      // After the page's own listeners: a page that used the letter keeps it.
      setTimeout(() => {
        if (!e.defaultPrevented) navigate(to)
      }, 0)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [allowedKey, page])

  // Tell the main process who is acting on this device, so the audit trail can
  // attribute every write. Runs on login and whenever the user is restored.
  useEffect(() => {
    if (!user) return
    window.api.session.setUser(Number(user.id), String(user.username)).catch(() => {})
  }, [user])

  // Presence heartbeat — marks this user live, enforces device (IP) blocks, and
  // brings back the CURRENT rights for this account. Permissions were read once
  // at login and cached, so an admin's change (granting the unloading desk, say)
  // did nothing until the employee logged out and back in. The same beat now
  // refreshes them in place: localStorage is rewritten so the pages that read
  // it directly see the new grant, and the state update re-renders the nav.
  const applyGrant = useCallback(
    (r: { revoked?: boolean; role?: string; full_name?: string; permissions?: unknown }): void => {
      if (r.revoked) {
        clearUser()
        setUser(null)
        return
      }
      if (r.role == null) return
      setUser((prev) => {
        if (!prev) return prev
        const same =
          String(prev.role || '') === String(r.role || '') &&
          JSON.stringify(prev.permissions ?? {}) === JSON.stringify(r.permissions ?? {}) &&
          String(prev.full_name || '') === String(r.full_name || '')
        if (same) return prev
        // The entry/visible windows live inside these permissions, and the date
        // pickers hold them in a shared cache. Tell that cache to re-ask, or a
        // window widened by an admin would not reach the person it applies to
        // until they restarted the app.
        clearEntryWindows()
        const next = {
          ...prev,
          role: String(r.role || ''),
          full_name: String(r.full_name || prev.full_name || ''),
          permissions: r.permissions as AppUser['permissions']
        }
        saveUser(next)
        return next
      })
    },
    []
  )

  const beat = useCallback(async (): Promise<void> => {
    const u = loadUser()
    if (!u) return
    try {
      const r = await window.api.access.heartbeat(u.id, u.username)
      if (r.blocked) {
        clearUser()
        setUser(null)
        return
      }
      applyGrant(r)
    } catch {
      // ignore transient errors; the next beat retries
    }
  }, [applyGrant])

  useEffect(() => {
    if (!user) return
    void beat()
    // 45 s keeps a user 'live' (sessions count as live for 90 s) at two-thirds the requests.
    const id = setInterval(() => void beat(), 45000)
    const onFocus = (): void => void beat()
    window.addEventListener('focus', onFocus)
    return () => {
      clearInterval(id)
      window.removeEventListener('focus', onFocus)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [!!user, beat])

  // A permissions save bumps the DB revision, so this lands within a tick or two
  // rather than waiting out the 30-second presence beat.
  useLiveRefresh(beat)

  function handleLogin(u: AppUser): void {
    saveUser(u)
    setUser(u)
    setBooting(true)
    setTimeout(() => setBooting(false), 1400)
  }

  function handleLogout(): void {
    // The server's session too — otherwise the cookie stays signed in after
    // the page has forgotten who it was.
    window.api.session.setUser(null, '').catch(() => {})
    clearUser()
    setUser(null)
    setPage('dashboard')
  }

  if (dbState === 'checking') return <LoadingSplash />
  if (dbState === 'offline') {
    return (
      <div className="flex h-screen flex-col items-center justify-center gap-4 bg-background p-8 text-center">
        <div className="flex h-16 w-16 items-center justify-center rounded-full bg-red-100 text-red-600">
          <WifiOff className="h-8 w-8" />
        </div>
        <h2 className="text-xl font-semibold">No internet connection</h2>
        <p className="max-w-sm text-sm text-muted-foreground">
          This app needs the internet to reach your data. Please turn on Wi-Fi or check your network — it will reconnect automatically.
        </p>
        <button
          onClick={() => { setDbState('checking'); checkDb() }}
          className="inline-flex items-center gap-2 rounded-md border bg-card px-4 py-2 text-sm font-medium shadow-sm hover:bg-muted"
        >
          <RefreshCw className="h-4 w-4" /> Try again
        </button>
      </div>
    )
  }
  if (dbState === 'setup') return <DbSetupScreen onReady={() => setDbState('ok')} />

  if (!user) return <LoginScreen onLogin={handleLogin} />
  if (booting) return <LoadingSplash name={user.full_name} />

  if (allowed.length === 0) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-4 bg-muted/30 p-8 text-center">
        <div>
          <h1 className="text-lg font-semibold">No modules assigned</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Ask an administrator to grant you access.
          </p>
        </div>
        <button
          onClick={handleLogout}
          className="inline-flex items-center gap-2 rounded-md border px-4 py-2 text-sm font-medium hover:bg-accent"
        >
          <LogOut className="h-4 w-4" /> Sign out
        </button>
      </div>
    )
  }

  if (!companyReady) return <LoadingSplash />

  const view = allowed.includes(page) ? page : (allowed[0] as Page)

  return (
    <CompanyProvider
      value={{
        companies,
        companyId,
        onCompanyChange: (id: string) => {
          setAllCompanies(false)
          void switchCompany(id)
        },
        allCompanies,
        setAllCompanies,
        openInCompany: (target, id, co) => {
          const go = (): void => setFocus({ page: target, id })
          if (Number(co) !== Number(companyId)) void switchCompany(String(co)).then(go)
          else go()
        }
      }}
    >
    <HeaderExtrasProvider
      value={{
        bell: <NotificationBell user={user} onNavigate={(p) => navigate(p as Page)} />,
        // The phone's copy. Same component, same data, same read state — only
        // the shape of the button and the panel differ.
        mobileBell: <NotificationBell mobile user={user} onNavigate={(p) => navigate(p as Page)} />
      }}
    >
    <GlobalDateRangeProvider>
    {/* The phone's menu: opened from each mobile page's own top bar rather
        than from a button the sidebar floats over the page. */}
    <MobileMenuProvider>
    <div className="flex h-screen flex-col overflow-hidden bg-muted/30 text-foreground">
      {/* Work Assignments is web-only (see `allowed` above) and asks nothing
          of a login it is switched off for — the same gate the sidebar entry
          itself uses, so a popup never points at a page that is not there. */}
      {__WEB__ && canAccess(user, 'workAssignments') && (
        <DailyWorkPopup user={user} onOpen={() => navigate('workAssignments')} />
      )}
      <UpdateTopBar />
      {/* Hosting renewal: amber 30 days out, red + a pop-up from 15 (HostingAlert). */}
      <HostingAlert isAdmin={user?.role === 'admin'} onOpenSettings={() => navigate('settings' as Page)} />
      <div className="flex flex-1 overflow-hidden">
      <Sidebar
        page={view}
        onNavigate={navigate}
        user={user}
        onLogout={handleLogout}
        companies={companies}
        companyId={companyId}
        onCompanyChange={switchCompany}
        mobile={__WEB__ && isMobile}
      />
      {/* Opaque, the same colour as the page behind it. A see-through
          scrolling pane cannot be handed to the GPU on an ordinary (100%
          scaling) screen — the browser keeps it on the main thread to protect
          sharp text — so every scroll repainted the register in script's
          time. With a background of its own it scrolls on the compositor. */}
      <main key={companyId} className="relative flex-1 overflow-auto bg-background">
        {view === 'dashboard' && (
          <Dashboard
            // Opened FROM the dashboard: Esc / Back come back to it, and a
            // figure for one company opens in that company.
            onNavigate={(p, co) => {
              setReturnTo('dashboard')
              if (co && Number(co) !== Number(companyId)) void switchCompany(String(co)).then(() => setPage(p))
              else setPage(p)
            }}
            onOpenRecord={(target, id) => openRecord(target, id)}
          />
        )}
        {view === 'bargains' && (
          <Bargains
            onOpenOrder={(id, orderCompanyId) => openRecord('orders', id, { companyId: orderCompanyId })}
            onOpenSale={(id, saleCompanyId) => openRecord('sales', id, { companyId: saleCompanyId })}
          />
        )}
        {view === 'orders' && (
          <Orders
            focusId={focus?.page === 'orders' ? focus.id : null}
            onFocusHandled={() => setFocus(null)}
            onBack={view === 'orders' && returnTo ? goBack : undefined}
            backLabel={backLabel}
            onOpenVoucher={(id, coId) => openVoucher(id, coId)}
            onPurchaseReturn={(p, coId) => {
              // Purchases → the return's form; closing a debit note comes back here.
              setReturnTo('orders')
              setFocus(null)
              setAccountsResume(p === 'accounts' ? { screen: 'external', ledgerId: null, companyId: coId } : null)
              setPage(p)
            }}
          />
        )}
        {view === 'consignment' && <Consignment />}
        {view === 'gateEntry' && <GateEntry />}
        {view === 'trading' && (
          <Trading
            // Arrived from a trading voucher on a ledger: open that deal.
            focusId={focus?.page === 'trading' ? focus.id : null}
            onFocusHandled={() => setFocus(null)}
            onOpenVoucher={openVoucher}
            onOpenInstrument={(kind, id) => openRecord(kind, id)}
            onOpenLedger={
              canAccess(user, 'accounts')
                ? (ledgerId) => {
                    ledgerFrom.current = 'trading'
                    setReturnTo('trading')
                    setAccountsResume({ screen: 'ledger', ledgerId, companyId: companyId ?? undefined, external: true })
                    setPage('accounts')
                  }
                : undefined
            }
          />
        )}
        {view === 'accounts' && (
          <Accounts
            onExit={() => setPage('dashboard')}
            resume={accountsResume}
            onResumed={() => setAccountsResume(null)}
            // A voucher opened from another page: closing it goes back there.
            onVoucherDone={returnTo ? goBack : undefined}
            // A ledger line is a pointer to a document, so it opens the
            // document's OWN page — the purchase in Purchases, the sale in
            // Sales — rather than a read-only copy of its voucher. Back there
            // returns here with the same ledger still showing.
            onOpenRecord={openRecord}
          />
        )}
        {view === 'treasury' && (
          <Treasury
            onCompanyChange={switchCompany}
            // Arrived here from an LC posting on a ledger: open that one.
            focusLcId={focus?.page === 'lc' ? focus.id : null}
            // Same from a discounted bill, which lives on the other tab.
            focusBdId={focus?.page === 'bd' ? focus.id : null}
            onFocusHandled={() => setFocus(null)}
            // Closing the LC / BD another page opened goes straight back there.
            onReturn={returnTo ? goBack : undefined}
          />
        )}
        {view === 'bankRecon' && <BankReconciliation />}
        {view === 'products' && <Products />}
        {view === 'categories' && <Categories />}
        {view === 'formulation' && <Formulation />}
        {view === 'production' && <Production />}
        {view === 'stock' && <Stock onCompanyChange={switchCompany} onOpenRecord={openRecord} />}
        {view === 'salesBargains' && (
          <SalesBargains
            onOpenSale={(id, saleCompanyId) => openRecord('sales', id, { companyId: saleCompanyId })}
            // A return row opens its credit note (its voucher, in Accounting); Esc comes back.
            onOpenVoucher={openVoucher}
          />
        )}
        {view === 'sales' && (
          <Sales
            focusId={focus?.page === 'sales' ? focus.id : null}
            onFocusHandled={() => setFocus(null)}
            onOpenOrder={(id, co) => openRecord('orders', id, { companyId: co })}
            onOpenVoucher={(id, coId) => openVoucher(id, coId)}
            onBack={view === 'sales' && returnTo ? goBack : undefined}
            backLabel={backLabel}
          />
        )}
        {view === 'suppliers' && <Suppliers />}
        {view === 'transporters' && <Transporters />}
        {view === 'customers' && <Customers />}
        {view === 'ports' && <Ports />}
        {view === 'banks' && <Banks />}
        {view === 'brokers' && <Brokers />}
        {view === 'packaging' && <Packaging />}
        {view === 'companies' && <Companies />}
        {view === 'factories' && <Factories />}
        {view === 'approvals' && <Approvals />}
        {view === 'notifications' && <Notifications />}
        {view === 'userAccess' && <UserAccess />}
        {view === 'userActivity' && <UserActivity />}
        {view === 'workAssignments' && <WorkAssignments />}
        {view === 'settings' && <Settings user={user} />}
      </main>
      </div>
      <GlobalDateRangeDialog open={periodOpen} onOpenChange={setPeriodOpen} currentPage={page} />
      {/* Gone in two seconds — a confirmation is read at a glance, and a
          card lingering over the corner of the page gets in the way. Errors
          stay longer (see below): a refusal has to be read. */}
      <Toaster richColors position="bottom-right" duration={2000} />
      {/* Drag over figures in a column → their total, Excel style. */}
      <SelectionSum />
    </div>
    </MobileMenuProvider>
    </GlobalDateRangeProvider>
    </HeaderExtrasProvider>
    </CompanyProvider>
  )
}

export default App
