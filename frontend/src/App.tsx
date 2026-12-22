import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { ProtectedRoute } from './components/auth/ProtectedRoute';
import { AppLayout } from './components/layout/AppLayout';
import { getDefaultRouteForRole } from './config/navigation';
import { AuthProvider, useAuth } from './contexts/AuthContext';
import { BuildingsPage } from './pages/BuildingsPage';
import { ContractsPage } from './pages/ContractsPage';
import { DashboardPage } from './pages/DashboardPage';
import { InvoicesPage } from './pages/InvoicesPage';
import { LoginPage } from './pages/LoginPage';
import { MeterReadingsPage } from './pages/MeterReadingsPage';
import { PlaceholderPage } from './pages/PlaceholderPage';
import { RoomsPage } from './pages/RoomsPage';
import { UsersPage } from './pages/UsersPage';

function RoleHomeRedirect() {
  const { user, isAuthenticated, isLoading } = useAuth();

  if (isLoading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50">
        <div className="h-8 w-8 animate-spin rounded-full border-4 border-indigo-600 border-t-transparent" />
      </div>
    );
  }

  if (!isAuthenticated || !user) {
    return <Navigate to="/login" replace />;
  }

  return <Navigate to={getDefaultRouteForRole(user.role)} replace />;
}

export function App() {
  return (
    <BrowserRouter>
      <AuthProvider>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route path="/" element={<RoleHomeRedirect />} />

          <Route element={<ProtectedRoute />}>
            <Route element={<AppLayout />}>
              <Route element={<ProtectedRoute allowedRoles={['OWNER', 'MANAGER']} />}>
                <Route path="/dashboard" element={<DashboardPage />} />
                <Route path="/buildings" element={<BuildingsPage />} />
                <Route path="/rooms" element={<RoomsPage />} />
                <Route path="/contracts" element={<ContractsPage />} />
                <Route path="/users" element={<UsersPage />} />
                <Route path="/meter-readings" element={<MeterReadingsPage />} />
                <Route path="/invoices" element={<InvoicesPage />} />
              </Route>

              <Route element={<ProtectedRoute allowedRoles={['TENANT']} />}>
                <Route
                  path="/tenant/overview"
                  element={
                    <PlaceholderPage
                      title="Tenant Overview"
                      description="View your leased room and active contract, and manage your ID card and contract files."
                      plannedTask="P4-T5"
                    />
                  }
                />
                <Route
                  path="/tenant/invoices"
                  element={
                    <PlaceholderPage
                      title="My Invoices"
                      description="Check your monthly meter readings, review invoices, and upload payment proof documents."
                      plannedTask="P4-T5"
                    />
                  }
                />
              </Route>

              <Route
                element={
                  <ProtectedRoute allowedRoles={['OWNER', 'MANAGER', 'TENANT']} />
                }
              >
                <Route
                  path="/tickets"
                  element={
                    <PlaceholderPage
                      title="Tickets"
                      description="Track and manage room issue tickets with attachments and role-aware workflow transitions."
                      plannedTask="P4-T5"
                    />
                  }
                />
              </Route>
            </Route>
          </Route>

          <Route path="*" element={<RoleHomeRedirect />} />
        </Routes>
      </AuthProvider>
    </BrowserRouter>
  );
}

export default App;
