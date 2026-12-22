import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { listBuildings } from '../api/buildings.api';
import { ApiError } from '../api/client';
import {
  createRoom,
  deleteRoom,
  listRooms,
  updateRoom,
} from '../api/rooms.api';
import { Modal } from '../components/ui/Modal';
import type { Building, Room, RoomStatus } from '../types/models';
import {
  formatCurrencyVnd,
  formatNumber,
  getErrorMessage,
} from '../utils/format';

const ROOM_STATUS_OPTIONS: RoomStatus[] = ['VACANT', 'OCCUPIED', 'MAINTENANCE'];

const ROOM_STATUS_BADGE_CLASSES: Record<RoomStatus, string> = {
  VACANT: 'bg-emerald-50 text-emerald-700 ring-emerald-600/20',
  OCCUPIED: 'bg-indigo-50 text-indigo-700 ring-indigo-600/20',
  MAINTENANCE: 'bg-amber-50 text-amber-700 ring-amber-600/20',
};

interface RoomFormState {
  buildingId: string;
  code: string;
  floor: string;
  areaSqm: string;
  baseRent: string;
  status: RoomStatus;
}

const EMPTY_FORM: RoomFormState = {
  buildingId: '',
  code: '',
  floor: '1',
  areaSqm: '',
  baseRent: '',
  status: 'VACANT',
};

