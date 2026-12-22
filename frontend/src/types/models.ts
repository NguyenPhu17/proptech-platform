import type { AuthUser } from './auth';

export type DecimalString = string;

export type RoomStatus = 'VACANT' | 'OCCUPIED' | 'MAINTENANCE';

export type ContractStatus = 'ACTIVE' | 'TERMINATED' | 'EXPIRED';

export type InvoiceStatus = 'PENDING' | 'PAID' | 'OVERDUE' | 'CANCELLED';

export type TicketPriority = 'LOW' | 'MEDIUM' | 'HIGH';

export type TicketStatus = 'OPEN' | 'IN_PROGRESS' | 'RESOLVED' | 'CLOSED';

export type AttachmentOwnerType =
  | 'USER_ID_CARD'
  | 'CONTRACT'
  | 'TICKET'
  | 'PAYMENT_PROOF';

export type NotificationChannel = 'EMAIL' | 'TELEGRAM';

export type NotificationStatus = 'SENT' | 'FAILED';

export interface Building {
  id: string;
  name: string;
  address: string;
  ownerId: string;
  electricityUnitPrice: DecimalString;
  waterUnitPrice: DecimalString;
  createdAt: string;
}

export interface BuildingDetail extends Building {
  managers: AuthUser[];
}

export interface BuildingManager {
  buildingId: string;
  managerId: string;
  manager?: AuthUser;
}

export interface Room {
  id: string;
  buildingId: string;
  code: string;
  floor: number;
  areaSqm: DecimalString;
  baseRent: DecimalString;
  status: RoomStatus;
}

export interface RoomSummary {
  id: string;
  buildingId: string;
  code: string;
  floor: number;
  status: RoomStatus;
}

export interface Contract {
  id: string;
  roomId: string;
  tenantId: string;
  startDate: string;
  endDate: string;
  depositAmount: DecimalString;
  monthlyRent: DecimalString;
  status: ContractStatus;
  createdAt: string;
  room: RoomSummary;
  tenant: AuthUser;
}

export interface MeterReading {
  id: string;
  roomId: string;
  billingMonth: string;
  electricPrev: DecimalString;
  electricCurr: DecimalString;
  waterPrev: DecimalString;
  waterCurr: DecimalString;
  recordedBy: string;
  recordedAt: string;
  room: RoomSummary;
  recorder: AuthUser;
}

export interface InvoiceRoomSummary extends RoomSummary {
  building: {
    id: string;
    name: string;
  };
}

export interface InvoiceContractSummary {
  id: string;
  tenantId: string;
  status: ContractStatus;
  tenant: AuthUser;
}

export interface Invoice {
  id: string;
  contractId: string;
  roomId: string;
  billingMonth: string;
  rentAmount: DecimalString;
  electricAmount: DecimalString;
  waterAmount: DecimalString;
  serviceFee: DecimalString;
  totalAmount: DecimalString;
  dueDate: string;
  status: InvoiceStatus;
  createdAt: string;
  paidAt: string | null;
  room: InvoiceRoomSummary;
  contract: InvoiceContractSummary;
}

export interface Ticket {
  id: string;
  roomId: string;
  createdBy: string;
  assignedTo: string | null;
  title: string;
  description: string;
  priority: TicketPriority;
  status: TicketStatus;
  createdAt: string;
  updatedAt: string;
  room: RoomSummary;
  creator: AuthUser;
  assignee: AuthUser | null;
}

export interface Attachment {
  id: string;
  ownerType: AttachmentOwnerType;
  ownerId: string;
  bucket: string;
  objectKey: string;
  mimeType: string;
  sizeBytes: number;
  uploadedBy: string;
  createdAt: string;
}

export interface PresignUploadResponse {
  uploadUrl: string;
  objectKey: string;
  bucket: string;
  expiresIn: number;
}

export interface PresignDownloadResponse {
  downloadUrl: string;
  expiresIn: number;
  attachment: Attachment;
}

export interface NotificationLog {
  id: string;
  invoiceId: string;
  channel: NotificationChannel;
  recipient: string;
  status: NotificationStatus;
  errorMessage: string | null;
  sentAt: string;
}
