import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
} from 'react';
import { listBuildings } from '../api/buildings.api';
import {
  ALLOWED_UPLOAD_MIME_TYPES,
  MAX_UPLOAD_SIZE_BYTES,
  confirmUpload,
  presignUpload,
  uploadToPresignedUrl,
  type AllowedUploadMimeType,
} from '../api/files.api';
import { listRooms } from '../api/rooms.api';
import { createTicket, listTickets } from '../api/tickets.api';
import { AttachmentList } from '../components/files/AttachmentList';
import { PresignedFileUpload } from '../components/files/PresignedFileUpload';
import { TicketStatusActions } from '../components/tickets/TicketStatusActions';
import { Modal } from '../components/ui/Modal';
import { useAuth } from '../contexts/AuthContext';
import type {
  Building,
  Room,
  Ticket,
  TicketPriority,
  TicketStatus,
} from '../types/models';
import {
  formatDateTime,
  formatFileSize,
  getErrorMessage,
} from '../utils/format';

const TICKET_STATUS_OPTIONS: TicketStatus[] = [
  'OPEN',
  'IN_PROGRESS',
  'RESOLVED',
  'CLOSED',
];

const TICKET_PRIORITY_OPTIONS: TicketPriority[] = ['LOW', 'MEDIUM', 'HIGH'];

const TICKET_STATUS_LABELS: Record<TicketStatus, string> = {
  OPEN: 'Open',
  IN_PROGRESS: 'In Progress',
  RESOLVED: 'Resolved',
  CLOSED: 'Closed',
};

const TICKET_STATUS_BADGE_CLASSES: Record<TicketStatus, string> = {
  OPEN: 'bg-amber-50 text-amber-700 ring-amber-600/20',
  IN_PROGRESS: 'bg-sky-50 text-sky-700 ring-sky-600/20',
  RESOLVED: 'bg-emerald-50 text-emerald-700 ring-emerald-600/20',
  CLOSED: 'bg-slate-100 text-slate-600 ring-slate-500/20',
};

const TICKET_PRIORITY_BADGE_CLASSES: Record<TicketPriority, string> = {
  LOW: 'bg-slate-100 text-slate-700 ring-slate-500/20',
  MEDIUM: 'bg-indigo-50 text-indigo-700 ring-indigo-600/20',
  HIGH: 'bg-rose-50 text-rose-700 ring-rose-600/20',
};

interface CreateTicketFormState {
  roomId: string;
  title: string;
  description: string;
  priority: TicketPriority;
}

function isAllowedMimeType(value: string): value is AllowedUploadMimeType {
  return (ALLOWED_UPLOAD_MIME_TYPES as readonly string[]).includes(value);
}

function createEmptyForm(roomId: string): CreateTicketFormState {
  return {
    roomId,
    title: '',
    description: '',
    priority: 'MEDIUM',
  };
}

