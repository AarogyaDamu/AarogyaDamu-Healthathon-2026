import { useState, useEffect, type FC } from 'react';
import {
  LogOut,
  Bell,
  ShieldCheck,
  ChevronDown,
  UserCircle,
  X,
  Settings,
} from 'lucide-react';
import DoctorDashboard from '../pages/DoctorDashboard';
import { PracticeSettingsModal } from './PracticeSettingsModal';
import { OwnerUsageDashboard } from './OwnerUsageDashboard';
import { apiFetch } from '../api/client';

interface DoctorWorkstationProps {
  onLogout: () => Promise<void>;
  doctorName: string;
  doctorEmail: string;
  isSyntheticDemo: boolean;
  onToggleNotifications: () => void;
  unreadCount?: number;
}

export type DoctorTab = 'overview';

export const DoctorWorkstation: FC<DoctorWorkstationProps> = ({
  onLogout,
  doctorName,
  doctorEmail,
  isSyntheticDemo,
  onToggleNotifications,
  unreadCount = 0,
}) => {
  const sanitizeDoctorName = (rawName?: string | null) => {
    if (!rawName || !rawName.trim()) return 'Attending Clinician';
    return rawName.trim();
  };

  const sanitizeDoctorEmail = (rawEmail?: string | null) => {
    if (!rawEmail || !rawEmail.trim()) return '';
    return rawEmail.trim();
  };

  const computeClinicianInitials = (name: string) => {
    const cleaned = name.replace(/^Dr\.?\s+/i, '').trim();
    const parts = cleaned.split(/\s+/).filter(Boolean);
    if (parts.length >= 2) {
      return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
    }
    if (parts.length === 1 && parts[0].length >= 2) {
      return parts[0].slice(0, 2).toUpperCase();
    }
    return 'DR';
  };

  const [clinicianInfo, setClinicianInfo] = useState<{ name: string; title: string; facility: string }>({
    name: sanitizeDoctorName(doctorName),
    title: 'Verified Doctor',
    facility: '',
  });
  const [showAccountMenu, setShowAccountMenu] = useState(false);
  const [showProfile, setShowProfile] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [showLogoutConfirmation, setShowLogoutConfirmation] = useState(false);
  const [logoutPending, setLogoutPending] = useState(false);
  const [logoutError, setLogoutError] = useState('');
  const [practiceRole, setPracticeRole] = useState<string | null>(null);
  const [workspaceMode, setWorkspaceMode] = useState<'CLINICAL' | 'OWNER_USAGE'>('CLINICAL');

  useEffect(() => {
    apiFetch<{ hasPractice?: boolean; role?: string }>('/practice/current')
      .then((res) => {
        if (res?.hasPractice && typeof res.role === 'string') {
          setPracticeRole(res.role);
        }
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    setClinicianInfo((current) => ({
      ...current,
      name: sanitizeDoctorName(doctorName || current.name),
    }));
  }, [doctorName]);

  const confirmLogout = async () => {
    setLogoutPending(true);
    setLogoutError('');
    try {
      await onLogout();
    } catch (error) {
      setLogoutError(error instanceof Error ? error.message : 'Unable to sign out.');
      setLogoutPending(false);
    }
  };

  const displayName = sanitizeDoctorName(clinicianInfo.name || doctorName);
  const displayEmail = sanitizeDoctorEmail(doctorEmail);

  return (
    <div className="min-h-screen bg-[#F4F7FA] text-[#172033] flex flex-col font-sans">
      {/* Top Clinical Header - Deep Navy */}
      <header className="bg-[#101A2E] border-b border-[#1E2D45] text-white sticky top-0 z-40 shadow-sm">
        <div className="max-w-[1600px] mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between gap-4">
          {/* Brand & Specialty */}
          <div className="flex items-center gap-4">
            <div className="flex items-center gap-3">
              <div className="h-10 w-10 rounded-xl bg-white flex items-center justify-center p-1.5 shadow-sm ring-1 ring-teal-400/30">
                <img
                  src="/diabetes_care_logo.svg"
                  alt="Diabetes Care Logo"
                  className="h-7 w-7 object-contain"
                />
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <span className="text-base font-bold text-white tracking-tight leading-tight">Diabetes Care</span>
                  {isSyntheticDemo && (
                    <span
                      title="SYNTHETIC DEMO DATA — NOT A REAL PATIENT RECORD"
                      className="inline-flex items-center rounded-full border border-amber-400/50 bg-amber-500/20 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-amber-200"
                    >
                      Synthetic Demo
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-2 text-xs text-slate-300 font-medium mt-0.5">
                  <span className="text-slate-200 font-semibold">{displayName}</span>
                  {clinicianInfo.facility && clinicianInfo.facility !== 'Diabetes Care' && clinicianInfo.facility !== 'AarogyaDamu' && (
                    <>
                      <span className="text-slate-500">•</span>
                      <span className="text-slate-400">{clinicianInfo.facility}</span>
                    </>
                  )}
                </div>
              </div>
            </div>
          </div>

          {/* Quick Actions & Clinician Menu */}
          <div className="flex items-center gap-3">
            {practiceRole === 'OWNER' && (
              <div className="flex items-center rounded-lg border border-[#1E2D45] bg-[#17243A] p-0.5 text-xs font-semibold">
                <button
                  type="button"
                  onClick={() => setWorkspaceMode('CLINICAL')}
                  className={`rounded-md px-2.5 py-1 transition-colors ${
                    workspaceMode === 'CLINICAL' ? 'bg-teal-600 text-white' : 'text-slate-300 hover:text-white'
                  }`}
                >
                  Workstation
                </button>
                <button
                  type="button"
                  onClick={() => setWorkspaceMode('OWNER_USAGE')}
                  className={`rounded-md px-2.5 py-1 transition-colors ${
                    workspaceMode === 'OWNER_USAGE' ? 'bg-teal-600 text-white' : 'text-slate-300 hover:text-white'
                  }`}
                >
                  Owner Analytics
                </button>
              </div>
            )}
            <button
              type="button"
              onClick={onToggleNotifications}
              className="relative p-2 rounded-lg bg-[#17243A] hover:bg-[#1E2D45] text-slate-300 hover:text-white transition-colors border border-[#1E2D45]"
              title="Care Notifications"
            >
              <Bell className="h-4 w-4" />
              {unreadCount > 0 && (
                <span className="absolute -top-1 -right-1 flex h-4 w-4 items-center justify-center rounded-full bg-rose-600 text-[9px] font-black text-white ring-2 ring-[#101A2E]">
                  {unreadCount > 9 ? '9+' : unreadCount}
                </span>
              )}
            </button>

            <div className="relative">
              <button
                type="button"
                aria-haspopup="menu"
                aria-expanded={showAccountMenu}
                onClick={() => setShowAccountMenu((open) => !open)}
                className="flex items-center gap-2.5 rounded-lg border border-[#1E2D45] bg-[#17243A] px-3 py-1.5 text-xs font-semibold text-slate-200 transition-colors hover:bg-[#1E2D45] hover:text-white"
              >
                <div className="h-6 w-6 rounded-full bg-teal-500/20 text-teal-300 border border-teal-500/30 flex items-center justify-center font-bold text-[11px]">
                  {computeClinicianInitials(displayName)}
                </div>
                <span className="truncate max-w-[220px]">{displayName}</span>
                <ChevronDown className="h-3.5 w-3.5 shrink-0 text-slate-400" />
              </button>
              {showAccountMenu && (
                <div
                  role="menu"
                  aria-label="Doctor account"
                  className="absolute right-0 top-full z-50 mt-2 w-72 rounded-xl border border-slate-200 bg-white p-2 shadow-xl text-slate-800"
                >
                  <div className="border-b border-slate-100 px-3 py-2.5">
                    <div className="flex items-center gap-1.5">
                      <p className="truncate text-sm font-bold text-slate-900">{displayName}</p>
                      <ShieldCheck className="h-3.5 w-3.5 text-teal-600 shrink-0" />
                    </div>
                    <p className="truncate text-xs text-slate-500 mt-0.5">{displayEmail}</p>
                  </div>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setShowAccountMenu(false);
                      setShowProfile(true);
                    }}
                    className="mt-1 flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-sm text-slate-700 hover:bg-slate-50 hover:text-slate-900 transition-colors"
                  >
                    <UserCircle className="h-4 w-4 text-teal-600" />
                    Profile
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setShowAccountMenu(false);
                      setShowSettings(true);
                    }}
                    className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-sm text-slate-700 hover:bg-slate-50 hover:text-slate-900 transition-colors"
                  >
                    <Settings className="h-4 w-4 text-teal-600" />
                    Practice Settings
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setShowAccountMenu(false);
                      setShowLogoutConfirmation(true);
                    }}
                    className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-sm font-semibold text-rose-600 hover:bg-rose-50 transition-colors"
                  >
                    <LogOut className="h-4 w-4 text-rose-500" />
                    Sign Out
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      </header>

      {/* Main Workspace Canvas */}
      <main className="w-full max-w-[1600px] mx-auto px-4 sm:px-6 lg:px-8 py-6 flex-1 flex flex-col">
        {workspaceMode === 'OWNER_USAGE' && practiceRole === 'OWNER' ? (
          <OwnerUsageDashboard />
        ) : (
          <DoctorDashboard />
        )}
      </main>

      {/* Profile Modal */}
      {showProfile && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4 backdrop-blur-xs"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setShowProfile(false);
          }}
        >
          <section
            role="dialog"
            aria-modal="true"
            aria-labelledby="doctor-profile-title"
            className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 text-slate-800 shadow-2xl"
          >
            <div className="flex items-start justify-between gap-4">
              <div>
                <p className="text-xs font-bold uppercase tracking-wider text-teal-700">Doctor Account</p>
                <h2 id="doctor-profile-title" className="mt-1 text-xl font-bold text-slate-900">Profile</h2>
              </div>
              <button
                type="button"
                aria-label="Close profile"
                onClick={() => setShowProfile(false)}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 transition-colors"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <dl className="mt-6 space-y-3 text-sm">
              <div className="bg-slate-50 p-3.5 rounded-xl border border-slate-200">
                <dt className="text-xs font-semibold text-slate-500">Name</dt>
                <dd className="mt-1 font-bold text-slate-900">{displayName}</dd>
              </div>
              <div className="bg-slate-50 p-3.5 rounded-xl border border-slate-200">
                <dt className="text-xs font-semibold text-slate-500">Email</dt>
                <dd className="mt-1 font-bold text-slate-900">{displayEmail}</dd>
              </div>
              <div className="bg-slate-50 p-3.5 rounded-xl border border-slate-200">
                <dt className="text-xs font-semibold text-slate-500">Facility</dt>
                <dd className="mt-1 font-bold text-slate-900">{clinicianInfo.facility}</dd>
              </div>
            </dl>
          </section>
        </div>
      )}

      {/* Practice Settings Modal */}
      {showSettings && (
        <PracticeSettingsModal
          onClose={() => setShowSettings(false)}
          onPracticeUpdated={() => {
            apiFetch<{ profile?: { fullName?: string; primaryClinician?: string } }>('/profile')
              .then((res) => {
                if (res.profile?.fullName) {
                  setClinicianInfo((prev) => ({
                    ...prev,
                    name: sanitizeDoctorName(res.profile?.fullName || prev.name),
                    facility: res.profile?.primaryClinician || prev.facility,
                  }));
                }
              })
              .catch(() => {});
          }}
        />
      )}

      {/* Logout Confirmation Dialog */}
      {showLogoutConfirmation && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-950/50 p-4 backdrop-blur-xs">
          <section
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="doctor-logout-title"
            aria-describedby="doctor-logout-description"
            className="w-full max-w-sm rounded-2xl border border-slate-200 bg-white p-6 text-slate-800 shadow-2xl"
          >
            <h2 id="doctor-logout-title" className="text-lg font-bold text-slate-900">Sign out?</h2>
            <p id="doctor-logout-description" className="mt-2 text-sm text-slate-600">
              You will need to sign in again to access the Doctor Workstation.
            </p>
            {logoutError && <p role="alert" className="mt-3 text-xs text-rose-600">{logoutError}</p>}
            <div className="mt-6 flex justify-end gap-3">
              <button
                type="button"
                disabled={logoutPending}
                onClick={() => setShowLogoutConfirmation(false)}
                className="rounded-lg border border-slate-200 px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-50 transition-colors"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={logoutPending}
                onClick={() => void confirmLogout()}
                className="rounded-lg bg-rose-600 px-4 py-2 text-sm font-bold text-white hover:bg-rose-700 disabled:opacity-50 transition-colors shadow-sm"
              >
                {logoutPending ? 'Signing out…' : 'Sign Out'}
              </button>
            </div>
          </section>
        </div>
      )}

      {/* Clinician Footer */}
      <footer className="border-t border-slate-200 bg-white py-3.5 text-center text-xs text-slate-500 font-medium">
        Diabetes Care Healthcare Platform • Your Personal Diabetes Management Companion • ABDM &amp; FHIR R4 Clinical Safety
      </footer>
    </div>
  );
};
export default DoctorWorkstation;
