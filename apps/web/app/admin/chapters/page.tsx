import { formatChapterNumber } from '@palscans/core'
import { adminMessages } from '@palscans/core/messages/admin'
import { chapters, getDb, series } from '@palscans/db'
import { and, count, desc, eq, isNull } from 'drizzle-orm'
import { z } from 'zod'
import { WatermarkPill } from '@/components/admin/client/ChaptersTable'
import { LocalizeAll } from '@/components/admin/client/LocalizeAll'
import { remoteImageStats } from '@/components/admin/server/chapters'
import {
  PAGE_SIZE,
  pageSchema,
  parseSearch,
  type SearchParams,
} from '@/components/admin/server/params'
import {
  currentWatermark,
  watermarkStateFilter,
  watermarkStateSql,
} from '@/components/admin/server/watermark'
import {
  ChapterStatePill,
  EmptyRow,
  Num,
  PageHeader,
  Pagination,
  selectClass,
  Table,
  Td,
  Th,
  When,
} from '@/components/admin/ui'
import { withPermission } from '@/lib/auth'

const schema = z.object({
  state: z
    .enum(['draft', 'processing', 'ready', 'scheduled', 'published', 'failed', 'removed'])
    .optional()
    .catch(undefined),
  series: z.coerce.number().int().positive().optional().catch(undefined),
  chapter: z.coerce.number().int().positive().optional().catch(undefined),
  /** Which chapters carry the watermark configured now (docs/03 "Re-applying the mark"). */
  mark: z.enum(['current', 'stale', 'unknown', 'unmarkable']).optional().catch(undefined),
  page: pageSchema,
})

export default async function AdminChaptersPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>
}) {
  await withPermission('chapter.read', { returnTo: '/admin/chapters' })
  const p = parseSearch(schema, await searchParams)
  const db = await getDb()
  const { fingerprint } = await currentWatermark()
  const where = and(
    isNull(chapters.deletedAt),
    p.state ? eq(chapters.state, p.state) : undefined,
    p.series ? eq(chapters.seriesId, p.series) : undefined,
    p.chapter ? eq(chapters.id, p.chapter) : undefined,
    p.mark ? watermarkStateFilter(fingerprint, p.mark) : undefined,
  )
  const [rows, [total], remote] = await Promise.all([
    db
      .select({
        id: chapters.id,
        number: chapters.number,
        title: chapters.title,
        state: chapters.state,
        isPremium: chapters.isPremium,
        publishedAt: chapters.publishedAt,
        pageCount: chapters.pageCount,
        viewCount: chapters.viewCount,
        seriesId: chapters.seriesId,
        seriesTitle: series.title,
        seriesSlug: series.slug,
        updatedAt: chapters.updatedAt,
        watermark: watermarkStateSql(fingerprint),
      })
      .from(chapters)
      .innerJoin(series, eq(series.id, chapters.seriesId))
      .where(where)
      .orderBy(desc(chapters.updatedAt))
      .limit(PAGE_SIZE)
      .offset((p.page - 1) * PAGE_SIZE),
    db.select({ n: count() }).from(chapters).where(where),
    remoteImageStats(db),
  ])
  const pages = Math.max(1, Math.ceil((total?.n ?? 0) / PAGE_SIZE))
  const m = adminMessages.admin.chapters
  const hrefFor = (page: number) => {
    const u = new URLSearchParams()
    if (p.state) u.set('state', p.state)
    if (p.series) u.set('series', String(p.series))
    if (p.mark) u.set('mark', p.mark)
    u.set('page', String(page))
    return `/admin/chapters?${u.toString()}`
  }
  return (
    <>
      <PageHeader title={m.title} subtitle={m.subtitle} />
      {remote.chapters > 0 ? <LocalizeAll stats={remote} /> : null}
      <form className="flex items-center gap-2" method="get" action="/admin/chapters">
        {p.series ? <input type="hidden" name="series" value={p.series} /> : null}
        <select
          name="state"
          defaultValue={p.state ?? ''}
          className={`${selectClass} w-44`}
          aria-label={m.colState}
        >
          <option value="">{adminMessages.admin.all}</option>
          {Object.entries(m.states).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </select>
        <select
          name="mark"
          defaultValue={p.mark ?? ''}
          className={`${selectClass} w-44`}
          aria-label={m.markFilter}
        >
          <option value="">{`${m.markFilter}: ${adminMessages.admin.all}`}</option>
          {(['current', 'stale', 'unknown', 'unmarkable'] as const).map((k) => (
            <option key={k} value={k}>
              {m.mark[k]}
            </option>
          ))}
        </select>
        <button
          type="submit"
          className="h-9 rounded-md border border-line bg-surface-1 px-3 text-[13px] font-semibold hover:bg-surface-2"
        >
          {adminMessages.admin.apply}
        </button>
      </form>
      <Table>
        <thead>
          <tr>
            <Th>{m.colChapter}</Th>
            <Th>{m.colSeries}</Th>
            <Th>{m.colState}</Th>
            <Th>{m.colMark}</Th>
            <Th align="right">{m.colPages}</Th>
            <Th>{m.colPremium}</Th>
            <Th>{m.colPublished}</Th>
            <Th align="right">{m.colViews}</Th>
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 ? <EmptyRow colSpan={8} /> : null}
          {rows.map((r) => (
            <tr key={r.id} className="hover:bg-surface-2/60">
              <Td>
                <a
                  href={`/admin/series/${r.seriesId}?tab=chapters`}
                  className="font-semibold hover:text-brand-hover"
                >
                  Ch. {formatChapterNumber(r.number)}
                </a>
                {r.title ? <span className="ml-2 text-fg-muted">{r.title}</span> : null}
                {r.state === 'published' ? (
                  <a
                    href={`/series/${r.seriesSlug}/chapter-${formatChapterNumber(r.number)}`}
                    className="ml-2 text-[12px] text-fg-subtle hover:text-brand-hover"
                  >
                    {adminMessages.admin.view} ↗
                  </a>
                ) : null}
              </Td>
              <Td className="max-w-[260px] truncate text-fg-muted">{r.seriesTitle}</Td>
              <Td>
                <ChapterStatePill state={r.state} />
              </Td>
              <Td>
                <WatermarkPill state={r.watermark} />
              </Td>
              <Td align="right">
                {/* The page count is the way in to the page editor: the number is what an
                    operator is looking at when they notice it is wrong. */}
                <a
                  href={`/admin/chapters/${r.id}/pages`}
                  className="hover:text-brand-hover"
                  title={adminMessages.pageEditor.title}
                >
                  <Num>{r.pageCount}</Num>
                </a>
              </Td>
              <Td>
                {r.isPremium ? (
                  <span className="text-[11px] font-bold uppercase tracking-[0.06em] text-gold">
                    Premium
                  </span>
                ) : (
                  '—'
                )}
              </Td>
              <Td className="text-fg-muted">
                <When date={r.publishedAt} />
              </Td>
              <Td align="right">
                <Num>{r.viewCount}</Num>
              </Td>
            </tr>
          ))}
        </tbody>
      </Table>
      <Pagination page={p.page} pages={pages} hrefFor={hrefFor} />
    </>
  )
}
