import { Suspense, lazy } from 'react';
import { HashRouter, Navigate, Route, Routes } from 'react-router-dom';
import { PageSkeleton, ShellBootSkeleton } from './components/Skeleton';
import { AppProvider, useApp } from './context/AppContext';
import { AppShell } from './layout/AppShell';
import { LoginPage } from './pages/LoginPage';

const DashboardPage = lazy(() => import('./pages/DashboardPage'));
const OrdersPage = lazy(() => import('./pages/OrdersPage'));
const ImportPage = lazy(() => import('./pages/ImportPage'));
const ScanPage = lazy(() => import('./pages/ScanPage'));
const VoiceOrderPage = lazy(() => import('./pages/VoiceOrderPage'));
const NewOrderPage = lazy(() => import('./pages/NewOrderPage'));
const MenuPage = lazy(() => import('./pages/MenuPage'));
const PorkPage = lazy(() => import('./pages/PorkPage'));
const CutsPage = lazy(() => import('./pages/CutsPage'));
const CatalogPage = lazy(() => import('./pages/CatalogPage'));
const PickingPage = lazy(() => import('./pages/FulfilPages').then((m) => ({ default: m.PickingPage })));
const ShippingPage = lazy(() => import('./pages/FulfilPages').then((m) => ({ default: m.ShippingPage })));
const DemandPage = lazy(() => import('./pages/FulfilPages').then((m) => ({ default: m.DemandPage })));
const ServicePage = lazy(() => import('./pages/FulfilPages').then((m) => ({ default: m.ServicePage })));
const TrackingPage = lazy(() => import('./pages/FulfilPages').then((m) => ({ default: m.TrackingPage })));
const MemoPage = lazy(() => import('./pages/OpsPages').then((m) => ({ default: m.MemoPage })));
const UnloadingPage = lazy(() => import('./pages/OpsPages').then((m) => ({ default: m.UnloadingPage })));
const CustomersPage = lazy(() => import('./pages/OpsPages').then((m) => ({ default: m.CustomersPage })));
const RecommendPage = lazy(() => import('./pages/OpsPages').then((m) => ({ default: m.RecommendPage })));
const StaffPage = lazy(() => import('./pages/OpsPages').then((m) => ({ default: m.StaffPage })));
const SalesAnalyticsPage = lazy(() => import('./pages/SalesAnalyticsPage'));
const CustomerGraphPage = lazy(() => import('./pages/CustomerGraphPage'));
const AiChatPage = lazy(() => import('./pages/AiChatPage'));

function PageFallback() {
  return <PageSkeleton />;
}

function AuthenticatedApp() {
  const { ready, user } = useApp();

  if (!ready) {
    return <ShellBootSkeleton />;
  }

  if (!user) {
    return <LoginPage />;
  }

  return (
    <Suspense fallback={<PageFallback />}>
      <Routes>
        <Route element={<AppShell />}>
          <Route index element={<Navigate to="/home" replace />} />
          <Route path="/home" element={<DashboardPage />} />
          <Route path="/orders" element={<OrdersPage />} />
          <Route path="/import" element={<ImportPage />} />
          <Route path="/scan" element={<ScanPage />} />
          <Route path="/voice" element={<VoiceOrderPage />} />
          <Route path="/new" element={<NewOrderPage />} />
          <Route path="/menu" element={<MenuPage />} />
          <Route path="/pig" element={<PorkPage />} />
          <Route path="/cuts" element={<CutsPage />} />
          <Route path="/demand" element={<DemandPage />} />
          <Route path="/pick" element={<PickingPage />} />
          <Route path="/ship" element={<ShippingPage />} />
          <Route path="/track" element={<TrackingPage />} />
          <Route path="/service" element={<ServicePage />} />
          <Route path="/memo" element={<MemoPage />} />
          <Route path="/unl" element={<UnloadingPage />} />
          <Route path="/products" element={<CatalogPage />} />
          <Route path="/customers" element={<CustomersPage />} />
          <Route path="/recommend" element={<RecommendPage />} />
          <Route path="/staff" element={<StaffPage />} />
          <Route path="/sales-rank" element={<SalesAnalyticsPage />} />
          <Route path="/customer-graph" element={<CustomerGraphPage />} />
          <Route path="/ai" element={<AiChatPage />} />
          <Route path="*" element={<Navigate to="/home" replace />} />
        </Route>
      </Routes>
    </Suspense>
  );
}

export default function App() {
  return (
    <HashRouter>
      <AppProvider>
        <AuthenticatedApp />
      </AppProvider>
    </HashRouter>
  );
}
