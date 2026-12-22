import { apiClient } from './client';
import type { MeterReading } from '../types/models';
import { buildQueryString } from '../utils/format';

export interface QueryMeterReadingsParams {
  buildingId?: string;
  roomId?: string;
  billingMonth?: string;
}

export interface CreateMeterReadingRequest {
  roomId: string;
  billingMonth: string;
  electricPrev: number;
  electricCurr: number;
  waterPrev: number;
  waterCurr: number;
}

export function listMeterReadings(
  query: QueryMeterReadingsParams = {},
): Promise<MeterReading[]> {
  const qs = buildQueryString({
    buildingId: query.buildingId,
    roomId: query.roomId,
    billingMonth: query.billingMonth,
  });
  return apiClient.get<MeterReading[]>(`/meter-readings${qs}`);
}

export function getMeterReading(id: string): Promise<MeterReading> {
  return apiClient.get<MeterReading>(`/meter-readings/${id}`);
}

export function createMeterReading(
  payload: CreateMeterReadingRequest,
): Promise<MeterReading> {
  return apiClient.post<MeterReading>('/meter-readings', payload);
}
