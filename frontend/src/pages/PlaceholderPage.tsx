import { ROLE_BADGE_CLASSES, ROLE_LABELS } from '../config/navigation';
import { useAuth } from '../contexts/AuthContext';

interface PlaceholderPageProps {
  title: string;
  description: string;
  plannedTask: string;
}

export function PlaceholderPage({
  title,
  description,
  plannedTask,
}: PlaceholderPageProps) {
  const { user } = useAuth();

  return (
    <div className="mx-auto max-w-4xl">
      <div className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm sm:p-8">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <span className="inline-flex items-center rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-medium text-slate-700">
              Upcoming · {plannedTask}
            </span>
            <h1 className="mt-2 text-2xl font-semibold text-slate-900">
              {title}
            </h1>
          </div>

          {user && (
            <span
              className={`rounded-full px-3 py-1 text-xs font-medium ring-1 ring-inset ${ROLE_BADGE_CLASSES[user.role]}`}
            >
              Signed in as {ROLE_LABELS[user.role]}
            </span>
          )}
        </div>

        <p className="mt-3 text-sm text-slate-600">{description}</p>

        <div className="mt-6 rounded-lg border border-dashed border-slate-300 bg-slate-50 px-4 py-6 text-center text-sm text-slate-500">
          This route is wired with JWT authentication and role-based access
          control. Full UI controls will be implemented in {plannedTask}.
        </div>
      </div>
    </div>
  );
}
