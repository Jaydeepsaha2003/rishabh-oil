import { createContext, useContext } from 'react'
import { inkOn } from '@/lib/utils'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type CompanyRow = Record<string, any>

export interface CompanyContextValue {
  companies: CompanyRow[]
  companyId: number
  onCompanyChange: (id: string) => void
  // "All companies" in the header switch of Purchases and Sales: the registers
  // list every company's entries. Work on one is done in its own company, so a
  // click on another company's row switches to it and opens the record there.
  allCompanies?: boolean
  setAllCompanies?: (v: boolean) => void
  openInCompany?: (target: 'orders' | 'sales' | 'trading' | 'lc' | 'bd', id: number, companyId: number) => void
}

// Lets PageHeader (rendered separately by every single page) offer a company
// switcher without threading companies/companyId/onCompanyChange through
// every page's own props — App.tsx is the one place that actually holds
// this state; everything else just reads it.
const CompanyContext = createContext<CompanyContextValue>({
  companies: [],
  companyId: 0,
  onCompanyChange: () => {}
})

export const CompanyProvider = CompanyContext.Provider

export function useCompany(): CompanyContextValue {
  return useContext(CompanyContext)
}

// The company chip on "All companies" rows, filled with the colour picked for
// that company on the Companies page (as the bargains' Company column is);
// no colour picked, no colour shown - a plain outlined name.
export function CompanyTag({ id, name, className }: { id: unknown; name: unknown; className?: string }): React.JSX.Element {
  const { companies } = useContext(CompanyContext)
  const bg = String(companies.find((c) => Number(c.id) === Number(id))?.colour || '')
  return (
    <span
      className={`whitespace-nowrap rounded px-1.5 py-0.5 text-[10px] font-bold tracking-normal ${bg ? '' : 'border border-[#D6E2D6] bg-white text-[#33473E]'} ${className || ''}`}
      style={bg ? { background: bg, color: inkOn(bg) } : undefined}
    >
      {String(name || '')}
    </span>
  )
}

// The notification bell used to float over every page on `position: fixed`,
// which meant reserving a strip of padding in the header and hoping nothing
// grew into it. It now renders inside the header row like any other control;
// this carries the two things it needs from App without threading them
// through 26 pages.
export interface HeaderExtrasValue {
  bell?: React.ReactNode
  /**
   * The same bell, drawn for a phone's top bar. The mobile pages replace the
   * desktop PageHeader wholesale, so the header's own bell never reaches
   * them — this is what MobileBar puts on every mobile screen.
   */
  mobileBell?: React.ReactNode
}

const HeaderExtrasContext = createContext<HeaderExtrasValue>({})

export const HeaderExtrasProvider = HeaderExtrasContext.Provider

export function useHeaderExtras(): HeaderExtrasValue {
  return useContext(HeaderExtrasContext)
}
