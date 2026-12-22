import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { listBuildings } from '../api/buildings.api';
import {
  createContract,
  deleteContract,
  listContracts,
  terminateContract,
  updateContract,
} from '../api/contracts.api';
import { listRooms } from '../api/rooms.api';
import { listUsers } from '../api/users.api';
import { AttachmentList } from '../components/files/AttachmentList';
import { PresignedFileUpload } from '../components/files/PresignedFileUpload';
import { Modal } from '../components/ui/Modal';
import type { AuthUser } from '../types/auth';
import type {
  Building,
  Contract,
  ContractStatus,
  Room,
} from '../types/models';
import {
  formatCurrencyVnd,
  formatDate,
  getErrorMessage,
  toDateInputValue,
} from '../utils/format';

const CONTRACT_STATUS_OPTIONS: ContractStatus[] = [
  'ACTIVE',
  'TERMINATED',
  'EXPIRED',
];

const CONTRACT_STATUS_BADGE_CLASSES: Record<ContractStatus, string> = {
  ACTIVE: 'bg-emerald-50 text-emerald-700 ring-emerald-600/20',
  TERMINATED: 'bg-rose-50 text-rose-700 ring-rose-600/20',
  EXPIRED: 'bg-slate-100 text-slate-600 ring-slate-500/20',
};

interface ContractFormState {
  roomId: string;
  tenantId: string;
  startDate: string;
  endDate: string;
  depositAmount: string;
  monthlyRent: string;
}

const EMPTY_FORM: ContractFormState = {
  roomId: '',
  tenantId: '',
  startDate: '',
  endDate: '',
  depositAmount: '',
  monthlyRent: '',
};

