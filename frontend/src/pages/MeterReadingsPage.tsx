import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type FormEvent,
} from 'react';
import { listBuildings } from '../api/buildings.api';
import { ApiError } from '../api/client';
import {
  createMeterReading,
  listMeterReadings,
} from '../api/meter-readings.api';
import { listRooms } from '../api/rooms.api';
import { Modal } from '../components/ui/Modal';
import type { Building, MeterReading, Room } from '../types/models';
import {
  BILLING_MONTH_REGEX,
  formatDateTime,
  formatNumber,
  getErrorMessage,
  toValidBillingMonth,
} from '../utils/format';

const MAX_METER_VALUE = 9_999_999_999.99;

interface MeterReadingFormState {
  buildingId: string;
  roomId: string;
  billingMonth: string;
  electricPrev: string;
  electricCurr: string;
  waterPrev: string;
  waterCurr: string;
}

function getCurrentBillingMonth(): string {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  return `${year}-${month}`;
}

function hasAtMostTwoDecimals(value: string): boolean {
  const trimmed = value.trim();
  return /^\d+(\.\d{1,2})?$/.test(trimmed);
}

function createEmptyForm(
  buildingId: string,
  roomId: string,
): MeterReadingFormState {
  return {
    buildingId,
    roomId,
    billingMonth: getCurrentBillingMonth(),
    electricPrev: '',
    electricCurr: '',
    waterPrev: '',
    waterCurr: '',
  };
}

