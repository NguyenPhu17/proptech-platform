import { apiClient } from './client';
import type { Ticket, TicketPriority, TicketStatus } from '../types/models';
import { buildQueryString } from '../utils/format';

export interface QueryTicketsParams {
  buildingId?: string;
  roomId?: string;
  status?: TicketStatus;
  priority?: TicketPriority;
}

export interface CreateTicketRequest {
  roomId: string;
  title: string;
  description: string;
  priority?: TicketPriority;
  assignedTo?: string;
}

export interface UpdateTicketStatusRequest {
  status: TicketStatus;
  assignedTo?: string;
}

export function listTickets(
  query: QueryTicketsParams = {},
): Promise<Ticket[]> {
  const qs = buildQueryString({
    buildingId: query.buildingId,
    roomId: query.roomId,
    status: query.status,
    priority: query.priority,
  });
  return apiClient.get<Ticket[]>(`/tickets${qs}`);
}

export function getTicket(id: string): Promise<Ticket> {
  return apiClient.get<Ticket>(`/tickets/${id}`);
}

export function createTicket(payload: CreateTicketRequest): Promise<Ticket> {
  const body: CreateTicketRequest = {
    roomId: payload.roomId,
    title: payload.title.trim(),
    description: payload.description.trim(),
  };

  if (payload.priority !== undefined) {
    body.priority = payload.priority;
  }
  if (
    payload.assignedTo !== undefined &&
    payload.assignedTo.trim().length > 0
  ) {
    body.assignedTo = payload.assignedTo.trim();
  }

  return apiClient.post<Ticket>('/tickets', body);
}

export function updateTicketStatus(
  id: string,
  payload: UpdateTicketStatusRequest,
): Promise<Ticket> {
  const body: UpdateTicketStatusRequest = {
    status: payload.status,
  };

  if (
    payload.assignedTo !== undefined &&
    payload.assignedTo.trim().length > 0
  ) {
    body.assignedTo = payload.assignedTo.trim();
  }

  return apiClient.patch<Ticket>(`/tickets/${id}/status`, body);
}