export function ContractsPage() {
  const [buildings, setBuildings] = useState<Building[]>([]);
  const [rooms, setRooms] = useState<Room[]>([]);
  const [tenants, setTenants] = useState<AuthUser[]>([]);
  const [contracts, setContracts] = useState<Contract[]>([]);

  const [buildingFilter, setBuildingFilter] = useState('');
  const [roomFilter, setRoomFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState<ContractStatus | ''>('');

  const [isLoading, setIsLoading] = useState(true);
  const [pageError, setPageError] = useState<string | null>(null);
  const [feedbackMessage, setFeedbackMessage] = useState<string | null>(null);

  const [isFormOpen, setIsFormOpen] = useState(false);
  const [editingContract, setEditingContract] = useState<Contract | null>(null);
  const [form, setForm] = useState<ContractFormState>(EMPTY_FORM);
  const [formError, setFormError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  const [terminatingContract, setTerminatingContract] =
    useState<Contract | null>(null);
  const [terminateError, setTerminateError] = useState<string | null>(null);
  const [isTerminating, setIsTerminating] = useState(false);

  const [deletingContract, setDeletingContract] = useState<Contract | null>(
    null,
  );
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);

  const [documentsContract, setDocumentsContract] = useState<Contract | null>(
    null,
  );
  const [contractFilesRefreshKey, setContractFilesRefreshKey] = useState(0);
  const [idCardRefreshKey, setIdCardRefreshKey] = useState(0);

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

  const vacantRooms = useMemo(
    () => rooms.filter((room) => room.status === 'VACANT'),
    [rooms],
  );

  const activeTenants = useMemo(
    () => tenants.filter((tenant) => tenant.isActive),
    [tenants],
  );

  const loadReferenceData = useCallback(async () => {
    try {
      const [buildingsData, roomsData, usersData] = await Promise.all([
        listBuildings(),
        listRooms(),
        listUsers(),
      ]);
      setBuildings(buildingsData);
      setRooms(roomsData);
      setTenants(usersData.filter((entry) => entry.role === 'TENANT'));
    } catch (error) {
      setPageError(
        getErrorMessage(error, 'Failed to load reference data for contracts.'),
      );
    }
  }, []);

  const loadContracts = useCallback(async () => {
    setIsLoading(true);
    setPageError(null);
    try {
      const data = await listContracts({
        buildingId: buildingFilter || undefined,
        roomId: roomFilter || undefined,
        status: statusFilter || undefined,
      });
      setContracts(data);
    } catch (error) {
      setPageError(getErrorMessage(error, 'Failed to load contracts.'));
    } finally {
      setIsLoading(false);
    }
  }, [buildingFilter, roomFilter, statusFilter]);

  useEffect(() => {
    void loadReferenceData();
  }, [loadReferenceData]);

  useEffect(() => {
    void loadContracts();
  }, [loadContracts]);

  const handleBuildingFilterChange = (value: string) => {
    setBuildingFilter(value);
    setRoomFilter('');
  };

  const openCreateModal = () => {
    const firstVacant = vacantRooms[0];
    const baseRent = firstVacant ? String(Number(firstVacant.baseRent)) : '';
    setEditingContract(null);
    setForm({
      roomId: firstVacant?.id ?? '',
      tenantId: activeTenants[0]?.id ?? '',
      startDate: '',
      endDate: '',
      depositAmount: baseRent,
      monthlyRent: baseRent,
    });
    setFormError(null);
    setIsFormOpen(true);
  };

  const openEditModal = (contract: Contract) => {
    setEditingContract(contract);
    setForm({
      roomId: contract.roomId,
      tenantId: contract.tenantId,
      startDate: toDateInputValue(contract.startDate),
      endDate: toDateInputValue(contract.endDate),
      depositAmount: String(Number(contract.depositAmount)),
      monthlyRent: String(Number(contract.monthlyRent)),
    });
    setFormError(null);
    setIsFormOpen(true);
  };

  const closeFormModal = () => {
    if (isSaving) return;
    setIsFormOpen(false);
    setEditingContract(null);
    setFormError(null);
  };

  const handleRoomSelectionChange = (roomId: string) => {
    const selectedRoom = rooms.find((room) => room.id === roomId);
    setForm((prev) => ({
      ...prev,
      roomId,
      ...(selectedRoom && !editingContract
        ? {
            monthlyRent: String(Number(selectedRoom.baseRent)),
            depositAmount: prev.depositAmount || String(Number(selectedRoom.baseRent)),
          }
        : {}),
    }));
  };

  const handleSaveContract = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setFormError(null);
    setFeedbackMessage(null);

    const depositAmount = Number(form.depositAmount);
    const monthlyRent = Number(form.monthlyRent);

    if (
      form.depositAmount.trim() === '' ||
      !Number.isFinite(depositAmount) ||
      depositAmount < 0
    ) {
      setFormError('Deposit amount must be a non-negative number.');
      return;
    }

    if (
      form.monthlyRent.trim() === '' ||
      !Number.isFinite(monthlyRent) ||
      monthlyRent < 0
    ) {
      setFormError('Monthly rent must be a non-negative number.');
      return;
    }

    if (!form.endDate) {
      setFormError('End date is required.');
      return;
    }

    if (form.startDate && form.endDate <= form.startDate) {
      setFormError('End date must be after start date.');
      return;
    }

    setIsSaving(true);
    try {
      if (editingContract) {
        await updateContract(editingContract.id, {
          endDate: form.endDate,
          depositAmount,
          monthlyRent,
        });
        setFeedbackMessage(
          `Updated contract for room ${editingContract.room.code}.`,
        );
      } else {
        if (!form.roomId) {
          setFormError('Please select a vacant room.');
          setIsSaving(false);
          return;
        }
        if (!form.tenantId) {
          setFormError('Please select a tenant.');
          setIsSaving(false);
          return;
        }
        if (!form.startDate) {
          setFormError('Start date is required.');
          setIsSaving(false);
          return;
        }

        const created = await createContract({
          roomId: form.roomId,
          tenantId: form.tenantId,
          startDate: form.startDate,
          endDate: form.endDate,
          depositAmount,
          monthlyRent,
        });
        setFeedbackMessage(
          `Created active contract for room ${created.room.code}.`,
        );
      }

      setIsFormOpen(false);
      setEditingContract(null);
      await Promise.all([loadContracts(), loadReferenceData()]);
    } catch (error) {
      setFormError(getErrorMessage(error, 'Failed to save contract.'));
    } finally {
      setIsSaving(false);
    }
  };

  const handleConfirmTerminate = async () => {
    if (!terminatingContract) return;
    setTerminateError(null);
    setFeedbackMessage(null);
    setIsTerminating(true);
    try {
      await terminateContract(terminatingContract.id);
      setFeedbackMessage(
        `Terminated contract for room ${terminatingContract.room.code}. Room is now VACANT.`,
      );
      setTerminatingContract(null);
      await Promise.all([loadContracts(), loadReferenceData()]);
    } catch (error) {
      setTerminateError(
        getErrorMessage(error, 'Failed to terminate contract.'),
      );
    } finally {
      setIsTerminating(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deletingContract) return;
    setDeleteError(null);
    setFeedbackMessage(null);
    setIsDeleting(true);
    try {
      await deleteContract(deletingContract.id);
      setFeedbackMessage(
        `Deleted contract for room ${deletingContract.room.code}.`,
      );
      setDeletingContract(null);
      await loadContracts();
    } catch (error) {
      setDeleteError(getErrorMessage(error, 'Failed to delete contract.'));
    } finally {
      setIsDeleting(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold text-slate-900">Contracts</h1>
          <p className="mt-1 text-sm text-slate-500">
            Create and terminate lease contracts and manage contract and tenant ID card attachments.
          </p>
        </div>

        <button
          type="button"
          onClick={openCreateModal}
          disabled={vacantRooms.length === 0 || activeTenants.length === 0}
          title={
            vacantRooms.length === 0
              ? 'No vacant rooms available'
              : activeTenants.length === 0
                ? 'No active tenants available'
                : undefined
          }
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
          <span>New contract</span>
        </button>
      </div>

      <div className="flex flex-wrap items-end gap-4 rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
        <div className="w-full sm:w-56">
          <label
            htmlFor="filter-contract-building"
            className="block text-xs font-medium uppercase tracking-wide text-slate-500"
          >
            Building
          </label>
          <select
            id="filter-contract-building"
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

        <div className="w-full sm:w-52">
          <label
            htmlFor="filter-contract-room"
            className="block text-xs font-medium uppercase tracking-wide text-slate-500"
          >
            Room
          </label>
          <select
            id="filter-contract-room"
            value={roomFilter}
            onChange={(event) => setRoomFilter(event.target.value)}
            className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
          >
            <option value="">All rooms</option>
            {filterableRooms.map((room) => (
              <option key={room.id} value={room.id}>
                {room.code}
                {!buildingFilter && buildingMap.get(room.buildingId)
                  ? ` — ${buildingMap.get(room.buildingId)?.name}`
                  : ''}
              </option>
            ))}
          </select>
        </div>

        <div className="w-full sm:w-48">
          <label
            htmlFor="filter-contract-status"
            className="block text-xs font-medium uppercase tracking-wide text-slate-500"
          >
            Status
          </label>
          <select
            id="filter-contract-status"
            value={statusFilter}
            onChange={(event) =>
              setStatusFilter(event.target.value as ContractStatus | '')
            }
            className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
          >
            <option value="">All statuses</option>
            {CONTRACT_STATUS_OPTIONS.map((status) => (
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
            <span>Loading contracts...</span>
          </div>
        ) : contracts.length === 0 ? (
          <div className="px-6 py-16 text-center">
            <p className="text-sm font-medium text-slate-900">
              No contracts found
            </p>
            <p className="mt-1 text-sm text-slate-500">
              Adjust your filters or create a new contract for a vacant room.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-200 text-sm">
              <thead className="bg-slate-50 text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="px-5 py-3">Room</th>
                  <th className="px-5 py-3">Tenant</th>
                  <th className="px-5 py-3">Period</th>
                  <th className="px-5 py-3">Deposit</th>
                  <th className="px-5 py-3">Monthly Rent</th>
                  <th className="px-5 py-3">Status</th>
                  <th className="px-5 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {contracts.map((contract) => (
                  <tr key={contract.id} className="hover:bg-slate-50/70">
                    <td className="px-5 py-3.5">
                      <p className="font-semibold text-slate-900">
                        {contract.room.code}
                      </p>
                      <p className="text-xs text-slate-500">
                        {buildingMap.get(contract.room.buildingId)?.name ?? '—'}
                      </p>
                    </td>
                    <td className="px-5 py-3.5">
                      <p className="font-medium text-slate-900">
                        {contract.tenant.fullName}
                      </p>
                      <p className="text-xs text-slate-500">
                        {contract.tenant.email}
                      </p>
                    </td>
                    <td className="whitespace-nowrap px-5 py-3.5 text-slate-700">
                      <p>{formatDate(contract.startDate)}</p>
                      <p className="text-xs text-slate-500">
                        to {formatDate(contract.endDate)}
                      </p>
                    </td>
                    <td className="whitespace-nowrap px-5 py-3.5 text-slate-700">
                      {formatCurrencyVnd(contract.depositAmount)}
                    </td>
                    <td className="whitespace-nowrap px-5 py-3.5 font-medium text-slate-900">
                      {formatCurrencyVnd(contract.monthlyRent)}
                    </td>
                    <td className="whitespace-nowrap px-5 py-3.5">
                      <span
                        className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-medium ring-1 ring-inset ${CONTRACT_STATUS_BADGE_CLASSES[contract.status]}`}
                      >
                        {contract.status}
                      </span>
                    </td>
                    <td className="whitespace-nowrap px-5 py-3.5 text-right">
                      <div className="inline-flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            setDocumentsContract(contract);
                            setContractFilesRefreshKey(0);
                            setIdCardRefreshKey(0);
                          }}
                          className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 transition hover:bg-slate-50"
                        >
                          Files
                        </button>
                        {contract.status === 'ACTIVE' ? (
                          <>
                            <button
                              type="button"
                              onClick={() => openEditModal(contract)}
                              className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 transition hover:bg-slate-50"
                            >
                              Edit
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setTerminatingContract(contract);
                                setTerminateError(null);
                              }}
                              className="rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-xs font-medium text-rose-700 transition hover:bg-rose-100"
                            >
                              Terminate
                            </button>
                          </>
                        ) : (
                          <button
                            type="button"
                            onClick={() => {
                              setDeletingContract(contract);
                              setDeleteError(null);
                            }}
                            className="rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-xs font-medium text-rose-700 transition hover:bg-rose-100"
                          >
                            Delete
                          </button>
                        )}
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
        title={
          editingContract
            ? `Edit contract — ${editingContract.room.code}`
            : 'Create lease contract'
        }
        subtitle={
          editingContract
            ? `${editingContract.tenant.fullName} · Started ${formatDate(editingContract.startDate)}`
            : 'Creating an active contract automatically marks the selected room as OCCUPIED.'
        }
        onClose={closeFormModal}
      >
        <form onSubmit={handleSaveContract} className="space-y-4">
          {formError && (
            <div
              role="alert"
              className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700"
            >
              {formError}
            </div>
          )}

          {!editingContract && (
            <>
              <div>
                <label
                  htmlFor="contract-room"
                  className="block text-sm font-medium text-slate-700"
                >
                  Vacant room
                </label>
                <select
                  id="contract-room"
                  required
                  value={form.roomId}
                  onChange={(event) =>
                    handleRoomSelectionChange(event.target.value)
                  }
                  className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                >
                  <option value="">Select a vacant room...</option>
                  {vacantRooms.map((room) => (
                    <option key={room.id} value={room.id}>
                      {room.code} — {buildingMap.get(room.buildingId)?.name ?? 'Building'}{' '}
                      ({formatCurrencyVnd(room.baseRent)})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label
                  htmlFor="contract-tenant"
                  className="block text-sm font-medium text-slate-700"
                >
                  Tenant
                </label>
                <select
                  id="contract-tenant"
                  required
                  value={form.tenantId}
                  onChange={(event) =>
                    setForm((prev) => ({
                      ...prev,
                      tenantId: event.target.value,
                    }))
                  }
                  className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                >
                  <option value="">Select a tenant...</option>
                  {activeTenants.map((tenant) => (
                    <option key={tenant.id} value={tenant.id}>
                      {tenant.fullName} ({tenant.email})
                    </option>
                  ))}
                </select>
              </div>
            </>
          )}

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label
                htmlFor="contract-start-date"
                className="block text-sm font-medium text-slate-700"
              >
                Start date
              </label>
              <input
                id="contract-start-date"
                type="date"
                required
                disabled={Boolean(editingContract)}
                value={form.startDate}
                onChange={(event) =>
                  setForm((prev) => ({
                    ...prev,
                    startDate: event.target.value,
                  }))
                }
                className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 disabled:bg-slate-100 disabled:text-slate-500"
              />
            </div>

            <div>
              <label
                htmlFor="contract-end-date"
                className="block text-sm font-medium text-slate-700"
              >
                End date
              </label>
              <input
                id="contract-end-date"
                type="date"
                required
                value={form.endDate}
                onChange={(event) =>
                  setForm((prev) => ({ ...prev, endDate: event.target.value }))
                }
                className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label
                htmlFor="contract-deposit"
                className="block text-sm font-medium text-slate-700"
              >
                Deposit amount (VND)
              </label>
              <input
                id="contract-deposit"
                type="number"
                min="0"
                step="0.01"
                required
                value={form.depositAmount}
                onChange={(event) =>
                  setForm((prev) => ({
                    ...prev,
                    depositAmount: event.target.value,
                  }))
                }
                placeholder="4500000"
                className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
              />
            </div>

            <div>
              <label
                htmlFor="contract-rent"
                className="block text-sm font-medium text-slate-700"
              >
                Monthly rent (VND)
              </label>
              <input
                id="contract-rent"
                type="number"
                min="0"
                step="0.01"
                required
                value={form.monthlyRent}
                onChange={(event) =>
                  setForm((prev) => ({
                    ...prev,
                    monthlyRent: event.target.value,
                  }))
                }
                placeholder="4500000"
                className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
              />
            </div>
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
                : editingContract
                  ? 'Save changes'
                  : 'Create contract'}
            </button>
          </div>
        </form>
      </Modal>

      <Modal
        isOpen={Boolean(terminatingContract)}
        title="Terminate contract"
        onClose={() => {
          if (!isTerminating) {
            setTerminatingContract(null);
            setTerminateError(null);
          }
        }}
      >
        <div className="space-y-4">
          {terminateError && (
            <div
              role="alert"
              className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700"
            >
              {terminateError}
            </div>
          )}
          <p className="text-sm text-slate-600">
            Are you sure you want to terminate the contract for room{' '}
            <span className="font-semibold text-slate-900">
              {terminatingContract?.room.code}
            </span>{' '}
            with tenant{' '}
            <span className="font-semibold text-slate-900">
              {terminatingContract?.tenant.fullName}
            </span>
            ? The contract status will become <span className="font-medium">TERMINATED</span> and the room will revert to <span className="font-medium">VACANT</span>.
          </p>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => {
                setTerminatingContract(null);
                setTerminateError(null);
              }}
              disabled={isTerminating}
              className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => void handleConfirmTerminate()}
              disabled={isTerminating}
              className="rounded-lg bg-rose-600 px-4 py-2 text-sm font-semibold text-white hover:bg-rose-700 disabled:opacity-60"
            >
              {isTerminating ? 'Terminating...' : 'Terminate contract'}
            </button>
          </div>
        </div>
      </Modal>

      <Modal
        isOpen={Boolean(deletingContract)}
        title="Delete contract"
        onClose={() => {
          if (!isDeleting) {
            setDeletingContract(null);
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
            Are you sure you want to delete this{' '}
            <span className="font-medium">{deletingContract?.status}</span>{' '}
            contract for room{' '}
            <span className="font-semibold text-slate-900">
              {deletingContract?.room.code}
            </span>
            ? Contracts linked to invoices cannot be deleted.
          </p>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => {
                setDeletingContract(null);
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

      <Modal
        isOpen={Boolean(documentsContract)}
        title="Contract & tenant documents"
        subtitle={
          documentsContract
            ? `Room ${documentsContract.room.code} · ${documentsContract.tenant.fullName}`
            : undefined
        }
        maxWidthClass="max-w-2xl"
        onClose={() => setDocumentsContract(null)}
      >
        {documentsContract && (
          <div className="space-y-6">
            <section className="space-y-3">
              <h3 className="text-sm font-semibold text-slate-900">
                Lease contract files
              </h3>
              <PresignedFileUpload
                ownerType="CONTRACT"
                ownerId={documentsContract.id}
                label="Upload contract scan"
                onUploaded={() => setContractFilesRefreshKey((prev) => prev + 1)}
              />
              <AttachmentList
                ownerType="CONTRACT"
                ownerId={documentsContract.id}
                refreshKey={contractFilesRefreshKey}
                emptyMessage="No contract documents uploaded yet."
              />
            </section>

            <hr className="border-slate-200" />

            <section className="space-y-3">
              <h3 className="text-sm font-semibold text-slate-900">
                Tenant ID card (CCCD)
              </h3>
              <PresignedFileUpload
                ownerType="USER_ID_CARD"
                ownerId={documentsContract.tenantId}
                label="Upload tenant ID card"
                onUploaded={() => setIdCardRefreshKey((prev) => prev + 1)}
              />
              <AttachmentList
                ownerType="USER_ID_CARD"
                ownerId={documentsContract.tenantId}
                refreshKey={idCardRefreshKey}
                emptyMessage="No tenant ID card uploaded yet."
              />
            </section>
          </div>
        )}
      </Modal>
    </div>
  );
}
