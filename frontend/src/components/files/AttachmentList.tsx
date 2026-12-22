import { useEffect, useState } from 'react';
import { listFiles, presignDownload } from '../../api/files.api';
import type { Attachment, AttachmentOwnerType } from '../../types/models';
import {
  formatDateTime,
  formatFileSize,
  getErrorMessage,
  getObjectKeyDisplayName,
} from '../../utils/format';

export interface AttachmentListProps {
  ownerType: AttachmentOwnerType;
  ownerId: string;
  refreshKey?: number;
  items?: Attachment[];
  emptyMessage?: string;
}

const MIME_BADGE_LABELS: Record<string, string> = {
  'image/jpeg': 'JPEG',
  'image/png': 'PNG',
  'application/pdf': 'PDF',
};

export function AttachmentList({
  ownerType,
  ownerId,
  refreshKey = 0,
  items,
  emptyMessage = 'No attachments uploaded yet.',
}: AttachmentListProps) {
  const [fetchedItems, setFetchedItems] = useState<Attachment[]>([]);
  const [isLoading, setIsLoading] = useState<boolean>(items === undefined);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const [fallbackDownload, setFallbackDownload] = useState<{
    displayName: string;
    url: string;
  } | null>(null);

  useEffect(() => {
    if (items !== undefined) {
      setIsLoading(false);
      setLoadError(null);
      return;
    }

    let isCancelled = false;

    async function load() {
      setIsLoading(true);
      setLoadError(null);
      try {
        const result = await listFiles(ownerType, ownerId);
        if (!isCancelled) {
          setFetchedItems(result);
        }
      } catch (error) {
        if (!isCancelled) {
          setLoadError(getErrorMessage(error, 'Failed to load attachments.'));
        }
      } finally {
        if (!isCancelled) {
          setIsLoading(false);
        }
      }
    }

    void load();

    return () => {
      isCancelled = true;
    };
  }, [ownerType, ownerId, refreshKey, items]);

  const attachments = items ?? fetchedItems;

  const handleOpen = async (attachment: Attachment) => {
    setDownloadError(null);
    setFallbackDownload(null);
    setDownloadingId(attachment.id);

    const previewWindow = window.open('', '_blank');
    if (previewWindow) {
      previewWindow.opener = null;
    }

    try {
      const response = await presignDownload(attachment.id);
      if (previewWindow && !previewWindow.closed) {
        previewWindow.location.replace(response.downloadUrl);
        return;
      }

      const displayName = getObjectKeyDisplayName(attachment.objectKey);
      const anchor = document.createElement('a');
      anchor.href = response.downloadUrl;
      anchor.target = '_blank';
      anchor.rel = 'noopener noreferrer';
      anchor.style.display = 'none';
      document.body.appendChild(anchor);
      anchor.click();
      document.body.removeChild(anchor);

      setFallbackDownload({
        displayName,
        url: response.downloadUrl,
      });
    } catch (error) {
      if (previewWindow && !previewWindow.closed) {
        previewWindow.close();
      }
      setDownloadError(
        getErrorMessage(error, 'Failed to generate download link.'),
      );
    } finally {
      setDownloadingId(null);
    }
  };

  if (isLoading) {
    return (
      <div className="flex items-center gap-2 py-4 text-sm text-slate-500">
        <span className="h-4 w-4 animate-spin rounded-full border-2 border-indigo-600 border-t-transparent" />
        <span>Loading attachments...</span>
      </div>
    );
  }

  if (loadError) {
    return (
      <div
        role="alert"
        className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700"
      >
        {loadError}
      </div>
    );
  }

  return (
    <div className="space-y-2">
      {downloadError && (
        <div
          role="alert"
          className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700"
        >
          {downloadError}
        </div>
      )}

      {fallbackDownload && (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800"
        >
          <span>
            Popup was blocked by your browser. If the file did not open,{' '}
            <a
              href={fallbackDownload.url}
              target="_blank"
              rel="noopener noreferrer"
              className="font-semibold underline hover:text-amber-950"
            >
              open {fallbackDownload.displayName}
            </a>
            .
          </span>
          <button
            type="button"
            onClick={() => setFallbackDownload(null)}
            className="font-medium text-amber-900 hover:underline"
          >
            Dismiss
          </button>
        </div>
      )}

      {attachments.length === 0 ? (
        <div className="rounded-lg border border-dashed border-slate-300 bg-slate-50 px-4 py-5 text-center text-xs text-slate-500">
          {emptyMessage}
        </div>
      ) : (
        <ul className="divide-y divide-slate-200 rounded-lg border border-slate-200 bg-white">
          {attachments.map((attachment) => {
            const displayName = getObjectKeyDisplayName(attachment.objectKey);
            const mimeLabel =
              MIME_BADGE_LABELS[attachment.mimeType] ?? attachment.mimeType;
            const isOpening = downloadingId === attachment.id;

            return (
              <li
                key={attachment.id}
                className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-2.5"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="inline-flex shrink-0 rounded bg-slate-100 px-1.5 py-0.5 text-[11px] font-semibold text-slate-700">
                      {mimeLabel}
                    </span>
                    <p
                      className="truncate text-sm font-medium text-slate-800"
                      title={attachment.objectKey}
                    >
                      {displayName}
                    </p>
                  </div>
                  <p className="mt-0.5 text-xs text-slate-500">
                    {formatFileSize(attachment.sizeBytes)} · Uploaded{' '}
                    {formatDateTime(attachment.createdAt)}
                  </p>
                </div>

                <button
                  type="button"
                  onClick={() => void handleOpen(attachment)}
                  disabled={isOpening}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 transition hover:bg-slate-50 hover:text-slate-900 disabled:cursor-not-allowed disabled:opacity-60"
                >
                  {isOpening ? (
                    <span>Opening...</span>
                  ) : (
                    <>
                      <svg
                        className="h-3.5 w-3.5"
                        fill="none"
                        viewBox="0 0 24 24"
                        stroke="currentColor"
                        strokeWidth={2}
                        aria-hidden="true"
                      >
                        <path
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          d="M13.5 6H5.25A2.25 2.25 0 003 8.25v10.5A2.25 2.25 0 005.25 21h10.5A2.25 2.25 0 0018 18.75V10.5m-10.5 6L21 3m0 0h-5.25M21 3v5.25"
                        />
                      </svg>
                      <span>View / Download</span>
                    </>
                  )}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
