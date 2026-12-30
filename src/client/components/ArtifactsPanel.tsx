import { Download, FileImage, FileText } from 'lucide-react'
import type { ArtifactRecord } from '../lib/api'
import { taskArtifactDownloadUrl, taskArtifactPreviewUrl } from '../lib/api'

function isImage(mimeType: string): boolean {
  return mimeType.startsWith('image/')
}

function formatBytes(size: number): string {
  if (size < 1024) return `${size} B`
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`
  return `${(size / (1024 * 1024)).toFixed(1)} MB`
}

export function ArtifactsPanel({
  taskId,
  artifacts
}: {
  taskId: string
  artifacts: ArtifactRecord[]
}) {
  if (!artifacts || artifacts.length === 0) {
    return (
      <section className="rounded-xl border border-border bg-card p-4 text-card-foreground">
        <h3 className="text-sm font-semibold">Artifacts</h3>
        <p className="mt-2 text-xs text-muted-foreground">No artifacts yet.</p>
      </section>
    )
  }

  return (
    <section className="rounded-xl border border-border bg-card p-4 text-card-foreground">
      <h3 className="text-sm font-semibold">Artifacts</h3>
      <p className="mt-0.5 text-xs text-muted-foreground">Screenshots and generated files for this task.</p>
      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        {artifacts.map((artifact) => {
          const previewUrl = artifact.previewUrl || taskArtifactPreviewUrl(taskId, artifact.id)
          const downloadUrl = artifact.downloadUrl || taskArtifactDownloadUrl(taskId, artifact.id)
          return (
            <article key={artifact.id} className="rounded-lg border border-border bg-background/40 p-3">
              {isImage(artifact.mimeType) ? (
                <img
                  src={previewUrl}
                  alt={artifact.fileName}
                  className="mb-3 max-h-48 w-full rounded-md border border-border object-contain"
                />
              ) : (
                <div className="mb-3 flex h-24 items-center justify-center rounded-md border border-border bg-muted/40">
                  <FileText className="size-8 text-muted-foreground" />
                </div>
              )}
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="truncate text-xs font-medium">{artifact.fileName}</p>
                  <p className="mt-0.5 text-[11px] text-muted-foreground">
                    {artifact.mimeType} · {formatBytes(artifact.size)}
                  </p>
                  <p className="mt-0.5 text-[11px] text-muted-foreground">
                    {new Date(artifact.createdAt).toLocaleString()}
                  </p>
                </div>
                {isImage(artifact.mimeType) ? <FileImage className="size-4 shrink-0 text-muted-foreground" /> : null}
              </div>
              <a
                href={downloadUrl}
                download={artifact.fileName}
                className="mt-3 inline-flex items-center gap-1.5 rounded-md border border-border px-2 py-1 text-xs font-medium text-primary transition-colors hover:bg-accent"
              >
                <Download className="size-3.5" />
                Download
              </a>
            </article>
          )
        })}
      </div>
    </section>
  )
}
