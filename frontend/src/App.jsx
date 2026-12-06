import { Routes, Route, Navigate } from 'react-router-dom';
import { useAuth } from './auth.jsx';
import Layout from './components/Layout.jsx';
import Login from './pages/Login.jsx';
import NewTransfer from './pages/NewTransfer.jsx';
import Transfers from './pages/Transfers.jsx';
import TransferDetail from './pages/TransferDetail.jsx';
import Accounts from './pages/Accounts.jsx';

function Protected({ children }) {
  const { user, loading } = useAuth();
  if (loading) return <div className="p-10 text-center text-slate-500">Loading...</div>;
  if (!user) return <Navigate to="/login" replace />;
  return <Layout>{children}</Layout>;
}

export default function App() {
  return (
    <Routes>
      <Route path="/login" element={<Login />} />
      <Route path="/" element={<Protected><NewTransfer /></Protected>} />
      <Route path="/transfers" element={<Protected><Transfers /></Protected>} />
      <Route path="/transfers/:id" element={<Protected><TransferDetail /></Protected>} />
      <Route path="/accounts" element={<Protected><Accounts /></Protected>} />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