export function TicketsPage() {
  const { user } = useAuth();
  const attachmentInputId = useId();
  const attachmentInputRef = useRef<HTMLInputElement | null>(null);

  const isStaff = user?.role === 'OWNER' || user?.role === 'MANAGER';

  const [buildings, setBuildings] = useState<Building[]>([]);
  const [rooms, setRooms] = useState<Room[]>([]);
  const [tickets, setTickets] = useState<Ticket[]>([]);

  const [buildingFilter, setBuildingFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState<TicketStatus | ''>('');
  const [priorityFilter, setPriorityFilter] = useState<TicketPriority | ''>('');

  const [isLoading, setIsLoading] = useState(true);
  const [pageError, setPageError] = useState<string | null>(null);
  const [feedbackMessage, setFeedbackMessage] = useState<string | null>(null);
  const [feedbackTone, setFeedbackTone] = useState<'success' | 'warning'>('success');

  const [isCreateModalOpen, setIsCreateModalOpen] = useState(false);
  const [form, setForm] = useState<CreateTicketFormState>(() =>
    createEmptyForm(''),
  );
  const [queuedFiles, setQueuedFiles] = useState<File[]>([]);
  const [fileSelectionError, setFileSelectionError] = useState<string | null>(
    null,
  );
  const [formError, setFormError] = useState<string | null>(null);
  const [submitStage, setSubmitStage] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const [selectedTicket, setSelectedTicket] = useState<Ticket | null>(null);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [detailNotice, setDetailNotice] = useState<string | null>(null);
  const [attachmentsRefreshKey, setAttachmentsRefreshKey] = useState(0);

  const buildingMap = useMemo(() => {
    const map = new Map<string, Building>();
    for (const building of buildings) {
      map.set(building.id, building);
    }
    return map;
  }, [buildings]);

  const statusCounts = useMemo(() => {
    const counts = {
      total: tickets.length,
      OPEN: 0,
      IN_PROGRESS: 0,
      RESOLVED: 0,
      CLOSED: 0,
    };
    for (const ticket of tickets) {
      counts[ticket.status] += 1;
    }
    return counts;
  }, [tickets]);

  useEffect(() => {
    if (!user) {
      return;
    }

    let isCancelled = false;

    async function loadReferenceData() {
      try {
        if (isStaff) {
          const [buildingsData, roomsData] = await Promise.all([
            listBuildings(),
            listRooms(),
          ]);
          if (!isCancelled) {
            setBuildings(buildingsData);
            setRooms(roomsData);
          }
        } else {
          const roomsData = await listRooms();
          if (!isCancelled) {
            setBuildings([]);
            setRooms(roomsData);
          }
        }
      } catch (error) {
        if (!isCancelled) {
          setPageError(
            getErrorMessage(error, 'Failed to load available rooms.'),
          );
        }
      }
    }

    void loadReferenceData();
    return () => {
      isCancelled = true;
    };
  }, [user, isStaff]);

  const loadTickets = useCallback(async () => {
    if (!user) {
      return;
    }

    setIsLoading(true);
    setPageError(null);
    try {
      const data = await listTickets({
        buildingId: isStaff && buildingFilter ? buildingFilter : undefined,
        status: statusFilter || undefined,
        priority: priorityFilter || undefined,
      });
      setTickets(data);
    } catch (error) {
      setPageError(getErrorMessage(error, 'Failed to load tickets.'));
    } finally {
      setIsLoading(false);
    }
  }, [user, isStaff, buildingFilter, statusFilter, priorityFilter]);

  useEffect(() => {
    void loadTickets();
  }, [loadTickets]);

  const resetFileInput = () => {
    if (attachmentInputRef.current) {
      attachmentInputRef.current.value = '';
    }
  };

  const openCreateModal = () => {
    const defaultRoomId =
      rooms.length === 1
        ? rooms[0].id
        : isStaff && buildingFilter
          ? rooms.find((room) => room.buildingId === buildingFilter)?.id || ''
          : rooms[0]?.id || '';

    setForm(createEmptyForm(defaultRoomId));
    setQueuedFiles([]);
    setFileSelectionError(null);
    setFormError(null);
    setSubmitStage(null);
    setIsCreateModalOpen(true);
  };

  const closeCreateModal = () => {
    if (isSubmitting) return;
    setIsCreateModalOpen(false);
    setFormError(null);
    setFileSelectionError(null);
    setQueuedFiles([]);
    resetFileInput();
  };

  const handleQueueFilesChange = (event: ChangeEvent<HTMLInputElement>) => {
    setFileSelectionError(null);
    const selected = Array.from(event.target.files ?? []);
    if (selected.length === 0) {
      return;
    }

    const accepted: File[] = [];
    const rejected: string[] = [];

    for (const file of selected) {
      const normalizedMimeType = file.type.trim().toLowerCase();
      if (!isAllowedMimeType(normalizedMimeType)) {
        rejected.push(`"${file.name}" (only JPEG, PNG, PDF allowed)`);
        continue;
      }
      if (file.size <= 0) {
        rejected.push(`"${file.name}" (file is empty)`);
        continue;
      }
      if (file.size > MAX_UPLOAD_SIZE_BYTES) {
        rejected.push(
          `"${file.name}" (${formatFileSize(file.size)} exceeds 10 MB limit)`,
        );
        continue;
      }
      accepted.push(file);
    }

    if (accepted.length > 0) {
      setQueuedFiles((prev) => [...prev, ...accepted]);
    }
    if (rejected.length > 0) {
      setFileSelectionError(`Skipped invalid files: ${rejected.join('; ')}`);
    }

    resetFileInput();
  };

  const removeQueuedFile = (index: number) => {
    setQueuedFiles((prev) => prev.filter((_, idx) => idx !== index));
  };

  const handleCreateTicket = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setFormError(null);
    setFeedbackMessage(null);

    if (!form.roomId) {
      setFormError('Please select a room for this ticket.');
      return;
    }
    if (!form.title.trim()) {
      setFormError('Title is required.');
      return;
    }
    if (form.title.trim().length > 255) {
      setFormError('Title must be 255 characters or fewer.');
      return;
    }
    if (!form.description.trim()) {
      setFormError('Description is required.');
      return;
    }

    setIsSubmitting(true);
    try {
      setSubmitStage('Creating ticket...');
      const created = await createTicket({
        roomId: form.roomId,
        title: form.title.trim(),
        description: form.description.trim(),
        priority: form.priority,
      });

      const failedUploads: string[] = [];

      for (let idx = 0; idx < queuedFiles.length; idx += 1) {
        const file = queuedFiles[idx];
        const mimeType = file.type.trim().toLowerCase() as AllowedUploadMimeType;
        setSubmitStage(
          `Uploading attachment ${idx + 1} of ${queuedFiles.length}...`,
        );

        try {
          const presigned = await presignUpload({
            ownerType: 'TICKET',
            ownerId: created.id,
            mimeType,
            sizeBytes: file.size,
            fileName: file.name || undefined,
          });
          await uploadToPresignedUrl(presigned.uploadUrl, file);
          await confirmUpload({
            ownerType: 'TICKET',
            ownerId: created.id,
            objectKey: presigned.objectKey,
            mimeType,
            sizeBytes: file.size,
          });
        } catch (uploadError) {
          failedUploads.push(
            `${file.name}: ${getErrorMessage(uploadError, 'Upload failed')}`,
          );
        }
      }

      setIsCreateModalOpen(false);
      setQueuedFiles([]);
      resetFileInput();
      await loadTickets();

      if (failedUploads.length > 0) {
        const warning = `Ticket "${created.title}" was created, but ${failedUploads.length} attachment(s) failed to upload. You can retry below. (${failedUploads.join('; ')})`;
        setFeedbackTone('warning');
        setFeedbackMessage(warning);
        setSelectedTicket(created);
        setDetailError(warning);
        setDetailNotice(null);
        setAttachmentsRefreshKey((prev) => prev + 1);
      } else {
        setFeedbackTone('success');
        setFeedbackMessage(
          queuedFiles.length > 0
            ? `Ticket "${created.title}" created with ${queuedFiles.length} attachment(s).`
            : `Ticket "${created.title}" created successfully.`,
        );
      }
    } catch (error) {
      setFormError(getErrorMessage(error, 'Failed to create ticket.'));
    } finally {
      setIsSubmitting(false);
      setSubmitStage(null);
    }
  };

  const openTicketDetail = (ticket: Ticket) => {
    setSelectedTicket(ticket);
    setDetailError(null);
    setDetailNotice(null);
    setAttachmentsRefreshKey((prev) => prev + 1);
  };

  const closeTicketDetail = () => {
    setSelectedTicket(null);
    setDetailError(null);
    setDetailNotice(null);
  };

  const handleTicketUpdated = (updated: Ticket) => {
    setTickets((prev) =>
      prev.map((item) => (item.id === updated.id ? updated : item)),
    );
    setSelectedTicket((prev) => (prev && prev.id === updated.id ? updated : prev));
    setPageError(null);
    setDetailError(null);
    setFeedbackTone('success');
    setFeedbackMessage(
      `Ticket "${updated.title}" moved to ${TICKET_STATUS_LABELS[updated.status]}.`,
    );
    setDetailNotice(
      `Status updated to ${TICKET_STATUS_LABELS[updated.status]}.`,
    );

    const matchesStatusFilter =
      !statusFilter || updated.status === statusFilter;
    if (!matchesStatusFilter) {
      void loadTickets();
    }
  };

  const handleResetFilters = () => {
    setBuildingFilter('');
    setStatusFilter('');
    setPriorityFilter('');
  };

  const hasActiveFilters = Boolean(
    (isStaff && buildingFilter) || statusFilter || priorityFilter,
  );

  if (!user) {
    return null;
  }

  return (
    <div className="mx-auto max-w-7xl space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold text-slate-900">
            {isStaff ? 'Issue Tickets' : 'My Support Tickets'}
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            {isStaff
              ? 'Review, process, and resolve room maintenance tickets across your buildings.'
              : 'Report maintenance issues for your room, attach photos, and confirm when resolved.'}
          </p>
        </div>

        <button
          type="button"
          onClick={openCreateModal}
          disabled={rooms.length === 0}
          className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white shadow-sm transition hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-60"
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
          <span>New Ticket</span>
        </button>
      </div>

      {!isStaff && rooms.length === 0 && !pageError && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
          You do not currently have an active leased room, so new tickets cannot
          be submitted yet.
        </div>
      )}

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
          className={`flex items-start justify-between gap-3 rounded-xl border px-4 py-3 text-sm ${
            feedbackTone === 'warning'
              ? 'border-amber-200 bg-amber-50 text-amber-800'
              : 'border-emerald-200 bg-emerald-50 text-emerald-700'
          }`}
        >
          <span>{feedbackMessage}</span>
          <button
            type="button"
            onClick={() => setFeedbackMessage(null)}
            className="shrink-0 text-xs font-medium underline"
          >
            Dismiss
          </button>
        </div>
      )}

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
            Total Tickets
          </p>
          <p className="mt-1 text-2xl font-semibold text-slate-900">
            {statusCounts.total}
          </p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <p className="text-xs font-medium uppercase tracking-wide text-amber-600">
            Open
          </p>
          <p className="mt-1 text-2xl font-semibold text-slate-900">
            {statusCounts.OPEN}
          </p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <p className="text-xs font-medium uppercase tracking-wide text-sky-600">
            In Progress
          </p>
          <p className="mt-1 text-2xl font-semibold text-slate-900">
            {statusCounts.IN_PROGRESS}
          </p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <p className="text-xs font-medium uppercase tracking-wide text-emerald-600">
            Resolved / Closed
          </p>
          <p className="mt-1 text-2xl font-semibold text-slate-900">
            {statusCounts.RESOLVED + statusCounts.CLOSED}
          </p>
        </div>
      </div>

      <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
        <div className="flex flex-wrap items-end gap-3">
          {isStaff && (
            <div className="w-full sm:w-56">
              <label
                htmlFor="tickets-building-filter"
                className="mb-1 block text-xs font-medium text-slate-600"
              >
                Building
              </label>
              <select
                id="tickets-building-filter"
                value={buildingFilter}
                onChange={(event) => setBuildingFilter(event.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-800 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
              >
                <option value="">All buildings</option>
                {buildings.map((building) => (
                  <option key={building.id} value={building.id}>
                    {building.name}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div className="w-full sm:w-44">
            <label
              htmlFor="tickets-status-filter"
              className="mb-1 block text-xs font-medium text-slate-600"
            >
              Status
            </label>
            <select
              id="tickets-status-filter"
              value={statusFilter}
              onChange={(event) =>
                setStatusFilter(event.target.value as TicketStatus | '')
              }
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-800 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
            >
              <option value="">All statuses</option>
              {TICKET_STATUS_OPTIONS.map((status) => (
                <option key={status} value={status}>
                  {TICKET_STATUS_LABELS[status]}
                </option>
              ))}
            </select>
          </div>

          <div className="w-full sm:w-40">
            <label
              htmlFor="tickets-priority-filter"
              className="mb-1 block text-xs font-medium text-slate-600"
            >
              Priority
            </label>
            <select
              id="tickets-priority-filter"
              value={priorityFilter}
              onChange={(event) =>
                setPriorityFilter(event.target.value as TicketPriority | '')
              }
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-800 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
            >
              <option value="">All priorities</option>
              {TICKET_PRIORITY_OPTIONS.map((priority) => (
                <option key={priority} value={priority}>
                  {priority}
                </option>
              ))}
            </select>
          </div>

          {hasActiveFilters && (
            <button
              type="button"
              onClick={handleResetFilters}
              className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-700 transition hover:bg-slate-50"
            >
              Clear filters
            </button>
          )}
        </div>
      </div>

      <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
        {isLoading ? (
          <div className="flex items-center justify-center gap-2 py-16 text-sm text-slate-500">
            <span className="h-5 w-5 animate-spin rounded-full border-2 border-indigo-600 border-t-transparent" />
            <span>Loading tickets...</span>
          </div>
        ) : tickets.length === 0 ? (
          <div className="px-6 py-16 text-center">
            <p className="text-sm font-medium text-slate-700">
              No tickets found.
            </p>
            <p className="mt-1 text-xs text-slate-500">
              {hasActiveFilters
                ? 'Try clearing or adjusting your filters.'
                : 'Create a new ticket to report a room maintenance issue.'}
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-200 text-left text-sm">
              <thead className="bg-slate-50 text-xs font-semibold uppercase tracking-wider text-slate-500">
                <tr>
                  <th className="px-4 py-3">Ticket</th>
                  <th className="px-4 py-3">Room</th>
                  <th className="px-4 py-3">Priority</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3">Creator / Assignee</th>
                  <th className="px-4 py-3">Updated</th>
                  <th className="px-4 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 bg-white">
                {tickets.map((ticket) => {
                  const buildingName = isStaff
                    ? buildingMap.get(ticket.room.buildingId)?.name
                    : undefined;

                  return (
                    <tr key={ticket.id} className="hover:bg-slate-50/70">
                      <td className="max-w-xs px-4 py-3 align-top">
                        <button
                          type="button"
                          onClick={() => openTicketDetail(ticket)}
                          className="text-left font-medium text-slate-900 hover:text-indigo-700"
                        >
                          {ticket.title}
                        </button>
                        <p className="mt-0.5 line-clamp-2 text-xs text-slate-500">
                          {ticket.description}
                        </p>
                      </td>
                      <td className="whitespace-nowrap px-4 py-3 align-top">
                        <p className="font-medium text-slate-900">
                          {ticket.room.code}
                        </p>
                        <p className="text-xs text-slate-500">
                          {buildingName
                            ? `${buildingName} · Floor ${ticket.room.floor}`
                            : `Floor ${ticket.room.floor}`}
                        </p>
                      </td>
                      <td className="whitespace-nowrap px-4 py-3 align-top">
                        <span
                          className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-medium ring-1 ring-inset ${TICKET_PRIORITY_BADGE_CLASSES[ticket.priority]}`}
                        >
                          {ticket.priority}
                        </span>
                      </td>
                      <td className="whitespace-nowrap px-4 py-3 align-top">
                        <span
                          className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-medium ring-1 ring-inset ${TICKET_STATUS_BADGE_CLASSES[ticket.status]}`}
                        >
                          {TICKET_STATUS_LABELS[ticket.status]}
                        </span>
                      </td>
                      <td className="px-4 py-3 align-top text-xs">
                        <p className="text-slate-800">
                          <span className="text-slate-500">By:</span>{' '}
                          {ticket.creator.fullName}
                        </p>
                        <p className="mt-0.5 text-slate-600">
                          <span className="text-slate-500">Assigned:</span>{' '}
                          {ticket.assignee ? ticket.assignee.fullName : 'Unassigned'}
                        </p>
                      </td>
                      <td className="whitespace-nowrap px-4 py-3 align-top text-xs text-slate-600">
                        {formatDateTime(ticket.updatedAt)}
                      </td>
                      <td className="px-4 py-3 align-top text-right">
                        <div className="flex flex-wrap items-center justify-end gap-1.5">
                          <TicketStatusActions
                            ticket={ticket}
                            user={user}
                            compact
                            onUpdated={handleTicketUpdated}
                            onError={(message) => setPageError(message)}
                          />
                          <button
                            type="button"
                            onClick={() => openTicketDetail(ticket)}
                            className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 transition hover:bg-slate-50 hover:text-slate-900"
                          >
                            Details
                          </button>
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
        isOpen={isCreateModalOpen}
        title="Create Issue Ticket"
        subtitle="Describe the problem clearly and optionally attach photos or PDF documents."
        maxWidthClass="max-w-xl"
        onClose={closeCreateModal}
      >
        <form onSubmit={(e) => void handleCreateTicket(e)} className="space-y-4">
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
              htmlFor="ticket-room"
              className="mb-1 block text-sm font-medium text-slate-700"
            >
              Room <span className="text-rose-600">*</span>
            </label>
            <select
              id="ticket-room"
              required
              value={form.roomId}
              disabled={isSubmitting || rooms.length === 0}
              onChange={(event) =>
                setForm((prev) => ({ ...prev, roomId: event.target.value }))
              }
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 disabled:bg-slate-100"
            >
              <option value="">Select a room</option>
              {rooms.map((room) => {
                const buildingName = isStaff
                  ? buildingMap.get(room.buildingId)?.name
                  : undefined;
                return (
                  <option key={room.id} value={room.id}>
                    {buildingName
                      ? `${room.code} — ${buildingName} (Floor ${room.floor})`
                      : `${room.code} (Floor ${room.floor})`}
                  </option>
                );
              })}
            </select>
          </div>

          <div className="grid gap-4 sm:grid-cols-3">
            <div className="sm:col-span-2">
              <label
                htmlFor="ticket-title"
                className="mb-1 block text-sm font-medium text-slate-700"
              >
                Title <span className="text-rose-600">*</span>
              </label>
              <input
                id="ticket-title"
                type="text"
                required
                maxLength={255}
                disabled={isSubmitting}
                placeholder="e.g. Air conditioner leaking water"
                value={form.title}
                onChange={(event) =>
                  setForm((prev) => ({ ...prev, title: event.target.value }))
                }
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 disabled:bg-slate-100"
              />
            </div>

            <div>
              <label
                htmlFor="ticket-priority"
                className="mb-1 block text-sm font-medium text-slate-700"
              >
                Priority
              </label>
              <select
                id="ticket-priority"
                disabled={isSubmitting}
                value={form.priority}
                onChange={(event) =>
                  setForm((prev) => ({
                    ...prev,
                    priority: event.target.value as TicketPriority,
                  }))
                }
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 disabled:bg-slate-100"
              >
                {TICKET_PRIORITY_OPTIONS.map((priority) => (
                  <option key={priority} value={priority}>
                    {priority}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <label
              htmlFor="ticket-description"
              className="mb-1 block text-sm font-medium text-slate-700"
            >
              Description <span className="text-rose-600">*</span>
            </label>
            <textarea
              id="ticket-description"
              rows={4}
              required
              disabled={isSubmitting}
              placeholder="Provide details such as location, severity, and when the issue started."
              value={form.description}
              onChange={(event) =>
                setForm((prev) => ({
                  ...prev,
                  description: event.target.value,
                }))
              }
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 disabled:bg-slate-100"
            />
          </div>

          <div className="rounded-lg border border-slate-200 bg-slate-50 p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <label
                  htmlFor={attachmentInputId}
                  className="block text-sm font-medium text-slate-700"
                >
                  Issue Photos / Attachments (optional)
                </label>
                <p className="text-xs text-slate-500">
                  JPEG, PNG, or PDF up to 10 MB each. Uploaded directly to MinIO
                  after creating the ticket.
                </p>
              </div>

              <label
                htmlFor={attachmentInputId}
                className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition ${
                  isSubmitting
                    ? 'cursor-not-allowed border-slate-200 bg-slate-100 text-slate-400'
                    : 'cursor-pointer border-indigo-200 bg-white text-indigo-700 hover:bg-indigo-50'
                }`}
              >
                <span>Add files</span>
              </label>

              <input
                ref={attachmentInputRef}
                id={attachmentInputId}
                type="file"
                multiple
                disabled={isSubmitting}
                accept={ALLOWED_UPLOAD_MIME_TYPES.join(',')}
                onChange={handleQueueFilesChange}
                className="sr-only"
              />
            </div>

            {fileSelectionError && (
              <div
                role="alert"
                className="mt-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700"
              >
                {fileSelectionError}
              </div>
            )}

            {queuedFiles.length > 0 && (
              <ul className="mt-3 divide-y divide-slate-200 rounded-lg border border-slate-200 bg-white">
                {queuedFiles.map((file, index) => (
                  <li
                    key={`${file.name}-${file.size}-${index}`}
                    className="flex items-center justify-between gap-2 px-3 py-2 text-xs"
                  >
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-medium text-slate-800">
                        {file.name}
                      </p>
                      <p className="text-slate-500">
                        {formatFileSize(file.size)} · {file.type}
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={isSubmitting}
                      onClick={() => removeQueuedFile(index)}
                      className="rounded px-2 py-1 text-rose-600 hover:bg-rose-50 disabled:opacity-50"
                    >
                      Remove
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="flex items-center justify-end gap-2 border-t border-slate-200 pt-4">
            <button
              type="button"
              onClick={closeCreateModal}
              disabled={isSubmitting}
              className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 transition hover:bg-slate-50 disabled:opacity-60"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isSubmitting || rooms.length === 0}
              className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white transition hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {isSubmitting && (
                <span className="h-4 w-4 animate-spin rounded-full border-2 border-white border-t-transparent" />
              )}
              <span>{isSubmitting ? submitStage ?? 'Submitting...' : 'Create Ticket'}</span>
            </button>
          </div>
        </form>
      </Modal>

      <Modal
        isOpen={selectedTicket !== null}
        title={selectedTicket?.title ?? 'Ticket Details'}
        subtitle={
          selectedTicket
            ? `Room ${selectedTicket.room.code} · Updated ${formatDateTime(selectedTicket.updatedAt)}`
            : undefined
        }
        maxWidthClass="max-w-2xl"
        onClose={closeTicketDetail}
      >
        {selectedTicket && (
          <div className="space-y-5">
            {detailError && (
              <div
                role="alert"
                className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700"
              >
                {detailError}
              </div>
            )}

            {detailNotice && (
              <div
                role="status"
                className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-700"
              >
                {detailNotice}
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2">
              <span
                className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-medium ring-1 ring-inset ${TICKET_STATUS_BADGE_CLASSES[selectedTicket.status]}`}
              >
                {TICKET_STATUS_LABELS[selectedTicket.status]}
              </span>
              <span
                className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-medium ring-1 ring-inset ${TICKET_PRIORITY_BADGE_CLASSES[selectedTicket.priority]}`}
              >
                Priority: {selectedTicket.priority}
              </span>
            </div>

            <div className="rounded-lg border border-slate-200 bg-slate-50 p-4">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                Description
              </h3>
              <p className="mt-1.5 whitespace-pre-wrap text-sm text-slate-800">
                {selectedTicket.description}
              </p>
            </div>

            <dl className="grid gap-3 rounded-lg border border-slate-200 p-4 text-sm sm:grid-cols-2">
              <div>
                <dt className="text-xs font-medium text-slate-500">Room</dt>
                <dd className="mt-0.5 font-medium text-slate-900">
                  {selectedTicket.room.code}
                  {isStaff && buildingMap.get(selectedTicket.room.buildingId)
                    ? ` · ${buildingMap.get(selectedTicket.room.buildingId)?.name}`
                    : ''}{' '}
                  (Floor {selectedTicket.room.floor})
                </dd>
              </div>
              <div>
                <dt className="text-xs font-medium text-slate-500">Creator</dt>
                <dd className="mt-0.5 text-slate-900">
                  {selectedTicket.creator.fullName}
                  <span className="ml-1 text-xs text-slate-500">
                    ({selectedTicket.creator.email})
                  </span>
                </dd>
              </div>
              <div>
                <dt className="text-xs font-medium text-slate-500">Assignee</dt>
                <dd className="mt-0.5 text-slate-900">
                  {selectedTicket.assignee
                    ? `${selectedTicket.assignee.fullName} (${selectedTicket.assignee.email})`
                    : 'Unassigned'}
                </dd>
              </div>
              <div>
                <dt className="text-xs font-medium text-slate-500">Created At</dt>
                <dd className="mt-0.5 text-slate-900">
                  {formatDateTime(selectedTicket.createdAt)}
                </dd>
              </div>
            </dl>

            <div className="space-y-2 border-t border-slate-200 pt-4">
              <h3 className="text-sm font-semibold text-slate-900">
                Workflow Actions
              </h3>
              <TicketStatusActions
                ticket={selectedTicket}
                user={user}
                onUpdated={handleTicketUpdated}
                onError={(message) => {
                  setDetailNotice(null);
                  setDetailError(message);
                }}
              />
            </div>

            <div className="space-y-3 border-t border-slate-200 pt-4">
              <h3 className="text-sm font-semibold text-slate-900">
                Issue Attachments
              </h3>
              <PresignedFileUpload
                ownerType="TICKET"
                ownerId={selectedTicket.id}
                label="Upload issue photo or document"
                description="JPG, PNG, or PDF (max 10 MB). Stored securely via MinIO presigned URLs."
                onUploaded={() => {
                  setAttachmentsRefreshKey((prev) => prev + 1);
                  setDetailError(null);
                }}
              />
              <AttachmentList
                ownerType="TICKET"
                ownerId={selectedTicket.id}
                refreshKey={attachmentsRefreshKey}
                emptyMessage="No issue photos or documents attached yet."
              />
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
