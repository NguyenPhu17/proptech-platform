import { useId, useRef, useState, type ChangeEvent } from 'react';
import {
  ALLOWED_UPLOAD_MIME_TYPES,
  MAX_UPLOAD_SIZE_BYTES,
  confirmUpload,
  presignUpload,
  uploadToPresignedUrl,
  type AllowedUploadMimeType,
} from '../../api/files.api';
import type { Attachment, AttachmentOwnerType } from '../../types/models';
import { formatFileSize, getErrorMessage } from '../../utils/format';

export interface PresignedFileUploadProps {
  ownerType: AttachmentOwnerType;
  ownerId: string;
  label?: string;
  description?: string;
  disabled?: boolean;
  onUploaded?: (attachment: Attachment) => void;
}

type UploadStage = 'idle' | 'presigning' | 'uploading' | 'confirming';

const STAGE_LABELS: Record<Exclude<UploadStage, 'idle'>, string> = {
  presigning: 'Preparing secure upload...',
  uploading: 'Uploading to storage...',
  confirming: 'Confirming upload...',
};

function isAllowedMimeType(value: string): value is AllowedUploadMimeType {
  return (ALLOWED_UPLOAD_MIME_TYPES as readonly string[]).includes(value);
}

export function PresignedFileUpload({
  ownerType,
  ownerId,
  label = 'Upload attachment',
  description = 'Allowed formats: JPG, PNG, PDF (max 10 MB).',
  disabled = false,
  onUploaded,
}: PresignedFileUploadProps) {
  const inputId = useId();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [stage, setStage] = useState<UploadStage>('idle');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  const isBusy = stage !== 'idle';

  const resetInput = () => {
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  };

  const handleFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    setErrorMessage(null);
    setSuccessMessage(null);

    if (!file) {
      return;
    }

    const normalizedMimeType = file.type.trim().toLowerCase();
    if (!isAllowedMimeType(normalizedMimeType)) {
      setErrorMessage(
        'Invalid file type. Only JPEG, PNG, and PDF files are allowed.',
      );
      resetInput();
      return;
    }

    if (file.size <= 0) {
      setErrorMessage('The selected file is empty.');
      resetInput();
      return;
    }

    if (file.size > MAX_UPLOAD_SIZE_BYTES) {
      setErrorMessage(
        `File is too large (${formatFileSize(file.size)}). Maximum allowed size is 10 MB.`,
      );
      resetInput();
      return;
    }

    try {
      setStage('presigning');
      const presigned = await presignUpload({
        ownerType,
        ownerId,
        mimeType: normalizedMimeType,
        sizeBytes: file.size,
        fileName: file.name || undefined,
      });

      setStage('uploading');
      await uploadToPresignedUrl(presigned.uploadUrl, file);

      setStage('confirming');
      const attachment = await confirmUpload({
        ownerType,
        ownerId,
        objectKey: presigned.objectKey,
        mimeType: normalizedMimeType,
        sizeBytes: file.size,
      });

      setSuccessMessage(`Uploaded "${file.name}" successfully.`);
      onUploaded?.(attachment);
    } catch (error) {
      setErrorMessage(
        getErrorMessage(error, 'Failed to upload file. Please try again.'),
      );
    } finally {
      setStage('idle');
      resetInput();
    }
  };

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <label
            htmlFor={inputId}
            className="block text-sm font-medium text-slate-700"
          >
            {label}
          </label>
          <p className="text-xs text-slate-500">{description}</p>
        </div>

        <label
          htmlFor={inputId}
          className={`inline-flex items-center gap-2 rounded-lg border px-3 py-2 text-sm font-medium transition ${
            disabled || isBusy
              ? 'cursor-not-allowed border-slate-200 bg-slate-100 text-slate-400'
              : 'cursor-pointer border-indigo-200 bg-indigo-50 text-indigo-700 hover:bg-indigo-100'
          }`}
        >
          {isBusy ? (
            <span className="h-4 w-4 animate-spin rounded-full border-2 border-indigo-600 border-t-transparent" />
          ) : (
            <svg
              className="h-4 w-4"
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
              strokeWidth={2}
              aria-hidden="true"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M3 16.5v2.25A2.25 2.25 0 005.25 21h13.5A2.25 2.25 0 0021 18.75V16.5m-13.5-9L12 3m0 0l4.5 4.5M12 3v13.5"
              />
            </svg>
          )}
          <span>{isBusy ? STAGE_LABELS[stage] : 'Choose file'}</span>
        </label>

        <input
          ref={fileInputRef}
          id={inputId}
          type="file"
          accept={ALLOWED_UPLOAD_MIME_TYPES.join(',')}
          disabled={disabled || isBusy}
          onChange={handleFileChange}
          className="sr-only"
        />
      </div>

      {errorMessage && (
        <div
          role="alert"
          className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700"
        >
          {errorMessage}
        </div>
      )}

      {successMessage && (
        <div
          role="status"
          className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-700"
        >
          {successMessage}
        </div>
      )}
    </div>
  );
}
