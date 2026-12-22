import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { listContracts } from '../../api/contracts.api';
import { listRooms } from '../../api/rooms.api';
import { AttachmentList } from '../../components/files/AttachmentList';
import { PresignedFileUpload } from '../../components/files/PresignedFileUpload';
import { useAuth } from '../../contexts/AuthContext';
import type {
  Contract,
  ContractStatus,
  Room,
  RoomStatus,
} from '../../types/models';
import {
  formatCurrencyVnd,
  formatDate,
  formatNumber,
  getErrorMessage,
} from '../../utils/format';

const ROOM_STATUS_BADGE_CLASSES: Record<RoomStatus, string> = {
  VACANT: 'bg-emerald-50 text-emerald-700 ring-emerald-600/20',
  OCCUPIED: 'bg-sky-50 text-sky-700 ring-sky-600/20',
  MAINTENANCE: 'bg-amber-50 text-amber-700 ring-amber-600/20',
};

const CONTRACT_STATUS_BADGE_CLASSES: Record<ContractStatus, string> = {
  ACTIVE: 'bg-emerald-50 text-emerald-700 ring-emerald-600/20',
  TERMINATED: 'bg-rose-50 text-rose-700 ring-rose-600/20',
  EXPIRED: 'bg-slate-100 text-slate-600 ring-slate-500/20',
};

