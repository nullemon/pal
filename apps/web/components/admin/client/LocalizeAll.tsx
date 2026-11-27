'use client'

import { fmt } from '@palscans/core/messages'
import { adminMessages } from '@palscans/core/messages/admin'
import { Button, useToast } from '@palscans/ui'
import { useRouter } from 'next/navigation'
import { useState } from 'react'
import type { RemoteImageStats } from '@/components/admin/server/chapters'
import { Hint, Panel, PanelHeader } from '@/components/admin/ui'
import { postJson } from './api'

/**
 * The "convert everything" control above the chapter list, shown only while some chapter
 * is still read from another host. One press queues them all; the worker does the rest.
 */
export function LocalizeAll({ stats }: { stats: RemoteImageStats }) {
  const m = adminMessages.admin.chapters.localize
  const { toast } = useToast()
  const router = useRouter()
  const [busy, setBusy] = useState(false)

  const run = async () => {
    setBusy(true)
    const res = await postJson<{ queued: number }>('/api/admin/chapters/localize', {})
    setBusy(false)
    if (!res.ok) {
      toast({ title: m.error, description: res.message, tone: 'danger' })
      return
    }
    toast({ title: fmt(m.queued, { n: res.data.queued }), tone: 'ok' })
    router.refresh()
  }

  return (
    <Panel className="flex flex-col gap-3">
      <PanelHeader title={m.title} />
      <p className="m-0 max-w-[72ch] text-[13px] leading-5 text-fg-muted">
        {fmt(m.body, { chapters: stats.chapters, pages: stats.pages })}
      </p>
      {stats.running > 0 ? <Hint>{fmt(m.running, { n: stats.running })}</Hint> : null}
      {stats.failed > 0 ? <Hint>{fmt(m.failed, { n: stats.failed })}</Hint> : null}
      <div className="flex flex-wrap items-center gap-3">
        <Button onClick={() => void run()} disabled={busy}>
          {busy ? m.busy : m.cta}
        </Button>
        <Hint className="text-[12.5px]">{m.hint}</Hint>
      </div>
    </Panel>
  )
}
