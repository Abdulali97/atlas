import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import './styles.css';
import { StoreProvider, useStore } from './store';
import { Loading } from './components';
import { LoginPage } from './pages/Login';
import { OverviewPage } from './pages/Overview';
import { IncidentsPage } from './pages/Incidents';
import { IncidentDetailPage } from './pages/IncidentDetail';
import { WorkOrdersPage } from './pages/WorkOrders';
import { WorkOrderDetailPage } from './pages/WorkOrderDetail';
import { SchedulePage } from './pages/Schedule';
import { AssetsPage } from './pages/Assets';
import { InventoryPage } from './pages/Inventory';
import { MovementsPage } from './pages/Movements';
import { SlaPage } from './pages/Sla';
import { AuditPage } from './pages/Audit';
import { AdminPage } from './pages/Admin';

function RequireAuth({ children }: { children: React.ReactNode }) {
  const { session, booting } = useStore();
  const location = useLocation();
  if (booting) return <Loading label="Starting ATLAS" />;
  if (!session) return <Navigate to="/login" replace state={{ from: location.pathname }} />;
  return <>{children}</>;
}

function LoginGate() {
  const { session, booting } = useStore();
  if (booting) return <Loading label="Starting ATLAS" />;
  if (session) return <Navigate to="/" replace />;
  return <LoginPage />;
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <StoreProvider>
      <BrowserRouter>
        <Routes>
          <Route path="/login" element={<LoginGate />} />
          <Route path="/" element={<RequireAuth><OverviewPage /></RequireAuth>} />
          <Route path="/incidents" element={<RequireAuth><IncidentsPage /></RequireAuth>} />
          <Route path="/incidents/:id" element={<RequireAuth><IncidentDetailPage /></RequireAuth>} />
          <Route path="/workorders" element={<RequireAuth><WorkOrdersPage /></RequireAuth>} />
          <Route path="/workorders/:id" element={<RequireAuth><WorkOrderDetailPage /></RequireAuth>} />
          <Route path="/schedule" element={<RequireAuth><SchedulePage /></RequireAuth>} />
          <Route path="/assets" element={<RequireAuth><AssetsPage /></RequireAuth>} />
          <Route path="/assets/:id" element={<RequireAuth><AssetsPage /></RequireAuth>} />
          <Route path="/inventory" element={<RequireAuth><InventoryPage /></RequireAuth>} />
          <Route path="/inventory/movements" element={<RequireAuth><MovementsPage /></RequireAuth>} />
          <Route path="/sla" element={<RequireAuth><SlaPage /></RequireAuth>} />
          <Route path="/audit" element={<RequireAuth><AuditPage /></RequireAuth>} />
          <Route path="/admin" element={<RequireAuth><AdminPage /></RequireAuth>} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </BrowserRouter>
    </StoreProvider>
  </StrictMode>,
);