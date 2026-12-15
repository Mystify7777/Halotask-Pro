import { createContext, useContext } from 'react';
import { BrowserRouter, Route, Routes } from 'react-router-dom';
import AppLayout from './components/AppLayout';
import AuthEntryRoute from './components/AuthEntryRoute';
import ProtectedRoute from './components/ProtectedRoute';
import SmartEntryGate from './components/SmartEntryGate';
import InvitationAcceptPage from './invitations/InvitationAcceptPage';
import LaunchProvider from './launch/LaunchProvider';
import MyWorkPage from './projects/MyWorkPage';
import ProjectActivityPage from './projects/ProjectActivityPage';
import ProjectDetailPage from './projects/ProjectDetailPage';
import ProjectLayout from './projects/ProjectLayout';
import ProjectMembersPage from './projects/ProjectMembersPage';
import ProjectTasksPage from './projects/ProjectTasksPage';
import ProjectsListPage from './projects/ProjectsListPage';
import DashboardPage from './pages/DashboardPage';
import ForgotPasswordPage from './pages/ForgotPasswordPage';
import HomePage from './pages/HomePage';
import InsightsPage from './pages/InsightsPage';
import LoginPage from './pages/LoginPage';
import NotFoundPage from './pages/NotFoundPage';
import OnboardingPage from './pages/OnboardingPage';
import RegisterPage from './pages/RegisterPage';
import RemindersPage from './pages/RemindersPage';
import ResetPasswordPage from './pages/ResetPasswordPage';
import SettingsPage from './pages/SettingsPage';
import { useAdaptiveTheme, type UseAdaptiveThemeReturn } from './theme';

const ThemeContext = createContext<UseAdaptiveThemeReturn | null>(null);

export function useTheme(): UseAdaptiveThemeReturn {
  const ctx = useContext(ThemeContext);
  if (!ctx) throw new Error('useTheme must be used inside <App>');
  return ctx;
}

export default function App() {
  const themeControls = useAdaptiveTheme();

  return (
    <ThemeContext.Provider value={themeControls}>
      <BrowserRouter>
        <LaunchProvider>
          <Routes>
            <Route path="/" element={<SmartEntryGate />} />
            <Route path="/home" element={<HomePage />} />
            <Route path="/login" element={<AuthEntryRoute><LoginPage /></AuthEntryRoute>} />
            <Route path="/forgot-password" element={<AuthEntryRoute><ForgotPasswordPage /></AuthEntryRoute>} />
            <Route path="/reset-password" element={<AuthEntryRoute><ResetPasswordPage /></AuthEntryRoute>} />
            <Route path="/register" element={<AuthEntryRoute onboardingAware><RegisterPage /></AuthEntryRoute>} />
            <Route
              path="/onboarding"
              element={
                <ProtectedRoute>
                  <OnboardingPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/dashboard"
              element={
                <ProtectedRoute>
                  <AppLayout>
                    <DashboardPage />
                  </AppLayout>
                </ProtectedRoute>
              }
            />
            <Route
              path="/dashboard/insights"
              element={
                <ProtectedRoute>
                  <AppLayout>
                    <InsightsPage />
                  </AppLayout>
                </ProtectedRoute>
              }
            />
            <Route
              path="/dashboard/reminders"
              element={
                <ProtectedRoute>
                  <AppLayout>
                    <RemindersPage />
                  </AppLayout>
                </ProtectedRoute>
              }
            />
            <Route
              path="/dashboard/settings"
              element={
                <ProtectedRoute>
                  <AppLayout>
                    <SettingsPage />
                  </AppLayout>
                </ProtectedRoute>
              }
            />
            <Route path="/invitations/accept" element={<InvitationAcceptPage />} />
            <Route
              path="/projects"
              element={
                <ProtectedRoute>
                  <ProjectLayout />
                </ProtectedRoute>
              }
            >
              <Route index element={<ProjectsListPage />} />
              <Route path="work" element={<MyWorkPage />} />
              <Route path=":projectId" element={<ProjectDetailPage />} />
              <Route path=":projectId/members" element={<ProjectMembersPage />} />
              <Route path=":projectId/tasks" element={<ProjectTasksPage />} />
              <Route path=":projectId/activity" element={<ProjectActivityPage />} />
            </Route>
            <Route path="*" element={<NotFoundPage />} />
          </Routes>
        </LaunchProvider>
      </BrowserRouter>
    </ThemeContext.Provider>
  );
}
