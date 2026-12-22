import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  createUser,
  deleteUser,
  listUsers,
  updateUser,
} from '../api/users.api';
import { AttachmentList } from '../components/files/AttachmentList';
import { PresignedFileUpload } from '../components/files/PresignedFileUpload';
import { Modal } from '../components/ui/Modal';
import { ROLE_BADGE_CLASSES, ROLE_LABELS } from '../config/navigation';
import { useAuth } from '../contexts/AuthContext';
import type { AuthUser, UserRole } from '../types/auth';
import { formatDate, getErrorMessage } from '../utils/format';

type RoleFilter = 'ALL' | 'MANAGER' | 'TENANT';

interface UserFormState {
  email: string;
  password: string;
  fullName: string;
  role: 'MANAGER' | 'TENANT';
  phone: string;
  telegramChatId: string;
  isActive: boolean;
}

function getEmptyForm(defaultRole: 'MANAGER' | 'TENANT'): UserFormState {
  return {
    email: '',
    password: '',
    fullName: '',
    role: defaultRole,
    phone: '',
    telegramChatId: '',
    isActive: true,
  };
}

export function UsersPage() {
  const { user: currentUser } = useAuth();
  const isOwner = currentUser?.role === 'OWNER';

  const [users, setUsers] = useState<AuthUser[]>([]);
  const [roleFilter, setRoleFilter] = useState<RoleFilter>('ALL');
  const [isLoading, setIsLoading] = useState(true);
  const [pageError, setPageError] = useState<string | null>(null);
  const [feedbackMessage, setFeedbackMessage] = useState<string | null>(null);

  const [isFormOpen, setIsFormOpen] = useState(false);
  const [editingUser, setEditingUser] = useState<AuthUser | null>(null);
  const [form, setForm] = useState<UserFormState>(() => getEmptyForm('TENANT'));
  const [formError, setFormError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  const [statusTarget, setStatusTarget] = useState<AuthUser | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [isUpdatingStatus, setIsUpdatingStatus] = useState(false);

  const [idCardUser, setIdCardUser] = useState<AuthUser | null>(null);
  const [idCardRefreshKey, setIdCardRefreshKey] = useState(0);

  const loadUsers = useCallback(async () => {
    setIsLoading(true);
    setPageError(null);
    try {
      const data = await listUsers();
      setUsers(data);
    } catch (error) {
      setPageError(getErrorMessage(error, 'Failed to load users.'));
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadUsers();
  }, [loadUsers]);

  const filteredUsers = useMemo(() => {
    if (!isOwner) {
      return users.filter((entry) => entry.role === 'TENANT');
    }
    if (roleFilter === 'ALL') {
      return users;
    }
    return users.filter((entry) => entry.role === roleFilter);
  }, [users, roleFilter, isOwner]);

  const canManageUser = (target: AuthUser): boolean => {
    if (!currentUser) return false;
    if (isOwner) {
      return target.role !== 'OWNER' || target.id === currentUser.id;
    }
    return target.role === 'TENANT';
  };

  const canToggleActive = (target: AuthUser): boolean => {
    if (!currentUser) return false;
    if (target.id === currentUser.id || target.role === 'OWNER') {
      return false;
    }
    if (isOwner) {
      return target.role === 'MANAGER' || target.role === 'TENANT';
    }
    return target.role === 'TENANT';
  };

  const canAccessIdCard = (target: AuthUser): boolean => {
    if (!currentUser) return false;
    if (isOwner) {
      return target.role !== 'OWNER' || target.id === currentUser.id;
    }
    return target.role === 'TENANT' || target.id === currentUser.id;
  };

  const openCreateModal = () => {
    setEditingUser(null);
    setForm(getEmptyForm('TENANT'));
    setFormError(null);
    setIsFormOpen(true);
  };

  const openEditModal = (target: AuthUser) => {
    setEditingUser(target);
    setForm({
      email: target.email,
      password: '',
      fullName: target.fullName,
      role: target.role === 'MANAGER' ? 'MANAGER' : 'TENANT',
      phone: target.phone ?? '',
      telegramChatId: target.telegramChatId ?? '',
      isActive: target.isActive,
    });
    setFormError(null);
    setIsFormOpen(true);
  };

  const closeFormModal = () => {
    if (isSaving) return;
    setIsFormOpen(false);
    setEditingUser(null);
    setFormError(null);
  };

  const handleSaveUser = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setFormError(null);
    setFeedbackMessage(null);

    const fullName = form.fullName.trim();
    const phone = form.phone.trim();
    const telegramChatId = form.telegramChatId.trim();

    if (!fullName) {
      setFormError('Full name is required.');
      return;
    }

    setIsSaving(true);
    try {
      if (editingUser) {
        if (form.password.length > 0 && form.password.length < 8) {
          setFormError('New password must be at least 8 characters.');
          setIsSaving(false);
          return;
        }

        const payload: Parameters<typeof updateUser>[1] = {
          fullName,
          phone: phone.length > 0 ? phone : null,
          telegramChatId: telegramChatId.length > 0 ? telegramChatId : null,
        };

        if (canToggleActive(editingUser)) {
          payload.isActive = form.isActive;
        }

        if (form.password.length > 0) {
          payload.password = form.password;
        }

        await updateUser(editingUser.id, payload);
        setFeedbackMessage(`Updated account "${fullName}".`);
      } else {
        const email = form.email.trim().toLowerCase();
        if (!email || !email.includes('@')) {
          setFormError('Please enter a valid email address.');
          setIsSaving(false);
          return;
        }
        if (form.password.length < 8) {
          setFormError('Password must be at least 8 characters.');
          setIsSaving(false);
          return;
        }

        const roleToCreate: UserRole = isOwner ? form.role : 'TENANT';
        const payload: Parameters<typeof createUser>[0] = {
          email,
          password: form.password,
          fullName,
          role: roleToCreate,
          ...(phone.length > 0 ? { phone } : {}),
          ...(telegramChatId.length > 0 ? { telegramChatId } : {}),
        };

        await createUser(payload);
        setFeedbackMessage(`Created ${ROLE_LABELS[roleToCreate].toLowerCase()} account "${fullName}".`);
      }

      setIsFormOpen(false);
      setEditingUser(null);
      await loadUsers();
    } catch (error) {
      setFormError(getErrorMessage(error, 'Failed to save user account.'));
    } finally {
      setIsSaving(false);
    }
  };

  const handleConfirmToggleStatus = async () => {
    if (!statusTarget) return;
    setStatusError(null);
    setFeedbackMessage(null);
    setIsUpdatingStatus(true);
    try {
      if (statusTarget.isActive) {
        await deleteUser(statusTarget.id);
        setFeedbackMessage(`Deactivated "${statusTarget.fullName}".`);
      } else {
        await updateUser(statusTarget.id, { isActive: true });
        setFeedbackMessage(`Reactivated "${statusTarget.fullName}".`);
      }
      setStatusTarget(null);
      await loadUsers();
    } catch (error) {
      setStatusError(
        getErrorMessage(error, 'Failed to update account status.'),
      );
    } finally {
      setIsUpdatingStatus(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold text-slate-900">Users</h1>
          <p className="mt-1 text-sm text-slate-500">
            {isOwner
              ? 'Manage manager and tenant accounts, Telegram chat IDs, and ID card documents.'
              : 'Create and manage tenant accounts, Telegram chat IDs, and ID card documents.'}
          </p>
        </div>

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
          <span>{isOwner ? 'Add user' : 'Add tenant'}</span>
        </button>
      </div>

      {isOwner && (
        <div className="flex flex-wrap items-center gap-2">
          {(['ALL', 'MANAGER', 'TENANT'] as const).map((role) => (
            <button
              key={role}
              type="button"
              onClick={() => setRoleFilter(role)}
              className={`rounded-lg px-3 py-1.5 text-sm font-medium transition ${
                roleFilter === role
                  ? 'bg-indigo-600 text-white'
                  : 'border border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
              }`}
            >
              {role === 'ALL' ? 'All roles' : ROLE_LABELS[role]}
            </button>
          ))}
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
            <span>Loading users...</span>
          </div>
        ) : filteredUsers.length === 0 ? (
          <div className="px-6 py-16 text-center">
            <p className="text-sm font-medium text-slate-900">No users found</p>
            <p className="mt-1 text-sm text-slate-500">
              {isOwner
                ? 'Try changing the role filter or add a new manager or tenant.'
                : 'Add your first tenant account to begin creating contracts.'}
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-200 text-sm">
              <thead className="bg-slate-50 text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="px-5 py-3">User</th>
                  <th className="px-5 py-3">Role</th>
                  <th className="px-5 py-3">Phone</th>
                  <th className="px-5 py-3">Telegram Chat ID</th>
                  <th className="px-5 py-3">Status</th>
                  <th className="px-5 py-3">Created</th>
                  <th className="px-5 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {filteredUsers.map((entry) => {
                  const isSelf = entry.id === currentUser?.id;
                  return (
                    <tr key={entry.id} className="hover:bg-slate-50/70">
                      <td className="px-5 py-3.5">
                        <p className="font-medium text-slate-900">
                          {entry.fullName}
                          {isSelf && (
                            <span className="ml-2 text-xs font-normal text-slate-400">
                              (You)
                            </span>
                          )}
                        </p>
                        <p className="text-xs text-slate-500">{entry.email}</p>
                      </td>
                      <td className="whitespace-nowrap px-5 py-3.5">
                        <span
                          className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-medium ring-1 ring-inset ${ROLE_BADGE_CLASSES[entry.role]}`}
                        >
                          {ROLE_LABELS[entry.role]}
                        </span>
                      </td>
                      <td className="whitespace-nowrap px-5 py-3.5 text-slate-600">
                        {entry.phone || '—'}
                      </td>
                      <td className="whitespace-nowrap px-5 py-3.5 font-mono text-xs text-slate-600">
                        {entry.telegramChatId || '—'}
                      </td>
                      <td className="whitespace-nowrap px-5 py-3.5">
                        <span
                          className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-medium ring-1 ring-inset ${
                            entry.isActive
                              ? 'bg-emerald-50 text-emerald-700 ring-emerald-600/20'
                              : 'bg-slate-100 text-slate-600 ring-slate-500/20'
                          }`}
                        >
                          {entry.isActive ? 'Active' : 'Inactive'}
                        </span>
                      </td>
                      <td className="whitespace-nowrap px-5 py-3.5 text-slate-500">
                        {formatDate(entry.createdAt)}
                      </td>
                      <td className="whitespace-nowrap px-5 py-3.5 text-right">
                        <div className="inline-flex items-center gap-2">
                          {canAccessIdCard(entry) && (
                            <button
                              type="button"
                              onClick={() => {
                                setIdCardUser(entry);
                                setIdCardRefreshKey(0);
                              }}
                              className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 transition hover:bg-slate-50"
                            >
                              ID Card
                            </button>
                          )}
                          {canManageUser(entry) && (
                            <button
                              type="button"
                              onClick={() => openEditModal(entry)}
                              className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 transition hover:bg-slate-50"
                            >
                              Edit
                            </button>
                          )}
                          {canToggleActive(entry) && (
                            <button
                              type="button"
                              onClick={() => {
                                setStatusTarget(entry);
                                setStatusError(null);
                              }}
                              className={`rounded-lg border px-2.5 py-1.5 text-xs font-medium transition ${
                                entry.isActive
                                  ? 'border-rose-200 bg-rose-50 text-rose-700 hover:bg-rose-100'
                                  : 'border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100'
                              }`}
                            >
                              {entry.isActive ? 'Deactivate' : 'Activate'}
                            </button>
                          )}
                        </div>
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
        isOpen={isFormOpen}
        title={
          editingUser
            ? `Edit ${ROLE_LABELS[editingUser.role].toLowerCase()}`
            : isOwner
              ? 'Create user'
              : 'Create tenant'
        }
        subtitle={
          editingUser
            ? editingUser.email
            : 'Fill in account details. Password must be at least 8 characters.'
        }
        onClose={closeFormModal}
      >
        <form onSubmit={handleSaveUser} className="space-y-4">
          {formError && (
            <div
              role="alert"
              className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700"
            >
              {formError}
            </div>
          )}

          {!editingUser && (
            <>
              <div>
                <label
                  htmlFor="user-email"
                  className="block text-sm font-medium text-slate-700"
                >
                  Email
                </label>
                <input
                  id="user-email"
                  type="email"
                  required
                  value={form.email}
                  onChange={(event) =>
                    setForm((prev) => ({ ...prev, email: event.target.value }))
                  }
                  placeholder="user@example.com"
                  className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                />
              </div>

              {isOwner && (
                <div>
                  <label
                    htmlFor="user-role"
                    className="block text-sm font-medium text-slate-700"
                  >
                    Role
                  </label>
                  <select
                    id="user-role"
                    value={form.role}
                    onChange={(event) =>
                      setForm((prev) => ({
                        ...prev,
                        role: event.target.value as 'MANAGER' | 'TENANT',
                      }))
                    }
                    className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                  >
                    <option value="TENANT">Tenant</option>
                    <option value="MANAGER">Manager</option>
                  </select>
                </div>
              )}
            </>
          )}

          <div>
            <label
              htmlFor="user-full-name"
              className="block text-sm font-medium text-slate-700"
            >
              Full name
            </label>
            <input
              id="user-full-name"
              type="text"
              required
              value={form.fullName}
              onChange={(event) =>
                setForm((prev) => ({ ...prev, fullName: event.target.value }))
              }
              placeholder="Nguyen Van A"
              className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
            />
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label
                htmlFor="user-phone"
                className="block text-sm font-medium text-slate-700"
              >
                Phone (optional)
              </label>
              <input
                id="user-phone"
                type="text"
                value={form.phone}
                onChange={(event) =>
                  setForm((prev) => ({ ...prev, phone: event.target.value }))
                }
                placeholder="0901234567"
                className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
              />
            </div>

            <div>
              <label
                htmlFor="user-telegram"
                className="block text-sm font-medium text-slate-700"
              >
                Telegram Chat ID (optional)
              </label>
              <input
                id="user-telegram"
                type="text"
                value={form.telegramChatId}
                onChange={(event) =>
                  setForm((prev) => ({
                    ...prev,
                    telegramChatId: event.target.value,
                  }))
                }
                placeholder="123456789"
                className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
              />
            </div>
          </div>

          <div>
            <label
              htmlFor="user-password"
              className="block text-sm font-medium text-slate-700"
            >
              {editingUser ? 'New password (optional)' : 'Password'}
            </label>
            <input
              id="user-password"
              type="password"
              required={!editingUser}
              minLength={editingUser ? undefined : 8}
              value={form.password}
              onChange={(event) =>
                setForm((prev) => ({ ...prev, password: event.target.value }))
              }
              placeholder={
                editingUser
                  ? 'Leave blank to keep current password'
                  : 'Minimum 8 characters'
              }
              className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
            />
          </div>

          {editingUser && canToggleActive(editingUser) && (
            <label className="flex items-center gap-2 text-sm text-slate-700">
              <input
                type="checkbox"
                checked={form.isActive}
                onChange={(event) =>
                  setForm((prev) => ({
                    ...prev,
                    isActive: event.target.checked,
                  }))
                }
                className="h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
              />
              <span>Account is active</span>
            </label>
          )}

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
                : editingUser
                  ? 'Save changes'
                  : 'Create account'}
            </button>
          </div>
        </form>
      </Modal>

      <Modal
        isOpen={Boolean(statusTarget)}
        title={statusTarget?.isActive ? 'Deactivate account' : 'Activate account'}
        onClose={() => {
          if (!isUpdatingStatus) {
            setStatusTarget(null);
            setStatusError(null);
          }
        }}
      >
        <div className="space-y-4">
          {statusError && (
            <div
              role="alert"
              className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700"
            >
              {statusError}
            </div>
          )}
          <p className="text-sm text-slate-600">
            Are you sure you want to{' '}
            {statusTarget?.isActive ? 'deactivate' : 'reactivate'}{' '}
            <span className="font-semibold text-slate-900">
              {statusTarget?.fullName}
            </span>{' '}
            ({statusTarget?.email})?
          </p>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => {
                setStatusTarget(null);
                setStatusError(null);
              }}
              disabled={isUpdatingStatus}
              className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => void handleConfirmToggleStatus()}
              disabled={isUpdatingStatus}
              className={`rounded-lg px-4 py-2 text-sm font-semibold text-white disabled:opacity-60 ${
                statusTarget?.isActive
                  ? 'bg-rose-600 hover:bg-rose-700'
                  : 'bg-emerald-600 hover:bg-emerald-700'
              }`}
            >
              {isUpdatingStatus
                ? 'Updating...'
                : statusTarget?.isActive
                  ? 'Deactivate'
                  : 'Activate'}
            </button>
          </div>
        </div>
      </Modal>

      <Modal
        isOpen={Boolean(idCardUser)}
        title="ID Card (CCCD) attachments"
        subtitle={
          idCardUser ? `${idCardUser.fullName} · ${idCardUser.email}` : undefined
        }
        maxWidthClass="max-w-xl"
        onClose={() => setIdCardUser(null)}
      >
        {idCardUser && (
          <div className="space-y-5">
            <PresignedFileUpload
              ownerType="USER_ID_CARD"
              ownerId={idCardUser.id}
              label="Upload ID card scan"
              onUploaded={() => setIdCardRefreshKey((prev) => prev + 1)}
            />
            <div>
              <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">
                Uploaded files
              </h3>
              <AttachmentList
                ownerType="USER_ID_CARD"
                ownerId={idCardUser.id}
                refreshKey={idCardRefreshKey}
                emptyMessage="No ID card documents uploaded for this user."
              />
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