export function MeterReadingsPage() {
  const [buildings, setBuildings] = useState<Building[]>([]);
  const [rooms, setRooms] = useState<Room[]>([]);
  const [readings, setReadings] = useState<MeterReading[]>([]);

  const [buildingFilter, setBuildingFilter] = useState('');
  const [roomFilter, setRoomFilter] = useState('');
  const [billingMonthFilter, setBillingMonthFilter] = useState('');

  const [isLoading, setIsLoading] = useState(true);
  const [pageError, setPageError] = useState<string | null>(null);
  const [feedbackMessage, setFeedbackMessage] = useState<string | null>(null);

  const [isModalOpen, setIsModalOpen] = useState(false);
  const [form, setForm] = useState<MeterReadingFormState>(() =>
    createEmptyForm('', ''),
  );
  const [formError, setFormError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  const buildingMap = useMemo(() => {
    const map = new Map<string, Building>();
    for (const building of buildings) {
      map.set(building.id, building);
    }
    return map;
  }, [buildings]);

  const filterableRooms = useMemo(() => {
    if (!buildingFilter) return rooms;
    return rooms.filter((room) => room.buildingId === buildingFilter);
  }, [rooms, buildingFilter]);

  const modalRooms = useMemo(() => {
    if (!form.buildingId) return rooms;
    return rooms.filter((room) => room.buildingId === form.buildingId);
  }, [rooms, form.buildingId]);

  const latestReadingForSelectedRoom = useMemo(() => {
    if (!form.roomId) return null;
    const matches = readings
      .filter((reading) => reading.roomId === form.roomId)
      .sort((a, b) => b.billingMonth.localeCompare(a.billingMonth));
    return matches[0] ?? null;
  }, [readings, form.roomId]);

  const totals = useMemo(() => {
    let electricUsage = 0;
    let waterUsage = 0;

    for (const reading of readings) {
      electricUsage +=
        Number(reading.electricCurr) - Number(reading.electricPrev);
      waterUsage += Number(reading.waterCurr) - Number(reading.waterPrev);
    }

    return {
      count: readings.length,
      electricUsage: Number.isFinite(electricUsage) ? electricUsage : 0,
      waterUsage: Number.isFinite(waterUsage) ? waterUsage : 0,
    };
  }, [readings]);

  useEffect(() => {
    let isCancelled = false;

    async function loadReferenceData() {
      try {
        const [buildingsData, roomsData] = await Promise.all([
          listBuildings(),
          listRooms(),
        ]);
        if (!isCancelled) {
          setBuildings(buildingsData);
          setRooms(roomsData);
        }
      } catch (error) {
        if (!isCancelled) {
          setPageError(
            getErrorMessage(error, 'Failed to load buildings and rooms.'),
          );
        }
      }
    }

    void loadReferenceData();
    return () => {
      isCancelled = true;
    };
  }, []);

  const billingMonthQuery = toValidBillingMonth(billingMonthFilter);

  const loadReadings = useCallback(async () => {
    setIsLoading(true);
    setPageError(null);
    try {
      const data = await listMeterReadings({
        buildingId: buildingFilter || undefined,
        roomId: roomFilter || undefined,
        billingMonth: billingMonthQuery,
      });
      setReadings(data);
    } catch (error) {
      setPageError(getErrorMessage(error, 'Failed to load meter readings.'));
    } finally {
      setIsLoading(false);
    }
  }, [buildingFilter, roomFilter, billingMonthQuery]);

  useEffect(() => {
    void loadReadings();
  }, [loadReadings]);

  const handleBuildingFilterChange = (nextBuildingId: string) => {
    setBuildingFilter(nextBuildingId);
    if (nextBuildingId && roomFilter) {
      const selectedRoom = rooms.find((room) => room.id === roomFilter);
      if (selectedRoom && selectedRoom.buildingId !== nextBuildingId) {
        setRoomFilter('');
      }
    }
  };

  const openCreateModal = () => {
    const initialBuildingId = buildingFilter || buildings[0]?.id || '';
    const candidateRooms = initialBuildingId
      ? rooms.filter((room) => room.buildingId === initialBuildingId)
      : rooms;
    const initialRoomId =
      roomFilter && candidateRooms.some((room) => room.id === roomFilter)
        ? roomFilter
        : candidateRooms[0]?.id || '';

    setForm(createEmptyForm(initialBuildingId, initialRoomId));
    setFormError(null);
    setIsModalOpen(true);
  };

  const closeModal = () => {
    if (isSaving) return;
    setIsModalOpen(false);
    setFormError(null);
  };

  const handleModalBuildingChange = (nextBuildingId: string) => {
    const nextRooms = nextBuildingId
      ? rooms.filter((room) => room.buildingId === nextBuildingId)
      : rooms;
    setForm((prev) => ({
      ...prev,
      buildingId: nextBuildingId,
      roomId: nextRooms[0]?.id || '',
    }));
    setFormError(null);
  };

  const electricDeltaPreview = useMemo(() => {
    if (form.electricPrev.trim() === '' || form.electricCurr.trim() === '') {
      return null;
    }
    const prev = Number(form.electricPrev);
    const curr = Number(form.electricCurr);
    if (!Number.isFinite(prev) || !Number.isFinite(curr)) {
      return null;
    }
    return curr - prev;
  }, [form.electricPrev, form.electricCurr]);

  const waterDeltaPreview = useMemo(() => {
    if (form.waterPrev.trim() === '' || form.waterCurr.trim() === '') {
      return null;
    }
    const prev = Number(form.waterPrev);
    const curr = Number(form.waterCurr);
    if (!Number.isFinite(prev) || !Number.isFinite(curr)) {
      return null;
    }
    return curr - prev;
  }, [form.waterPrev, form.waterCurr]);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setFormError(null);
    setFeedbackMessage(null);

    if (!form.roomId) {
      setFormError('Please select a room.');
      return;
    }

    const billingMonth = form.billingMonth.trim();
    if (!BILLING_MONTH_REGEX.test(billingMonth)) {
      setFormError('Billing month must be in YYYY-MM format.');
      return;
    }

    const numericFields: Array<{ label: string; raw: string }> = [
      { label: 'Previous electric reading', raw: form.electricPrev },
      { label: 'Current electric reading', raw: form.electricCurr },
      { label: 'Previous water reading', raw: form.waterPrev },
      { label: 'Current water reading', raw: form.waterCurr },
    ];

    for (const field of numericFields) {
      if (field.raw.trim() === '') {
        setFormError(`${field.label} is required.`);
        return;
      }
      if (!hasAtMostTwoDecimals(field.raw)) {
        setFormError(
          `${field.label} must be a non-negative number with at most 2 decimal places.`,
        );
        return;
      }
      const value = Number(field.raw);
      if (!Number.isFinite(value) || value < 0 || value > MAX_METER_VALUE) {
        setFormError(
          `${field.label} must be between 0 and ${MAX_METER_VALUE}.`,
        );
        return;
      }
    }

    const electricPrev = Number(form.electricPrev);
    const electricCurr = Number(form.electricCurr);
    const waterPrev = Number(form.waterPrev);
    const waterCurr = Number(form.waterCurr);

    if (electricCurr < electricPrev) {
      setFormError(
        'Current electric reading must be greater than or equal to the previous reading.',
      );
      return;
    }

    if (waterCurr < waterPrev) {
      setFormError(
        'Current water reading must be greater than or equal to the previous reading.',
      );
      return;
    }

    setIsSaving(true);
    try {
      const created = await createMeterReading({
        roomId: form.roomId,
        billingMonth,
        electricPrev,
        electricCurr,
        waterPrev,
        waterCurr,
      });
      setFeedbackMessage(
        `Recorded meter reading for Room ${created.room.code} (${created.billingMonth}).`,
      );
      setIsModalOpen(false);
      await loadReadings();
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        setFormError(
          `A meter reading already exists for this room in ${billingMonth}.`,
        );
      } else {
        setFormError(
          getErrorMessage(error, 'Failed to record meter reading.'),
        );
      }
    } finally {
      setIsSaving(false);
    }
  };

  const hasActiveFilters =
    buildingFilter.length > 0 ||
    roomFilter.length > 0 ||
    billingMonthFilter.length > 0;

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900">
            Meter Readings
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Record and review monthly electricity and water meter readings per
            room.
          </p>
        </div>

        <button
          type="button"
          onClick={openCreateModal}
          disabled={rooms.length === 0}
          className="inline-flex items-center justify-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white shadow-sm transition hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-60"
        >
          <span>Record Reading</span>
        </button>
      </div>

      <div className="flex flex-wrap items-end gap-3 rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
        <div className="min-w-[180px] flex-1 sm:max-w-xs">
          <label
            htmlFor="meter-building-filter"
            className="block text-xs font-medium uppercase tracking-wide text-slate-500"
          >
            Building
          </label>
          <select
            id="meter-building-filter"
            value={buildingFilter}
            onChange={(event) => handleBuildingFilterChange(event.target.value)}
            className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
          >
            <option value="">All buildings</option>
            {buildings.map((building) => (
              <option key={building.id} value={building.id}>
                {building.name}
              </option>
            ))}
          </select>
        </div>

        <div className="min-w-[160px] flex-1 sm:max-w-xs">
          <label
            htmlFor="meter-room-filter"
            className="block text-xs font-medium uppercase tracking-wide text-slate-500"
          >
            Room
          </label>
          <select
            id="meter-room-filter"
            value={roomFilter}
            onChange={(event) => setRoomFilter(event.target.value)}
            className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
          >
            <option value="">All rooms</option>
            {filterableRooms.map((room) => (
              <option key={room.id} value={room.id}>
                Room {room.code}
                {!buildingFilter && buildingMap.get(room.buildingId)
                  ? ` — ${buildingMap.get(room.buildingId)?.name}`
                  : ''}
              </option>
            ))}
          </select>
        </div>

        <div className="w-full sm:w-48">
          <label
            htmlFor="meter-month-filter"
            className="block text-xs font-medium uppercase tracking-wide text-slate-500"
          >
            Billing Month
          </label>
          <input
            id="meter-month-filter"
            type="month"
            value={billingMonthFilter}
            onChange={(event) => setBillingMonthFilter(event.target.value)}
            className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
          />
        </div>

        <div className="flex items-center gap-2">
          {hasActiveFilters && (
            <button
              type="button"
              onClick={() => {
                setBuildingFilter('');
                setRoomFilter('');
                setBillingMonthFilter('');
              }}
              className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-700 transition hover:bg-slate-50"
            >
              Clear
            </button>
          )}
          <button
            type="button"
            onClick={() => void loadReadings()}
            disabled={isLoading}
            className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-700 transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-60"
          >
            Refresh
          </button>
        </div>
      </div>

      {pageError && (
        <div
          role="alert"
          className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700"
        >
          {pageError}
        </div>
      )}

      {feedbackMessage && (
        <div
          role="status"
          className="flex items-center justify-between gap-3 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-700"
        >
          <span>{feedbackMessage}</span>
          <button
            type="button"
            onClick={() => setFeedbackMessage(null)}
            className="text-xs font-medium text-emerald-800 hover:underline"
          >
            Dismiss
          </button>
        </div>
      )}

      <div className="grid gap-4 sm:grid-cols-3">
        <div className="rounded-xl border border-slate-200 bg-white px-5 py-4 shadow-sm">
          <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">
            Readings Shown
          </p>
          <p className="mt-1 text-2xl font-bold text-slate-900">
            {totals.count}
          </p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white px-5 py-4 shadow-sm">
          <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">
            Total Electric Usage
          </p>
          <p className="mt-1 text-2xl font-bold text-indigo-700">
            {formatNumber(totals.electricUsage)}{' '}
            <span className="text-sm font-medium text-slate-500">kWh</span>
          </p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white px-5 py-4 shadow-sm">
          <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">
            Total Water Usage
          </p>
          <p className="mt-1 text-2xl font-bold text-sky-700">
            {formatNumber(totals.waterUsage)}{' '}
            <span className="text-sm font-medium text-slate-500">m³</span>
          </p>
        </div>
      </div>

      <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
        {isLoading ? (
          <div className="flex items-center justify-center py-14">
            <div className="flex items-center gap-3 text-sm text-slate-500">
              <span className="h-5 w-5 animate-spin rounded-full border-2 border-indigo-600 border-t-transparent" />
              <span>Loading meter readings...</span>
            </div>
          </div>
        ) : readings.length === 0 ? (
          <div className="px-6 py-14 text-center">
            <p className="text-sm font-medium text-slate-700">
              No meter readings found.
            </p>
            <p className="mt-1 text-xs text-slate-500">
              {hasActiveFilters
                ? 'Try clearing or adjusting your filters.'
                : 'Record your first monthly electricity and water reading to enable billing.'}
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-200 text-sm">
              <thead className="bg-slate-50 text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="px-5 py-3">Room</th>
                  <th className="px-4 py-3">Building</th>
                  <th className="px-4 py-3">Month</th>
                  <th className="px-4 py-3">Electricity (kWh)</th>
                  <th className="px-4 py-3">Water (m³)</th>
                  <th className="px-4 py-3">Recorded By</th>
                  <th className="px-4 py-3">Recorded At</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 bg-white">
                {readings.map((reading) => {
                  const electricPrev = Number(reading.electricPrev);
                  const electricCurr = Number(reading.electricCurr);
                  const electricUsage = electricCurr - electricPrev;
                  const waterPrev = Number(reading.waterPrev);
                  const waterCurr = Number(reading.waterCurr);
                  const waterUsage = waterCurr - waterPrev;
                  const buildingName =
                    buildingMap.get(reading.room.buildingId)?.name ?? '—';

                  return (
                    <tr key={reading.id} className="hover:bg-slate-50/70">
                      <td className="px-5 py-3">
                        <p className="font-medium text-slate-900">
                          Room {reading.room.code}
                        </p>
                        <p className="text-xs text-slate-500">
                          Floor {reading.room.floor}
                        </p>
                      </td>
                      <td className="px-4 py-3 text-slate-700">
                        {buildingName}
                      </td>
                      <td className="px-4 py-3 font-mono text-xs font-medium text-slate-800">
                        {reading.billingMonth}
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-slate-700">
                            {formatNumber(electricPrev)} →{' '}
                            <span className="font-medium text-slate-900">
                              {formatNumber(electricCurr)}
                            </span>
                          </span>
                          <span className="inline-flex rounded-full bg-indigo-50 px-2 py-0.5 text-xs font-semibold text-indigo-700 ring-1 ring-inset ring-indigo-600/20">
                            +{formatNumber(electricUsage)}
                          </span>
                        </div>
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-slate-700">
                            {formatNumber(waterPrev)} →{' '}
                            <span className="font-medium text-slate-900">
                              {formatNumber(waterCurr)}
                            </span>
                          </span>
                          <span className="inline-flex rounded-full bg-sky-50 px-2 py-0.5 text-xs font-semibold text-sky-700 ring-1 ring-inset ring-sky-600/20">
                            +{formatNumber(waterUsage)}
                          </span>
                        </div>
                      </td>
                      <td className="px-4 py-3">
                        <p className="font-medium text-slate-800">
                          {reading.recorder.fullName}
                        </p>
                        <p className="text-xs text-slate-500">
                          {reading.recorder.email}
                        </p>
                      </td>
                      <td className="whitespace-nowrap px-4 py-3 text-xs text-slate-600">
                        {formatDateTime(reading.recordedAt)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <Modal
        isOpen={isModalOpen}
        title="Record Monthly Meter Reading"
        subtitle="Each room can have one meter reading per billing month (YYYY-MM)."
        maxWidthClass="max-w-xl"
        onClose={closeModal}
      >
        <form onSubmit={(event) => void handleSubmit(event)} className="space-y-4">
          {formError && (
            <div
              role="alert"
              className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700"
            >
              {formError}
            </div>
          )}

          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label
                htmlFor="reading-building"
                className="block text-sm font-medium text-slate-700"
              >
                Building
              </label>
              <select
                id="reading-building"
                value={form.buildingId}
                onChange={(event) =>
                  handleModalBuildingChange(event.target.value)
                }
                disabled={isSaving}
                className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
              >
                <option value="">All buildings</option>
                {buildings.map((building) => (
                  <option key={building.id} value={building.id}>
                    {building.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label
                htmlFor="reading-room"
                className="block text-sm font-medium text-slate-700"
              >
                Room <span className="text-rose-500">*</span>
              </label>
              <select
                id="reading-room"
                required
                value={form.roomId}
                onChange={(event) =>
                  setForm((prev) => ({ ...prev, roomId: event.target.value }))
                }
                disabled={isSaving || modalRooms.length === 0}
                className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 disabled:bg-slate-100"
              >
                {modalRooms.length === 0 ? (
                  <option value="">No rooms available</option>
                ) : (
                  modalRooms.map((room) => (
                    <option key={room.id} value={room.id}>
                      Room {room.code} (Floor {room.floor})
                    </option>
                  ))
                )}
              </select>
            </div>
          </div>

          <div>
            <label
              htmlFor="reading-month"
              className="block text-sm font-medium text-slate-700"
            >
              Billing Month <span className="text-rose-500">*</span>
            </label>
            <input
              id="reading-month"
              type="month"
              required
              value={form.billingMonth}
              onChange={(event) =>
                setForm((prev) => ({
                  ...prev,
                  billingMonth: event.target.value,
                }))
              }
              disabled={isSaving}
              className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
            />
            {latestReadingForSelectedRoom && (
              <p className="mt-1 text-xs text-slate-500">
                Latest loaded reading ({latestReadingForSelectedRoom.billingMonth}
                ): Electric {formatNumber(latestReadingForSelectedRoom.electricCurr)}{' '}
                kWh, Water {formatNumber(latestReadingForSelectedRoom.waterCurr)}{' '}
                m³.
              </p>
            )}
          </div>

          <div className="rounded-xl border border-indigo-100 bg-indigo-50/40 p-4">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-indigo-950">
                Electricity Meter (kWh)
              </h3>
              {electricDeltaPreview !== null && (
                <span
                  className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                    electricDeltaPreview >= 0
                      ? 'bg-emerald-100 text-emerald-700'
                      : 'bg-rose-100 text-rose-700'
                  }`}
                >
                  Usage: {formatNumber(electricDeltaPreview)} kWh
                </span>
              )}
            </div>
            <div className="mt-3 grid gap-3 sm:grid-cols-2">
              <div>
                <label
                  htmlFor="electric-prev"
                  className="block text-xs font-medium text-slate-700"
                >
                  Previous Reading <span className="text-rose-500">*</span>
                </label>
                <input
                  id="electric-prev"
                  type="number"
                  min="0"
                  step="0.01"
                  required
                  value={form.electricPrev}
                  onChange={(event) =>
                    setForm((prev) => ({
                      ...prev,
                      electricPrev: event.target.value,
                    }))
                  }
                  disabled={isSaving}
                  placeholder="0"
                  className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                />
              </div>
              <div>
                <label
                  htmlFor="electric-curr"
                  className="block text-xs font-medium text-slate-700"
                >
                  Current Reading <span className="text-rose-500">*</span>
                </label>
                <input
                  id="electric-curr"
                  type="number"
                  min="0"
                  step="0.01"
                  required
                  value={form.electricCurr}
                  onChange={(event) =>
                    setForm((prev) => ({
                      ...prev,
                      electricCurr: event.target.value,
                    }))
                  }
                  disabled={isSaving}
                  placeholder="0"
                  className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                />
              </div>
            </div>
          </div>

          <div className="rounded-xl border border-sky-100 bg-sky-50/40 p-4">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-sky-950">
                Water Meter (m³)
              </h3>
              {waterDeltaPreview !== null && (
                <span
                  className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                    waterDeltaPreview >= 0
                      ? 'bg-emerald-100 text-emerald-700'
                      : 'bg-rose-100 text-rose-700'
                  }`}
                >
                  Usage: {formatNumber(waterDeltaPreview)} m³
                </span>
              )}
            </div>
            <div className="mt-3 grid gap-3 sm:grid-cols-2">
              <div>
                <label
                  htmlFor="water-prev"
                  className="block text-xs font-medium text-slate-700"
                >
                  Previous Reading <span className="text-rose-500">*</span>
                </label>
                <input
                  id="water-prev"
                  type="number"
                  min="0"
                  step="0.01"
                  required
                  value={form.waterPrev}
                  onChange={(event) =>
                    setForm((prev) => ({
                      ...prev,
                      waterPrev: event.target.value,
                    }))
                  }
                  disabled={isSaving}
                  placeholder="0"
                  className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                />
              </div>
              <div>
                <label
                  htmlFor="water-curr"
                  className="block text-xs font-medium text-slate-700"
                >
                  Current Reading <span className="text-rose-500">*</span>
                </label>
                <input
                  id="water-curr"
                  type="number"
                  min="0"
                  step="0.01"
                  required
                  value={form.waterCurr}
                  onChange={(event) =>
                    setForm((prev) => ({
                      ...prev,
                      waterCurr: event.target.value,
                    }))
                  }
                  disabled={isSaving}
                  placeholder="0"
                  className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                />
              </div>
            </div>
          </div>

          <div className="flex items-center justify-end gap-2 border-t border-slate-200 pt-4">
            <button
              type="button"
              onClick={closeModal}
              disabled={isSaving}
              className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-60"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isSaving || modalRooms.length === 0}
              className="inline-flex items-center justify-center rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white shadow-sm transition hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {isSaving ? 'Saving...' : 'Save Reading'}
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
