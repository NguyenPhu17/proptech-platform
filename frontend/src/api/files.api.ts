import { apiClient, ApiError } from './client';
import type {
  Attachment,
  AttachmentOwnerType,
  PresignDownloadResponse,
  PresignUploadResponse,
} from '../types/models';
import { buildQueryString } from '../utils/format';

export const ALLOWED_UPLOAD_MIME_TYPES = [
  'image/jpeg',
  'image/png',
  'application/pdf',
] as const;

export type AllowedUploadMimeType = (typeof ALLOWED_UPLOAD_MIME_TYPES)[number];

export const MAX_UPLOAD_SIZE_BYTES = 10_485_760;

export interface PresignUploadRequest {
  ownerType: AttachmentOwnerType;
  ownerId: string;
  mimeType: AllowedUploadMimeType;
  sizeBytes: number;
  fileName?: string;
}

export interface ConfirmUploadRequest {
  ownerType: AttachmentOwnerType;
  ownerId: string;
  objectKey: string;
  mimeType: AllowedUploadMimeType;
  sizeBytes: number;
}

export function listFiles(
  ownerType: AttachmentOwnerType,
  ownerId: string,
): Promise<Attachment[]> {
  const query = buildQueryString({ ownerType, ownerId });
  return apiClient.get<Attachment[]>(`/files${query}`);
}

export function presignUpload(
  payload: PresignUploadRequest,
): Promise<PresignUploadResponse> {
  return apiClient.post<PresignUploadResponse>('/files/presign-upload', payload);
}

export async function uploadToPresignedUrl(
  uploadUrl: string,
  file: File,
): Promise<void> {
  const normalizedContentType = file.type.trim().toLowerCase();
  let response: Response;
  try {
    response = await fetch(uploadUrl, {
      method: 'PUT',
      headers: {
        'Content-Type': normalizedContentType,
      },
      body: file,
    });
  } catch {
    throw new ApiError(
      0,
      'Failed to upload file directly to object storage. Please verify storage availability and CORS configuration.',
    );
  }

  if (!response.ok) {
    throw new ApiError(
      response.status,
      `Object storage upload failed with status ${response.status}.`,
    );
  }
}

export function confirmUpload(
  payload: ConfirmUploadRequest,
): Promise<Attachment> {
  return apiClient.post<Attachment>('/files/confirm', payload);
}

export function presignDownload(
  attachmentId: string,
): Promise<PresignDownloadResponse> {
  return apiClient.get<PresignDownloadResponse>(
    `/files/${attachmentId}/presign-download`,
  );
}