export function RoomsPage() {
  const [buildings, setBuildings] = useState<Building[]>([]);
  const [rooms, setRooms] = useState<Room[]>([]);
  const [buildingFilter, setBuildingFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState<RoomStatus | ''>('');

  const [isLoading, setIsLoading] = useState(true);
  const [pageError, setPageError] = useState<string | null>(null);
  const [feedbackMessage, setFeedbackMessage] = useState<string | null>(null);

  const [isFormOpen, setIsFormOpen] = useState(false);
  const [editingRoom, setEditingRoom] = useState<Room | null>(null);
  const [form, setForm] = useState<RoomFormState>(EMPTY_FORM);
  const [formError, setFormError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  const [deletingRoom, setDeletingRoom] = useState<Room | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);

  const buildingMap = useMemo(() => {
    const map = new Map<string, Building>();
    for (const building of buildings) {
      map.set(building.id, building);
    }
    return map;
  }, [buildings]);

  useEffect(() => {
    let isCancelled = false;

    async function loadBuildings() {
      try {
        const data = await listBuildings();
        if (!isCancelled) {
          setBuildings(data);
        }
      } catch (error) {
        if (!isCancelled) {
          setPageError(getErrorMessage(error, 'Failed to load buildings.'));
        }
      }
    }

    void loadBuildings();
    return () => {
      isCancelled = true;
    };
  }, []);

  const loadRooms = useCallback(async () => {
    setIsLoading(true);
    setPageError(null);
    try {
      const data = await listRooms({
        buildingId: buildingFilter || undefined,
        status: statusFilter || undefined,
      });
      setRooms(data);
    } catch (error) {
      setPageError(getErrorMessage(error, 'Failed to load rooms.'));
    } finally {
      setIsLoading(false);
    }
  }, [buildingFilter, statusFilter]);

  useEffect(() => {
    void loadRooms();
  }, [loadRooms]);

  const openCreateModal = () => {
    setEditingRoom(null);
    setForm({
      ...EMPTY_FORM,
      buildingId: buildingFilter || buildings[0]?.id || '',
    });
    setFormError(null);
    setIsFormOpen(true);
  };

  const openEditModal = (room: Room) => {
    setEditingRoom(room);
    setForm({
      buildingId: room.buildingId,
      code: room.code,
      floor: String(room.floor),
      areaSqm: String(Number(room.areaSqm)),
      baseRent: String(Number(room.baseRent)),
      status: room.status,
    });
    setFormError(null);
    setIsFormOpen(true);
  };

  const closeFormModal = () => {
    if (isSaving) return;
    setIsFormOpen(false);
    setEditingRoom(null);
    setFormError(null);
  };

  const handleSaveRoom = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setFormError(null);
    setFeedbackMessage(null);

    const code = form.code.trim();
    const floor = Number(form.floor);
    const areaSqm = Number(form.areaSqm);
    const baseRent = Number(form.baseRent);

    if (!editingRoom && !form.buildingId) {
      setFormError('Please select a building.');
      return;
    }
    if (!code) {
      setFormError('Room code is required.');
      return;
    }
    if (form.floor.trim() === '' || !Number.isInteger(floor)) {
      setFormError('Floor must be a whole integer.');
      return;
    }
    if (form.areaSqm.trim() === '' || !Number.isFinite(areaSqm) || areaSqm <= 0) {
      setFormError('Area must be a positive number.');
      return;
    }
    if (
      form.baseRent.trim() === '' ||
      !Number.isFinite(baseRent) ||
      baseRent < 0
    ) {
      setFormError('Base rent must be a non-negative number.');
      return;
    }

    setIsSaving(true);
    try {
      if (editingRoom) {
        await updateRoom(editingRoom.id, {
          code,
          floor,
          areaSqm,
          baseRent,
          status: form.status,
        });
        setFeedbackMessage(`Updated room "${code}".`);
      } else {
        await createRoom({
          buildingId: form.buildingId,
          code,
          floor,
          areaSqm,
          baseRent,
          status: form.status,
        });
        setFeedbackMessage(`Created room "${code}".`);
      }
      setIsFormOpen(false);
      setEditingRoom(null);
      await loadRooms();
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        setFormError(
          `A room with code "${code}" already exists in this building.`,
        );
      } else {
        setFormError(getErrorMessage(error, 'Failed to save room.'));
      }
    } finally {
      setIsSaving(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deletingRoom) return;
    setDeleteError(null);
    setFeedbackMessage(null);
    setIsDeleting(true);
    try {
      await deleteRoom(deletingRoom.id);
      setFeedbackMessage(`Deleted room "${deletingRoom.code}".`);
      setDeletingRoom(null);
      await loadRooms();
    } catch (error) {
      setDeleteError(getErrorMessage(error, 'Failed to delete room.'));
    } finally {
      setIsDeleting(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold text-slate-900">Rooms</h1>
          <p className="mt-1 text-sm text-slate-500">
            Manage rental units across buildings and filter by occupancy status.
          </p>
        </div>

        <button
          type="button"
          onClick={openCreateModal}
          disabled={buildings.length === 0}
          className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-60"
        >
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
              d="M12 4.5v15m7.5-7.5h-15"
            />
          </svg>
          <span>Add room</span>
        </button>
      </div>

      <div className="flex flex-wrap items-end gap-4 rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
        <div className="w-full sm:w-64">
          <label
            htmlFor="filter-room-building"
            className="block text-xs font-medium uppercase tracking-wide text-slate-500"
          >
            Building
          </label>
          <select
            id="filter-room-building"
            value={buildingFilter}
            onChange={(event) => setBuildingFilter(event.target.value)}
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

        <div className="w-full sm:w-52">
          <label
            htmlFor="filter-room-status"
            className="block text-xs font-medium uppercase tracking-wide text-slate-500"
          >
            Status
          </label>
          <select
            id="filter-room-status"
            value={statusFilter}
            onChange={(event) =>
              setStatusFilter(event.target.value as RoomStatus | '')
            }
            className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
          >
            <option value="">All statuses</option>
            {ROOM_STATUS_OPTIONS.map((status) => (
              <option key={status} value={status}>
                {status}
              </option>
            ))}
          </select>
        </div>
      </div>

      {feedbackMessage && (
        <div
          role="status"
          className="flex items-center justify-between rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800"
        >
          <span>{feedbackMessage}</span>
          <button
            type="button"
            onClick={() => setFeedbackMessage(null)}
            className="text-emerald-700 hover:text-emerald-900"
            aria-label="Dismiss message"
          >
            &times;
          </button>
        </div>
      )}

      {pageError && (
        <div
          role="alert"
          className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700"
        >
          {pageError}
        </div>
      )}

      <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
        {isLoading ? (
          <div className="flex items-center justify-center gap-2 py-16 text-sm text-slate-500">
            <span className="h-5 w-5 animate-spin rounded-full border-2 border-indigo-600 border-t-transparent" />
            <span>Loading rooms...</span>
          </div>
        ) : rooms.length === 0 ? (
          <div className="px-6 py-16 text-center">
            <p className="text-sm font-medium text-slate-900">No rooms found</p>
            <p className="mt-1 text-sm text-slate-500">
              {buildings.length === 0
                ? 'No accessible buildings found yet.'
                : 'Adjust your filters or add a new room to get started.'}
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-200 text-sm">
              <thead className="bg-slate-50 text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="px-5 py-3">Code</th>
                  <th className="px-5 py-3">Building</th>
                  <th className="px-5 py-3">Floor</th>
                  <th className="px-5 py-3">Area</th>
                  <th className="px-5 py-3">Base Rent</th>
                  <th className="px-5 py-3">Status</th>
                  <th className="px-5 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {rooms.map((room) => (
                  <tr key={room.id} className="hover:bg-slate-50/70">
                    <td className="whitespace-nowrap px-5 py-3.5 font-semibold text-slate-900">
                      {room.code}
                    </td>
                    <td className="px-5 py-3.5 text-slate-600">
                      {buildingMap.get(room.buildingId)?.name ?? '—'}
                    </td>
                    <td className="whitespace-nowrap px-5 py-3.5 text-slate-700">
                      {room.floor}
                    </td>
                    <td className="whitespace-nowrap px-5 py-3.5 text-slate-700">
                      {formatNumber(room.areaSqm)} m²
                    </td>
                    <td className="whitespace-nowrap px-5 py-3.5 text-slate-700">
                      {formatCurrencyVnd(room.baseRent)}
                    </td>
                    <td className="whitespace-nowrap px-5 py-3.5">
                      <span
                        className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-medium ring-1 ring-inset ${ROOM_STATUS_BADGE_CLASSES[room.status]}`}
                      >
                        {room.status}
                      </span>
                    </td>
                    <td className="whitespace-nowrap px-5 py-3.5 text-right">
                      <div className="inline-flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => openEditModal(room)}
                          className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 transition hover:bg-slate-50"
                        >
                          Edit
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setDeletingRoom(room);
                            setDeleteError(null);
                          }}
                          className="rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-xs font-medium text-rose-700 transition hover:bg-rose-100"
                        >
                          Delete
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <Modal
        isOpen={isFormOpen}
        title={editingRoom ? `Edit room ${editingRoom.code}` : 'Create room'}
        subtitle={
          editingRoom
            ? buildingMap.get(editingRoom.buildingId)?.name
            : 'Room codes must be unique within each building.'
        }
        onClose={closeFormModal}
      >
        <form onSubmit={handleSaveRoom} className="space-y-4">
          {formError && (
            <div
              role="alert"
              className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700"
            >
              {formError}
            </div>
          )}

          {!editingRoom && (
            <div>
              <label
                htmlFor="room-building"
                className="block text-sm font-medium text-slate-700"
              >
                Building
              </label>
              <select
                id="room-building"
                required
                value={form.buildingId}
                onChange={(event) =>
                  setForm((prev) => ({
                    ...prev,
                    buildingId: event.target.value,
                  }))
                }
                className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
              >
                <option value="">Select building...</option>
                {buildings.map((building) => (
                  <option key={building.id} value={building.id}>
                    {building.name}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label
                htmlFor="room-code"
                className="block text-sm font-medium text-slate-700"
              >
                Room code
              </label>
              <input
                id="room-code"
                type="text"
                required
                value={form.code}
                onChange={(event) =>
                  setForm((prev) => ({ ...prev, code: event.target.value }))
                }
                placeholder="P101"
                className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
              />
            </div>

            <div>
              <label
                htmlFor="room-floor"
                className="block text-sm font-medium text-slate-700"
              >
                Floor
              </label>
              <input
                id="room-floor"
                type="number"
                step="1"
                required
                value={form.floor}
                onChange={(event) =>
                  setForm((prev) => ({ ...prev, floor: event.target.value }))
                }
                placeholder="1"
                className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label
                htmlFor="room-area"
                className="block text-sm font-medium text-slate-700"
              >
                Area (m²)
              </label>
              <input
                id="room-area"
                type="number"
                min="0.01"
                step="0.01"
                required
                value={form.areaSqm}
                onChange={(event) =>
                  setForm((prev) => ({ ...prev, areaSqm: event.target.value }))
                }
                placeholder="25"
                className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
              />
            </div>

            <div>
              <label
                htmlFor="room-rent"
                className="block text-sm font-medium text-slate-700"
              >
                Base rent (VND)
              </label>
              <input
                id="room-rent"
                type="number"
                min="0"
                step="0.01"
                required
                value={form.baseRent}
                onChange={(event) =>
                  setForm((prev) => ({ ...prev, baseRent: event.target.value }))
                }
                placeholder="4500000"
                className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
              />
            </div>
          </div>

          <div>
            <label
              htmlFor="room-status"
              className="block text-sm font-medium text-slate-700"
            >
              Status
            </label>
            <select
              id="room-status"
              value={form.status}
              onChange={(event) =>
                setForm((prev) => ({
                  ...prev,
                  status: event.target.value as RoomStatus,
                }))
              }
              className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
            >
              {ROOM_STATUS_OPTIONS.map((status) => (
                <option key={status} value={status}>
                  {status}
                </option>
              ))}
            </select>
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={closeFormModal}
              disabled={isSaving}
              className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isSaving}
              className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-60"
            >
              {isSaving
                ? 'Saving...'
                : editingRoom
                  ? 'Save changes'
                  : 'Create room'}
            </button>
          </div>
        </form>
      </Modal>

      <Modal
        isOpen={Boolean(deletingRoom)}
        title="Delete room"
        onClose={() => {
          if (!isDeleting) {
            setDeletingRoom(null);
            setDeleteError(null);
          }
        }}
      >
        <div className="space-y-4">
          {deleteError && (
            <div
              role="alert"
              className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700"
            >
              {deleteError}
            </div>
          )}
          <p className="text-sm text-slate-600">
            Are you sure you want to delete room{' '}
            <span className="font-semibold text-slate-900">
              {deletingRoom?.code}
            </span>
            ? Rooms with active contracts or related records cannot be deleted.
          </p>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => {
                setDeletingRoom(null);
                setDeleteError(null);
              }}
              disabled={isDeleting}
              className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => void handleConfirmDelete()}
              disabled={isDeleting}
              className="rounded-lg bg-rose-600 px-4 py-2 text-sm font-semibold text-white hover:bg-rose-700 disabled:opacity-60"
            >
              {isDeleting ? 'Deleting...' : 'Delete'}
            </button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
