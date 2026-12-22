import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { ProtectedRoute } from './components/auth/ProtectedRoute';
import { AppLayout } from './components/layout/AppLayout';
import { getDefaultRouteForRole } from './config/navigation';
import { AuthProvider, useAuth } from './contexts/AuthContext';
import { LoginPage } from './pages/LoginPage';
import { PlaceholderPage } from './pages/PlaceholderPage';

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
                <Route
                  path="/dashboard"
                  element={
                    <PlaceholderPage
                      title="Dashboard"
                      description="Revenue summary by invoice status and room occupancy metrics across managed buildings."
                      plannedTask="P4-T4"
                    />
                  }
                />
                <Route
                  path="/buildings"
                  element={
                    <PlaceholderPage
                      title="Buildings"
                      description="Manage buildings, electricity and water unit prices, and manager assignments."
                      plannedTask="P4-T3"
                    />
                  }
                />
                <Route
                  path="/rooms"
                  element={
                    <PlaceholderPage
                      title="Rooms"
                      description="Create, update, and filter rental rooms across buildings by occupancy status."
                      plannedTask="P4-T3"
                    />
                  }
                />
                <Route
                  path="/contracts"
                  element={
                    <PlaceholderPage
                      title="Contracts"
                      description="Create and terminate lease contracts and manage contract and ID card attachments."
                      plannedTask="P4-T3"
                    />
                  }
                />
                <Route
                  path="/users"
                  element={
                    <PlaceholderPage
                      title="Users"
                      description="Manage manager and tenant accounts and configure Telegram notification chat IDs."
                      plannedTask="P4-T3"
                    />
                  }
                />
                <Route
                  path="/meter-readings"
                  element={
                    <PlaceholderPage
                      title="Meter Readings"
                      description="Record and inspect monthly electricity and water meter readings for each room."
                      plannedTask="P4-T4"
                    />
                  }
                />
                <Route
                  path="/invoices"
                  element={
                    <PlaceholderPage
                      title="Invoices"
                      description="Review invoice breakdowns, run manual billing, mark invoices paid, and view payment proofs."
                      plannedTask="P4-T4"
                    />
                  }
                />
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