export function TenantOverviewPage() {
  const { user } = useAuth();
  const [rooms, setRooms] = useState<Room[]>([]);
  const [contracts, setContracts] = useState<Contract[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [pageError, setPageError] = useState<string | null>(null);
  const [idCardRefreshKey, setIdCardRefreshKey] = useState(0);

  useEffect(() => {
    if (!user) {
      return;
    }

    let isCancelled = false;

    async function loadOverview() {
      setIsLoading(true);
      setPageError(null);
      try {
        const [roomsData, contractsData] = await Promise.all([
          listRooms(),
          listContracts(),
        ]);
        if (!isCancelled) {
          setRooms(roomsData);
          setContracts(contractsData);
        }
      } catch (error) {
        if (!isCancelled) {
          setPageError(
            getErrorMessage(error, 'Failed to load your tenant overview.'),
          );
        }
      } finally {
        if (!isCancelled) {
          setIsLoading(false);
        }
      }
    }

    void loadOverview();
    return () => {
      isCancelled = true;
    };
  }, [user]);

  const activeContracts = useMemo(
    () => contracts.filter((contract) => contract.status === 'ACTIVE'),
    [contracts],
  );

  const pastContracts = useMemo(
    () => contracts.filter((contract) => contract.status !== 'ACTIVE'),
    [contracts],
  );

  const primaryContract = activeContracts[0] ?? null;

  const primaryRoom = useMemo(() => {
    if (primaryContract) {
      return rooms.find((room) => room.id === primaryContract.roomId) ?? rooms[0] ?? null;
    }
    return rooms[0] ?? null;
  }, [primaryContract, rooms]);

  if (!user) {
    return null;
  }

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold text-slate-900">
            Welcome back, {user.fullName}
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            View your leased room, lease contract, and personal documents in one
            place.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Link
            to="/tenant/invoices"
            className="rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 transition hover:bg-slate-50"
          >
            My Invoices
          </Link>
          <Link
            to="/tickets"
            className="rounded-lg bg-indigo-600 px-3.5 py-2 text-sm font-medium text-white shadow-sm transition hover:bg-indigo-700"
          >
            Support Tickets
          </Link>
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

      <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-3">
          <h2 className="text-base font-semibold text-slate-900">
            Profile Summary
          </h2>
          <span
            className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-medium ring-1 ring-inset ${
              user.telegramChatId
                ? 'bg-emerald-50 text-emerald-700 ring-emerald-600/20'
                : 'bg-slate-100 text-slate-600 ring-slate-500/20'
            }`}
          >
            {user.telegramChatId ? 'Telegram Linked' : 'Telegram Not Linked'}
          </span>
        </div>

        <dl className="mt-4 grid gap-4 text-sm sm:grid-cols-2 lg:grid-cols-4">
          <div>
            <dt className="text-xs font-medium text-slate-500">Full Name</dt>
            <dd className="mt-1 font-medium text-slate-900">{user.fullName}</dd>
          </div>
          <div>
            <dt className="text-xs font-medium text-slate-500">Email</dt>
            <dd className="mt-1 break-all text-slate-900">{user.email}</dd>
          </div>
          <div>
            <dt className="text-xs font-medium text-slate-500">Phone</dt>
            <dd className="mt-1 text-slate-900">{user.phone || '—'}</dd>
          </div>
          <div>
            <dt className="text-xs font-medium text-slate-500">
              Telegram Chat ID
            </dt>
            <dd className="mt-1 text-slate-900">
              {user.telegramChatId || 'Not configured'}
            </dd>
          </div>
        </dl>
      </section>

      {isLoading ? (
        <div className="flex items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white py-16 text-sm text-slate-500 shadow-sm">
          <span className="h-5 w-5 animate-spin rounded-full border-2 border-indigo-600 border-t-transparent" />
          <span>Loading your room and contract details...</span>
        </div>
      ) : (
        <div className="grid gap-6 lg:grid-cols-2">
          <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
            <div className="flex items-center justify-between gap-3 border-b border-slate-100 pb-3">
              <h2 className="text-base font-semibold text-slate-900">
                Current Leased Room
              </h2>
              {primaryRoom && (
                <span
                  className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-medium ring-1 ring-inset ${ROOM_STATUS_BADGE_CLASSES[primaryRoom.status]}`}
                >
                  {primaryRoom.status}
                </span>
              )}
            </div>

            {primaryRoom ? (
              <dl className="mt-4 grid gap-4 text-sm sm:grid-cols-2">
                <div>
                  <dt className="text-xs font-medium text-slate-500">
                    Room Code
                  </dt>
                  <dd className="mt-1 text-lg font-semibold text-slate-900">
                    {primaryRoom.code}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs font-medium text-slate-500">Floor</dt>
                  <dd className="mt-1 font-medium text-slate-900">
                    Floor {primaryRoom.floor}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs font-medium text-slate-500">Area</dt>
                  <dd className="mt-1 font-medium text-slate-900">
                    {formatNumber(primaryRoom.areaSqm)} m²
                  </dd>
                </div>
                <div>
                  <dt className="text-xs font-medium text-slate-500">
                    Base Rent
                  </dt>
                  <dd className="mt-1 font-medium text-slate-900">
                    {formatCurrencyVnd(primaryRoom.baseRent)}
                  </dd>
                </div>
              </dl>
            ) : (
              <div className="mt-4 rounded-lg border border-dashed border-slate-300 bg-slate-50 px-4 py-8 text-center">
                <p className="text-sm font-medium text-slate-700">
                  No active leased room found.
                </p>
                <p className="mt-1 text-xs text-slate-500">
                  Once a manager activates your lease contract, your room
                  details will appear here.
                </p>
              </div>
            )}
          </section>

          <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
            <div className="flex items-center justify-between gap-3 border-b border-slate-100 pb-3">
              <h2 className="text-base font-semibold text-slate-900">
                Lease Contract
              </h2>
              {primaryContract && (
                <span
                  className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-medium ring-1 ring-inset ${CONTRACT_STATUS_BADGE_CLASSES[primaryContract.status]}`}
                >
                  {primaryContract.status}
                </span>
              )}
            </div>

            {primaryContract ? (
              <dl className="mt-4 grid gap-4 text-sm sm:grid-cols-2">
                <div>
                  <dt className="text-xs font-medium text-slate-500">
                    Start Date
                  </dt>
                  <dd className="mt-1 font-medium text-slate-900">
                    {formatDate(primaryContract.startDate)}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs font-medium text-slate-500">
                    End Date
                  </dt>
                  <dd className="mt-1 font-medium text-slate-900">
                    {formatDate(primaryContract.endDate)}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs font-medium text-slate-500">
                    Monthly Rent
                  </dt>
                  <dd className="mt-1 font-semibold text-slate-900">
                    {formatCurrencyVnd(primaryContract.monthlyRent)}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs font-medium text-slate-500">
                    Deposit Amount
                  </dt>
                  <dd className="mt-1 font-medium text-slate-900">
                    {formatCurrencyVnd(primaryContract.depositAmount)}
                  </dd>
                </div>
              </dl>
            ) : (
              <div className="mt-4 rounded-lg border border-dashed border-slate-300 bg-slate-50 px-4 py-8 text-center">
                <p className="text-sm font-medium text-slate-700">
                  No active lease contract.
                </p>
                <p className="mt-1 text-xs text-slate-500">
                  Please contact your building manager if you believe this is an
                  error.
                </p>
              </div>
            )}
          </section>
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-2">
        <section className="space-y-4 rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
          <div className="border-b border-slate-100 pb-3">
            <h2 className="text-base font-semibold text-slate-900">
              ID Card (CCCD) Documents
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">
              Upload front/back scans of your ID card. Files are stored securely
              via MinIO presigned URLs.
            </p>
          </div>

          <PresignedFileUpload
            ownerType="USER_ID_CARD"
            ownerId={user.id}
            label="Upload ID card scan"
            description="Allowed formats: JPG, PNG, PDF (max 10 MB)."
            onUploaded={() => setIdCardRefreshKey((prev) => prev + 1)}
          />

          <AttachmentList
            ownerType="USER_ID_CARD"
            ownerId={user.id}
            refreshKey={idCardRefreshKey}
            emptyMessage="No ID card documents uploaded yet."
          />
        </section>

        <section className="space-y-4 rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
          <div className="border-b border-slate-100 pb-3">
            <h2 className="text-base font-semibold text-slate-900">
              Contract Documents
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">
              Download copies of your signed lease contract uploaded by property
              management (read-only).
            </p>
          </div>

          {primaryContract ? (
            <AttachmentList
              ownerType="CONTRACT"
              ownerId={primaryContract.id}
              emptyMessage="No contract documents have been uploaded by management yet."
            />
          ) : (
            <div className="rounded-lg border border-dashed border-slate-300 bg-slate-50 px-4 py-6 text-center text-xs text-slate-500">
              Contract documents will appear here once you have an active lease
              contract.
            </div>
          )}
        </section>
      </div>

      {!isLoading && pastContracts.length > 0 && (
        <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
          <h2 className="text-base font-semibold text-slate-900">
            Previous Contracts
          </h2>
          <div className="mt-3 overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-200 text-left text-sm">
              <thead className="bg-slate-50 text-xs font-semibold uppercase tracking-wider text-slate-500">
                <tr>
                  <th className="px-4 py-2.5">Room</th>
                  <th className="px-4 py-2.5">Term</th>
                  <th className="px-4 py-2.5">Monthly Rent</th>
                  <th className="px-4 py-2.5">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {pastContracts.map((contract) => (
                  <tr key={contract.id}>
                    <td className="px-4 py-2.5 font-medium text-slate-900">
                      {contract.room.code}
                    </td>
                    <td className="px-4 py-2.5 text-slate-600">
                      {formatDate(contract.startDate)} –{' '}
                      {formatDate(contract.endDate)}
                    </td>
                    <td className="px-4 py-2.5 text-slate-900">
                      {formatCurrencyVnd(contract.monthlyRent)}
                    </td>
                    <td className="px-4 py-2.5">
                      <span
                        className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-medium ring-1 ring-inset ${CONTRACT_STATUS_BADGE_CLASSES[contract.status]}`}
                      >
                        {contract.status}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}
