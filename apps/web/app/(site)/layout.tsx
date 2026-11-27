import { ToastProvider } from '@palscans/ui'
import type { ReactNode } from 'react'
import { AdIsolation } from '@/components/shell/AdIsolation'
import { AnnouncementBar } from '@/components/shell/AnnouncementBar'
import { BottomNav } from '@/components/shell/BottomNav'
import { CustomCode, CustomFooterCode } from '@/components/shell/CustomCode'
import { Footer } from '@/components/shell/Footer'
import { Header } from '@/components/shell/Header'
import { PreviewBar } from '@/components/shell/PreviewBar'
import { TrafficBeacon } from '@/components/views/TrafficBeacon'
import { SiteCopyProvider } from '@/lib/copy/SiteCopyProvider'

/**
 * Public-site chrome. Admin and auth route groups render their own layouts. `useToast` works
 * anywhere below.
 *
 * Async now that the header, footer, bottom nav and announcement bar are operator-editable
 * (docs/15). That does not make the routes below dynamic: every one of those components
 * reads the same cached settings entry and nothing request-scoped — see `lib/chrome/load.ts`.
 *
 * `<CustomCode>` and `<CustomFooterCode>` (docs/15 "Advanced") are mounted here and only
 * here. They are the operator's own CSS and HTML, so they must never be in the tree of the
 * admin panel, the staff door or the auth pages — all of which are sibling route groups
 * with their own layouts. Mounting them in `app/layout.tsx` would put them on `/admin`.
 */
export default function SiteLayout({ children }: { children: ReactNode }) {
  return (
    <SiteCopyProvider>
      <ToastProvider>
        <CustomCode />
        <AdIsolation />
        <AnnouncementBar />
        <Header />
        <main
          id="main"
          /* The mobile tab bar, plus the anchor ad when one is up (`--anchor-h`, globals.css).
             Desktop has no tab bar, so there it is the anchor alone. */
          className="pb-[calc(4rem+env(safe-area-inset-bottom)+var(--anchor-h))] md:pb-[var(--anchor-h)]"
        >
          {children}
        </main>
        <Footer />
        <BottomNav />
        <CustomFooterCode />
        {/* Renders nothing at all unless this request is a staff draft preview (docs/15). */}
        <PreviewBar />
        {/* One request per visit, counting where it came from (docs/13). Here rather than
            on the chapter page: a shared link lands wherever it was pointed. */}
        <TrafficBeacon />
      </ToastProvider>
    </SiteCopyProvider>
  )
}
