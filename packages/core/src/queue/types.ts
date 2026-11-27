/**
 * One Queue interface: BullMQ when REDIS_URL is set, an in-process MemoryQueue otherwise.
 * Job names and payloads are typed through `JobMap` so producers and workers agree.
 */
export interface JobMap {
  'chapter.process': { chapterId: number }
  'chapter.publish': { chapterId: number }
  /**
   * Download a pasted image-host gallery into the chapter's originals, then hand over to
   * `chapter.process` (`@palscans/core/gallery`). Separate from the encode because it is
   * network-bound and retried on its own: a gallery that 429s should not burn an encode
   * attempt.
   */
  'chapter.fetch': { chapterId: number }
  /**
   * Swap one page of a chapter for an uploaded image, in place.
   *
   * Separate from `chapter.process`, which rebuilds every page of a chapter from its
   * sources. This exists for the chapter that has no sources: one imported in remote mode
   * holds its pages on the host it came from, so there is no document to edit and no run to
   * re-run — but a single bad page is still the most common thing an operator needs to fix.
   * The job encodes the upload, writes it to our own storage, and points that one row at
   * it, leaving the chapter's other pages exactly where they are.
   */
  'chapter.page.replace': { chapterId: number; idx: number; key: string }
  /**
   * Copy a chapter that was left on its image host into our storage as AVIF/WebP, while it
   * stays published (`apps/worker/src/jobs/chapter-localize.ts`).
   */
  'chapter.localize': { chapterId: number }
  /** Re-encode an uploaded cover / banner original into the public variants (docs/03). */
  'series.art': { seriesId: number; kind: 'cover' | 'banner'; key: string }
  'sitemap.build': { kind: 'full' | 'incremental'; seriesIds?: number[] }
  'notify.new_chapter': { chapterId: number }
  'notify.comment': { commentId: number; kind: 'reply' | 'mention' | 'reaction' }
  'email.send': { to: string; template: string; vars: Record<string, string> }
  /**
   * Roll `view_events` into the daily stats tables and the denormalised view counters
   * (docs/02). Empty payload = the default trailing window; `from` / `to` (YYYY-MM-DD) ask
   * for a backfill over a wider one.
   */
  'stats.rollup': { from?: string; to?: string }
  'webhook.deliver': { webhookId: number; event: string; payload: Record<string, unknown> }
  /** Walk the legacy WordPress site and import it, one resumable batch at a time (docs/17 §E). */
  'import.run': { runId: number }
  /**
   * Bring already-processed chapters onto the watermark configured now (docs/03
   * "Re-applying the mark"). The run document in `settings.watermark_reapply` is the
   * checkpoint, so a redelivery resumes rather than restarting.
   */
  'watermark.reapply': { runId: string }
  /**
   * Dump the database, verify it with `pg_restore -l`, upload it to the private backups
   * bucket and prune the retention window (docs/17 §G, docs/18 §9). The scheduler is the
   * usual producer; `Admin → System → Backup` enqueues the same job with `trigger: 'manual'`.
   */
  'db.backup': { trigger?: 'schedule' | 'manual'; actorId?: number }
  /**
   * Copy one durable object into the image backup bucket (docs/08 "The mirror"). Enqueued
   * by the storage router after every write it sees, and by the reconcile sweep for
   * everything it does not — a browser uploading straight to a presigned URL never passes
   * through the app, so the sweep is the only thing that catches those.
   */
  'object.mirror': { profile: 'public' | 'private'; key: string }
  /**
   * Diff the primary buckets against the mirror and enqueue whatever is missing. Cheap by
   * design: two listings and a set difference, not a HEAD per object.
   */
  'object.reconcile': { limit?: number }
  /**
   * Re-read the manifests a series follows and import the chapters that appeared since the
   * last check (docs/03 "Keeping a manifest in sync"). Empty payload = every source that is
   * due; `sourceId` is one source, which is how the panel's "Check now" button asks.
   */
  'manifest.sync': { sourceId?: number }
}
export type JobName = keyof JobMap

export interface JobOptions {
  /** Delay in ms before the job becomes runnable. */
  delayMs?: number
  /** Dedupe: a second add with the same id while the first is pending is ignored. */
  jobId?: string
  attempts?: number
  priority?: number
}

export interface Job<N extends JobName = JobName> {
  id: string
  name: N
  data: JobMap[N]
  attemptsMade: number
}

export type JobHandler<N extends JobName> = (job: Job<N>) => Promise<void>

export interface QueueStats {
  waiting: number
  active: number
  completed: number
  failed: number
  delayed: number
}

export interface Queue {
  readonly kind: 'memory' | 'bullmq'
  readonly name: string
  add<N extends JobName>(name: N, data: JobMap[N], opts?: JobOptions): Promise<string>
  /** Register a handler for a job name; starts processing. */
  process<N extends JobName>(name: N, handler: JobHandler<N>, concurrency?: number): void
  stats(): Promise<QueueStats>
  /** Waits for in-flight jobs to finish, then releases connections. */
  close(): Promise<void>
}
