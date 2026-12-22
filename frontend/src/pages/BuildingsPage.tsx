import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  assignBuildingManager,
  createBuilding,
  deleteBuilding,
  listBuildingManagers,
  listBuildings,
  unassignBuildingManager,
  updateBuilding,
} from '../api/buildings.api';
import { listUsers } from '../api/users.api';
import { Modal } from '../components/ui/Modal';
import { useAuth } from '../contexts/AuthContext';
import type { AuthUser } from '../types/auth';
import type { Building } from '../types/models';
import {
  formatCurrencyVnd,
  formatDate,
  getErrorMessage,
} from '../utils/format';

interface BuildingFormState {
  name: string;
  address: string;
  electricityUnitPrice: string;
  waterUnitPrice: string;
}

const EMPTY_FORM: BuildingFormState = {
  name: '',
  address: '',
  electricityUnitPrice: '',
  waterUnitPrice: '',
};

export function BuildingsPage() {
  const { user } = useAuth();
  const isOwner = user?.role === 'OWNER';

  const [buildings, setBuildings] = useState<Building[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [pageError, setPageError] = useState<string | null>(null);
  const [feedbackMessage, setFeedbackMessage] = useState<string | null>(null);

  const [isFormOpen, setIsFormOpen] = useState(false);
  const [editingBuilding, setEditingBuilding] = useState<Building | null>(null);
  const [form, setForm] = useState<BuildingFormState>(EMPTY_FORM);
  const [formError, setFormError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  const [deletingBuilding, setDeletingBuilding] = useState<Building | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);

  const [managersBuilding, setManagersBuilding] = useState<Building | null>(null);
  const [assignedManagers, setAssignedManagers] = useState<AuthUser[]>([]);
  const [allManagers, setAllManagers] = useState<AuthUser[]>([]);
  const [selectedManagerId, setSelectedManagerId] = useState('');
  const [isLoadingManagers, setIsLoadingManagers] = useState(false);
  const [managerError, setManagerError] = useState<string | null>(null);
  const [isUpdatingManager, setIsUpdatingManager] = useState(false);

  const loadBuildings = useCallback(async () => {
    setIsLoading(true);
    setPageError(null);
    try {
      const data = await listBuildings();
      setBuildings(data);
    } catch (error) {
      setPageError(getErrorMessage(error, 'Failed to load buildings.'));
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadBuildings();
  }, [loadBuildings]);

  const availableManagers = useMemo(() => {
    const assignedIds = new Set(assignedManagers.map((manager) => manager.id));
    return allManagers.filter(
      (manager) => manager.isActive && !assignedIds.has(manager.id),
    );
  }, [allManagers, assignedManagers]);

  const openCreateModal = () => {
    setEditingBuilding(null);
    setForm(EMPTY_FORM);
    setFormError(null);
    setIsFormOpen(true);
  };

  const openEditModal = (building: Building) => {
    setEditingBuilding(building);
    setForm({
      name: building.name,
      address: building.address,
      electricityUnitPrice: String(Number(building.electricityUnitPrice)),
      waterUnitPrice: String(Number(building.waterUnitPrice)),
    });
    setFormError(null);
    setIsFormOpen(true);
  };

  const closeFormModal = () => {
    if (isSaving) return;
    setIsFormOpen(false);
    setEditingBuilding(null);
    setFormError(null);
  };

  const handleSaveBuilding = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setFormError(null);
    setFeedbackMessage(null);

    const name = form.name.trim();
    const address = form.address.trim();
    const electricityUnitPrice = Number(form.electricityUnitPrice);
    const waterUnitPrice = Number(form.waterUnitPrice);

    if (!name) {
      setFormError('Building name is required.');
      return;
    }
    if (!address) {
      setFormError('Building address is required.');
      return;
    }
    if (
      form.electricityUnitPrice.trim() === '' ||
      !Number.isFinite(electricityUnitPrice) ||
      electricityUnitPrice < 0
    ) {
      setFormError('Electricity unit price must be a non-negative number.');
      return;
    }
    if (
      form.waterUnitPrice.trim() === '' ||
      !Number.isFinite(waterUnitPrice) ||
      waterUnitPrice < 0
    ) {
      setFormError('Water unit price must be a non-negative number.');
      return;
    }

    const payload = {
      name,
      address,
      electricityUnitPrice,
      waterUnitPrice,
    };

    setIsSaving(true);
    try {
      if (editingBuilding) {
        await updateBuilding(editingBuilding.id, payload);
        setFeedbackMessage(`Updated building "${name}".`);
      } else {
        await createBuilding(payload);
        setFeedbackMessage(`Created building "${name}".`);
      }
      setIsFormOpen(false);
      setEditingBuilding(null);
      await loadBuildings();
    } catch (error) {
      setFormError(getErrorMessage(error, 'Failed to save building.'));
    } finally {
      setIsSaving(false);
    }
  };

  const openDeleteModal = (building: Building) => {
    setDeletingBuilding(building);
    setDeleteError(null);
  };

  const handleConfirmDelete = async () => {
    if (!deletingBuilding) return;
    setDeleteError(null);
    setFeedbackMessage(null);
    setIsDeleting(true);
    try {
      await deleteBuilding(deletingBuilding.id);
      setFeedbackMessage(`Deleted building "${deletingBuilding.name}".`);
      setDeletingBuilding(null);
      await loadBuildings();
    } catch (error) {
      setDeleteError(getErrorMessage(error, 'Failed to delete building.'));
    } finally {
      setIsDeleting(false);
    }
  };

  const openManagersModal = async (building: Building) => {
    setManagersBuilding(building);
    setManagerError(null);
    setSelectedManagerId('');
    setIsLoadingManagers(true);
    try {
      const [assigned, users] = await Promise.all([
        listBuildingManagers(building.id),
        listUsers(),
      ]);
      setAssignedManagers(assigned);
      setAllManagers(users.filter((entry) => entry.role === 'MANAGER'));
    } catch (error) {
      setManagerError(getErrorMessage(error, 'Failed to load managers.'));
    } finally {
      setIsLoadingManagers(false);
    }
  };

  const closeManagersModal = () => {
    if (isUpdatingManager) return;
    setManagersBuilding(null);
    setAssignedManagers([]);
    setAllManagers([]);
    setSelectedManagerId('');
    setManagerError(null);
  };

  const handleAssignManager = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!managersBuilding || !selectedManagerId) {
      return;
    }

    setManagerError(null);
    setIsUpdatingManager(true);
    try {
      const response = await assignBuildingManager(
        managersBuilding.id,
        selectedManagerId,
      );
      setAssignedManagers((prev) => [response.manager, ...prev]);
      setSelectedManagerId('');
    } catch (error) {
      setManagerError(getErrorMessage(error, 'Failed to assign manager.'));
    } finally {
      setIsUpdatingManager(false);
    }
  };

  const handleUnassignManager = async (managerId: string) => {
    if (!managersBuilding) return;

    setManagerError(null);
    setIsUpdatingManager(true);
    try {
      await unassignBuildingManager(managersBuilding.id, managerId);
      setAssignedManagers((prev) =>
        prev.filter((manager) => manager.id !== managerId),
      );
    } catch (error) {
      setManagerError(getErrorMessage(error, 'Failed to remove manager.'));
    } finally {
      setIsUpdatingManager(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold text-slate-900">Buildings</h1>
          <p className="mt-1 text-sm text-slate-500">
            {isOwner
              ? 'Manage buildings, utility unit prices, and assigned building managers.'
              : 'View buildings assigned to you and their configured utility unit prices.'}
          </p>
        </div>

        {isOwner && (
          <button
            type="button"
            onClick={openCreateModal}
            className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-indigo-700"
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
            <span>Add building</span>
          </button>
        )}
      </div>

      {!isOwner && (
        <div className="rounded-lg border border-sky-200 bg-sky-50 px-4 py-3 text-sm text-sky-800">
          Read-only view: Only owners can create, edit, delete buildings, or assign managers.
        </div>
      )}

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
            <span>Loading buildings...</span>
          </div>
        ) : buildings.length === 0 ? (
          <div className="px-6 py-16 text-center">
            <p className="text-sm font-medium text-slate-900">
              No buildings found
            </p>
            <p className="mt-1 text-sm text-slate-500">
              {isOwner
                ? 'Create your first building to start adding rooms and contracts.'
                : 'No buildings have been assigned to your account yet.'}
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-200 text-sm">
              <thead className="bg-slate-50 text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="px-5 py-3">Building</th>
                  <th className="px-5 py-3">Address</th>
                  <th className="px-5 py-3">Electricity / kWh</th>
                  <th className="px-5 py-3">Water / m³</th>
                  <th className="px-5 py-3">Created</th>
                  {isOwner && (
                    <th className="px-5 py-3 text-right">Actions</th>
                  )}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {buildings.map((building) => (
                  <tr key={building.id} className="hover:bg-slate-50/70">
                    <td className="px-5 py-3.5 font-medium text-slate-900">
                      {building.name}
                    </td>
                    <td className="px-5 py-3.5 text-slate-600">
                      {building.address}
                    </td>
                    <td className="whitespace-nowrap px-5 py-3.5 text-slate-700">
                      {formatCurrencyVnd(building.electricityUnitPrice)}
                    </td>
                    <td className="whitespace-nowrap px-5 py-3.5 text-slate-700">
                      {formatCurrencyVnd(building.waterUnitPrice)}
                    </td>
                    <td className="whitespace-nowrap px-5 py-3.5 text-slate-500">
                      {formatDate(building.createdAt)}
                    </td>
                    {isOwner && (
                      <td className="whitespace-nowrap px-5 py-3.5 text-right">
                        <div className="inline-flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => void openManagersModal(building)}
                            className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 transition hover:bg-slate-50"
                          >
                            Managers
                          </button>
                          <button
                            type="button"
                            onClick={() => openEditModal(building)}
                            className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 transition hover:bg-slate-50"
                          >
                            Edit
                          </button>
                          <button
                            type="button"
                            onClick={() => openDeleteModal(building)}
                            className="rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-xs font-medium text-rose-700 transition hover:bg-rose-100"
                          >
                            Delete
                          </button>
                        </div>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {isOwner && (
        <>
          <Modal
            isOpen={isFormOpen}
            title={editingBuilding ? 'Edit building' : 'Create building'}
            subtitle="Configure building address and default electricity/water unit prices."
            onClose={closeFormModal}
          >
            <form onSubmit={handleSaveBuilding} className="space-y-4">
              {formError && (
                <div
                  role="alert"
                  className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700"
                >
                  {formError}
                </div>
              )}

              <div>
                <label
                  htmlFor="building-name"
                  className="block text-sm font-medium text-slate-700"
                >
                  Name
                </label>
                <input
                  id="building-name"
                  type="text"
                  required
                  value={form.name}
                  onChange={(event) =>
                    setForm((prev) => ({ ...prev, name: event.target.value }))
                  }
                  placeholder="Sunrise Apartments"
                  className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                />
              </div>

              <div>
                <label
                  htmlFor="building-address"
                  className="block text-sm font-medium text-slate-700"
                >
                  Address
                </label>
                <input
                  id="building-address"
                  type="text"
                  required
                  value={form.address}
                  onChange={(event) =>
                    setForm((prev) => ({
                      ...prev,
                      address: event.target.value,
                    }))
                  }
                  placeholder="123 Le Loi, District 1, HCMC"
                  className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                />
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <label
                    htmlFor="building-electric"
                    className="block text-sm font-medium text-slate-700"
                  >
                    Electricity price (VND/kWh)
                  </label>
                  <input
                    id="building-electric"
                    type="number"
                    min="0"
                    step="0.01"
                    required
                    value={form.electricityUnitPrice}
                    onChange={(event) =>
                      setForm((prev) => ({
                        ...prev,
                        electricityUnitPrice: event.target.value,
                      }))
                    }
                    placeholder="3500"
                    className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                  />
                </div>

                <div>
                  <label
                    htmlFor="building-water"
                    className="block text-sm font-medium text-slate-700"
                  >
                    Water price (VND/m³)
                  </label>
                  <input
                    id="building-water"
                    type="number"
                    min="0"
                    step="0.01"
                    required
                    value={form.waterUnitPrice}
                    onChange={(event) =>
                      setForm((prev) => ({
                        ...prev,
                        waterUnitPrice: event.target.value,
                      }))
                    }
                    placeholder="20000"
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
                    : editingBuilding
                      ? 'Save changes'
                      : 'Create building'}
                </button>
              </div>
            </form>
          </Modal>

          <Modal
            isOpen={Boolean(deletingBuilding)}
            title="Delete building"
            onClose={() => {
              if (!isDeleting) {
                setDeletingBuilding(null);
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
                Are you sure you want to delete{' '}
                <span className="font-semibold text-slate-900">
                  {deletingBuilding?.name}
                </span>
                ? Buildings with existing rooms or related records cannot be deleted.
              </p>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setDeletingBuilding(null);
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
            isOpen={Boolean(managersBuilding)}
            title="Manage building managers"
            subtitle={managersBuilding?.name}
            onClose={closeManagersModal}
          >
            <div className="space-y-5">
              {managerError && (
                <div
                  role="alert"
                  className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700"
                >
                  {managerError}
                </div>
              )}

              {isLoadingManagers ? (
                <div className="flex items-center gap-2 py-6 text-sm text-slate-500">
                  <span className="h-4 w-4 animate-spin rounded-full border-2 border-indigo-600 border-t-transparent" />
                  <span>Loading managers...</span>
                </div>
              ) : (
                <>
                  <form
                    onSubmit={handleAssignManager}
                    className="flex flex-col gap-2 sm:flex-row"
                  >
                    <select
                      aria-label="Select manager to assign"
                      value={selectedManagerId}
                      onChange={(event) =>
                        setSelectedManagerId(event.target.value)
                      }
                      disabled={isUpdatingManager || availableManagers.length === 0}
                      className="block flex-1 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 disabled:bg-slate-100"
                    >
                      <option value="">
                        {availableManagers.length === 0
                          ? 'No unassigned active managers available'
                          : 'Select a manager to assign...'}
                      </option>
                      {availableManagers.map((manager) => (
                        <option key={manager.id} value={manager.id}>
                          {manager.fullName} ({manager.email})
                        </option>
                      ))}
                    </select>
                    <button
                      type="submit"
                      disabled={!selectedManagerId || isUpdatingManager}
                      className="shrink-0 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      Assign
                    </button>
                  </form>

                  <div>
                    <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">
                      Assigned managers ({assignedManagers.length})
                    </h3>
                    {assignedManagers.length === 0 ? (
                      <div className="rounded-lg border border-dashed border-slate-300 bg-slate-50 px-4 py-5 text-center text-sm text-slate-500">
                        No managers assigned to this building yet.
                      </div>
                    ) : (
                      <ul className="divide-y divide-slate-200 rounded-lg border border-slate-200">
                        {assignedManagers.map((manager) => (
                          <li
                            key={manager.id}
                            className="flex items-center justify-between gap-3 px-4 py-3"
                          >
                            <div className="min-w-0">
                              <p className="truncate text-sm font-medium text-slate-900">
                                {manager.fullName}
                              </p>
                              <p className="truncate text-xs text-slate-500">
                                {manager.email}
                              </p>
                            </div>
                            <button
                              type="button"
                              onClick={() =>
                                void handleUnassignManager(manager.id)
                              }
                              disabled={isUpdatingManager}
                              className="shrink-0 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1 text-xs font-medium text-rose-700 hover:bg-rose-100 disabled:opacity-60"
                            >
                              Remove
                            </button>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                </>
              )}
            </div>
          </Modal>
        </>
      )}
    </div>
  );
}
