import { useState, useEffect, type FC } from 'react';
import {
  X,
  Building2,
  Users,
  CheckCircle2,
  AlertTriangle,
} from 'lucide-react';
import {
  getCurrentPractice,
  onboardPractice,
  updatePracticeProfile,
  getPracticeStaff,
  invitePracticeStaffMember,
  removePracticeStaff,
  updatePracticeFacilities,
  getClinicPatients,
  provisionClinicPatient,
  assignClinicPatient,
} from '../api/client';

interface Props {
  onClose: () => void;
  onPracticeUpdated?: () => void;
}

export const PracticeSettingsModal: FC<Props> = ({ onClose, onPracticeUpdated }) => {
  const [activeTab, setActiveTab] = useState<'PROFILE' | 'FACILITIES' | 'STAFF' | 'PATIENTS'>('PROFILE');
  const [error, setError] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  // Practice state
  const [hasPractice, setHasPractice] = useState(false);

  // Form fields (started clean with no hardcoded clinic identity defaults)
  const [leadClinicianName, setLeadClinicianName] = useState('');
  const [practiceName, setPracticeName] = useState('');
  const [registrationNumber, setRegistrationNumber] = useState('');
  const [council, setCouncil] = useState('');
  const [specialty, setSpecialty] = useState('');
  const [consultationFeeInr, setConsultationFeeInr] = useState<number>(0);
  const [phone, setPhone] = useState('');
  const [address, setAddress] = useState('');
  const [city, setCity] = useState('');
  const [state, setState] = useState('');
  const [postalCode, setPostalCode] = useState('');
  const [savingProfile, setSavingProfile] = useState(false);

  // Facilities state
  const [facilities, setFacilities] = useState<any[]>([]);
  const [newFacilityName, setNewFacilityName] = useState('');
  const [newFacilityAddress, setNewFacilityAddress] = useState('');
  const [newFacilityCity, setNewFacilityCity] = useState('');
  const [newFacilityPhone, setNewFacilityPhone] = useState('');
  const [savingFacilities, setSavingFacilities] = useState(false);

  // Staff state
  const [staff, setStaff] = useState<any[]>([]);
  const [newStaffFullName, setNewStaffFullName] = useState('');
  const [newStaffEmail, setNewStaffEmail] = useState('');
  const [newStaffRole, setNewStaffRole] = useState<'RECEPTIONIST' | 'DOCTOR'>('RECEPTIONIST');
  const [addingStaff, setAddingStaff] = useState(false);
  const [issuedStaffActivation, setIssuedStaffActivation] = useState<{ email: string; token: string } | null>(null);
  const [revokingUserId, setRevokingUserId] = useState<string | null>(null);

  // Clinic Patients & Assignment state
  const [clinicPatients, setClinicPatients] = useState<any[]>([]);
  const [newPatientName, setNewPatientName] = useState('');
  const [newPatientEmail, setNewPatientEmail] = useState('');
  const [newPatientPhone, setNewPatientPhone] = useState('');
  const [provisioningPatient, setProvisioningPatient] = useState(false);
  const [issuedPatientActivation, setIssuedPatientActivation] = useState<{ email: string; token: string } | null>(null);
  const [reassigningPatientId, setReassigningPatientId] = useState<string | null>(null);

  const loadAll = async () => {
    setError(null);
    try {
      const pRes = await getCurrentPractice();
      setHasPractice(pRes.hasPractice);
      if (pRes.hasPractice && pRes.practice) {
        setPracticeName(pRes.practice.name || '');
        setRegistrationNumber(pRes.practice.registrationNumber || '');
        setCouncil(pRes.practice.council || '');
        setSpecialty(pRes.practice.specialty || '');
        setConsultationFeeInr(pRes.practice.consultationFeeInr || 0);
        setPhone(pRes.practice.phone || '');
        setAddress(pRes.practice.address || '');
        setCity(pRes.practice.city || '');
        setState(pRes.practice.state || '');
        setPostalCode(pRes.practice.postalCode || '');
        setFacilities(Array.isArray(pRes.facilities) ? pRes.facilities : []);

        const [staffRes, patientsRes] = await Promise.all([
          getPracticeStaff().catch(() => ({ success: false, staff: [] })),
          getClinicPatients().catch(() => ({ success: false, patients: [] })),
        ]);
        if (staffRes.success) setStaff(staffRes.staff);
        if (patientsRes.success) setClinicPatients(patientsRes.patients);
      }
    } catch (err: any) {
      setError(err.message || 'Failed to load practice settings');
    }
  };

  useEffect(() => {
    loadAll();
  }, []);

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingProfile(true);
    setError(null);
    setSuccessMessage(null);
    try {
      if (!hasPractice) {
        await onboardPractice({
          fullName: leadClinicianName.trim() || 'Clinic Owner',
          practiceName,
          registrationNumber,
          council,
          specialty,
          qualifications: 'MBBS, MD',
          consultationFeeInr,
          phone,
          address,
          city,
          state,
          postalCode,
          workingDays: ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'],
        });
        setSuccessMessage('Practice onboarded successfully!');
      } else {
        await updatePracticeProfile({
          practiceName,
          registrationNumber,
          council,
          specialty,
          consultationFeeInr,
          phone,
          address,
          city,
          state,
          postalCode,
        });
        setSuccessMessage('Practice profile updated successfully.');
      }
      await loadAll();
      if (onPracticeUpdated) onPracticeUpdated();
    } catch (err: any) {
      setError(err.message || 'Failed to save practice profile');
    } finally {
      setSavingProfile(false);
    }
  };

  const handleAddStaff = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newStaffEmail.trim()) return;
    setAddingStaff(true);
    setError(null);
    setSuccessMessage(null);
    setIssuedStaffActivation(null);
    try {
      const res = await invitePracticeStaffMember({
        email: newStaffEmail.trim(),
        role: newStaffRole,
        ...(newStaffFullName.trim() ? { fullName: newStaffFullName.trim() } : {}),
      });
      if (res.requiresActivation && res.activationToken) {
        setIssuedStaffActivation({ email: newStaffEmail.trim(), token: res.activationToken });
        setSuccessMessage(`Invited new ${newStaffRole} account for ${newStaffEmail.trim()}. Share the single-use activation token below.`);
      } else {
        setSuccessMessage(`Granted ${newStaffRole} access to ${newStaffEmail.trim()}.`);
      }
      setNewStaffEmail('');
      setNewStaffFullName('');
      await loadAll();
    } catch (err: any) {
      setError(err.message || 'Failed to invite staff member');
    } finally {
      setAddingStaff(false);
    }
  };

  const handleAddFacility = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newFacilityName.trim()) return;
    setSavingFacilities(true);
    setError(null);
    setSuccessMessage(null);
    try {
      const updated = [
        ...facilities,
        {
          id: `fac-${Date.now()}`,
          name: newFacilityName.trim(),
          address: newFacilityAddress.trim() || undefined,
          city: newFacilityCity.trim() || undefined,
          phone: newFacilityPhone.trim() || undefined,
          isPrimary: facilities.length === 0,
        },
      ];
      await updatePracticeFacilities(updated);
      setNewFacilityName('');
      setNewFacilityAddress('');
      setNewFacilityCity('');
      setNewFacilityPhone('');
      setSuccessMessage('Clinic facility saved.');
      await loadAll();
    } catch (err: any) {
      setError(err.message || 'Failed to save clinic facility');
    } finally {
      setSavingFacilities(false);
    }
  };

  const handleProvisionPatient = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newPatientName.trim() || !newPatientEmail.trim()) return;
    setProvisioningPatient(true);
    setError(null);
    setSuccessMessage(null);
    setIssuedPatientActivation(null);
    try {
      const res = await provisionClinicPatient({
        email: newPatientEmail.trim(),
        fullName: newPatientName.trim(),
        ...(newPatientPhone.trim() ? { phone: newPatientPhone.trim() } : {}),
      });
      setIssuedPatientActivation({ email: res.patient.email, token: res.activationToken });
      setSuccessMessage(`Registered ${res.patient.email}. Provide the single-use activation token to the patient.`);
      setNewPatientName('');
      setNewPatientEmail('');
      setNewPatientPhone('');
      await loadAll();
      if (onPracticeUpdated) onPracticeUpdated();
    } catch (err: any) {
      setError(err.message || 'Failed to provision patient');
    } finally {
      setProvisioningPatient(false);
    }
  };

  const handleReassignPatient = async (patientId: string, doctorId: string) => {
    if (!doctorId) return;
    setReassigningPatientId(patientId);
    setError(null);
    setSuccessMessage(null);
    try {
      await assignClinicPatient({ patientId, doctorId, deactivatePrevious: true });
      setSuccessMessage('Updated patient primary clinician assignment.');
      await loadAll();
      if (onPracticeUpdated) onPracticeUpdated();
    } catch (err: any) {
      setError(err.message || 'Failed to reassign patient');
    } finally {
      setReassigningPatientId(null);
    }
  };

  const handleRevokeStaff = async (userId: string, email: string) => {
    setRevokingUserId(userId);
    setError(null);
    setSuccessMessage(null);
    try {
      await removePracticeStaff(userId);
      setSuccessMessage(`Revoked clinic access for ${email}`);
      await loadAll();
    } catch (err: any) {
      setError(err.message || 'Failed to revoke staff access');
    } finally {
      setRevokingUserId(null);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-on-surface/40 backdrop-blur-xs p-4 overflow-y-auto">
      <div className="relative w-full max-w-4xl rounded-2xl bg-white bg-surface-container-lowest shadow-2xl border border-outline-variant/30 overflow-hidden my-8 max-h-[88vh] flex flex-col">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-outline-variant/20 px-6 py-4 bg-surface-container-low/80">
          <div className="flex items-center gap-3">
            <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-primary/10 text-primary border border-primary/20">
              <Building2 className="h-6 w-6" />
            </div>
            <div>
              <h2 className="text-xl font-headline font-bold text-on-surface">Practice & Staff Management</h2>
              <p className="text-xs font-body text-on-surface-variant">Clinician onboarding, practice details, and clinic staff access</p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="rounded-xl p-2 text-on-surface-variant hover:bg-surface-container hover:text-on-surface transition"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Tabs: Practice Profile | Facilities | Staff | Patients */}
        <div className="flex flex-wrap border-b border-outline-variant/20 bg-surface-container-low/50 px-6 gap-2 pt-2">
          <button
            type="button"
            onClick={() => setActiveTab('PROFILE')}
            className={`flex items-center gap-2 border-b-2 px-4 py-2.5 text-xs font-label font-bold transition ${
              activeTab === 'PROFILE'
                ? 'border-primary text-primary bg-surface-container-lowest rounded-t-xl'
                : 'border-transparent text-on-surface-variant hover:text-on-surface'
            }`}
          >
            <Building2 className="h-4 w-4" /> Practice Profile
          </button>
          <button
            type="button"
            disabled={!hasPractice}
            onClick={() => setActiveTab('FACILITIES')}
            className={`flex items-center gap-2 border-b-2 px-4 py-2.5 text-xs font-label font-bold transition disabled:opacity-40 ${
              activeTab === 'FACILITIES'
                ? 'border-primary text-primary bg-surface-container-lowest rounded-t-xl'
                : 'border-transparent text-on-surface-variant hover:text-on-surface'
            }`}
          >
            Facilities ({facilities.length})
          </button>
          <button
            type="button"
            disabled={!hasPractice}
            onClick={() => setActiveTab('STAFF')}
            className={`flex items-center gap-2 border-b-2 px-4 py-2.5 text-xs font-label font-bold transition disabled:opacity-40 ${
              activeTab === 'STAFF'
                ? 'border-primary text-primary bg-surface-container-lowest rounded-t-xl'
                : 'border-transparent text-on-surface-variant hover:text-on-surface'
            }`}
          >
            <Users className="h-4 w-4" /> Staff Accounts ({staff.length})
          </button>
          <button
            type="button"
            disabled={!hasPractice}
            onClick={() => setActiveTab('PATIENTS')}
            className={`flex items-center gap-2 border-b-2 px-4 py-2.5 text-xs font-label font-bold transition disabled:opacity-40 ${
              activeTab === 'PATIENTS'
                ? 'border-primary text-primary bg-surface-container-lowest rounded-t-xl'
                : 'border-transparent text-on-surface-variant hover:text-on-surface'
            }`}
          >
            Clinic Patients ({clinicPatients.length})
          </button>
        </div>

        {/* Content Body */}
        <div className="flex-1 overflow-y-auto p-6 space-y-6">
          {error && (
            <div className="p-3.5 bg-error-container/40 border border-error/30 rounded-xl text-xs font-body text-error flex items-center gap-2">
              <AlertTriangle className="h-5 w-5 shrink-0" />
              {error}
            </div>
          )}

          {successMessage && (
            <div className="p-3.5 bg-emerald-50 border border-emerald-200 rounded-xl text-xs font-body text-emerald-800 flex items-center gap-2">
              <CheckCircle2 className="h-5 w-5 shrink-0 text-emerald-600" />
              {successMessage}
            </div>
          )}

          {/* TAB 1: PRACTICE PROFILE */}
          {activeTab === 'PROFILE' && (
            <form onSubmit={handleSaveProfile} className="space-y-4 font-body">
              {!hasPractice && (
                <div>
                  <label className="block text-xs font-label font-semibold text-on-surface-variant mb-1">
                    Lead Clinician Full Name *
                  </label>
                  <input
                    type="text"
                    required
                    value={leadClinicianName}
                    onChange={(e) => setLeadClinicianName(e.target.value)}
                    placeholder="Enter your full clinical name"
                    className="w-full rounded-xl border border-outline-variant/40 bg-surface-container-lowest px-3 py-2 text-xs text-on-surface focus:border-primary focus:ring-1 focus:ring-primary focus:outline-none"
                  />
                </div>
              )}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-label font-semibold text-on-surface-variant mb-1">
                    Clinic / Practice Name *
                  </label>
                  <input
                    type="text"
                    required
                    value={practiceName}
                    onChange={(e) => setPracticeName(e.target.value)}
                    className="w-full rounded-xl border border-outline-variant/40 bg-surface-container-lowest px-3 py-2 text-xs text-on-surface focus:border-primary focus:ring-1 focus:ring-primary focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-label font-semibold text-on-surface-variant mb-1">
                    Medical Council Registration No. *
                  </label>
                  <input
                    type="text"
                    required
                    value={registrationNumber}
                    onChange={(e) => setRegistrationNumber(e.target.value)}
                    className="w-full rounded-xl border border-outline-variant/40 bg-surface-container-lowest px-3 py-2 text-xs font-mono text-on-surface focus:border-primary focus:ring-1 focus:ring-primary focus:outline-none"
                    placeholder="e.g. KMC-2018-92810"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <div>
                  <label className="block text-xs font-label font-semibold text-on-surface-variant mb-1">Medical Council *</label>
                  <input
                    type="text"
                    required
                    value={council}
                    onChange={(e) => setCouncil(e.target.value)}
                    className="w-full rounded-xl border border-outline-variant/40 bg-surface-container-lowest px-3 py-2 text-xs text-on-surface focus:border-primary focus:ring-1 focus:ring-primary focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-label font-semibold text-on-surface-variant mb-1">Clinical Specialty *</label>
                  <input
                    type="text"
                    required
                    value={specialty}
                    onChange={(e) => setSpecialty(e.target.value)}
                    className="w-full rounded-xl border border-outline-variant/40 bg-surface-container-lowest px-3 py-2 text-xs text-on-surface focus:border-primary focus:ring-1 focus:ring-primary focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-label font-semibold text-on-surface-variant mb-1">
                    Default Consultation Fee (₹) *
                  </label>
                  <input
                    type="number"
                    required
                    value={consultationFeeInr}
                    onChange={(e) => setConsultationFeeInr(parseInt(e.target.value) || 0)}
                    className="w-full rounded-xl border border-outline-variant/40 bg-surface-container-lowest px-3 py-2 text-xs text-on-surface focus:border-primary focus:ring-1 focus:ring-primary focus:outline-none"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <div className="md:col-span-2">
                  <label className="block text-xs font-label font-semibold text-on-surface-variant mb-1">Clinic Address</label>
                  <input
                    type="text"
                    value={address}
                    onChange={(e) => setAddress(e.target.value)}
                    className="w-full rounded-xl border border-outline-variant/40 bg-surface-container-lowest px-3 py-2 text-xs text-on-surface focus:border-primary focus:ring-1 focus:ring-primary focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-label font-semibold text-on-surface-variant mb-1">Mobile / Phone</label>
                  <input
                    type="text"
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    className="w-full rounded-xl border border-outline-variant/40 bg-surface-container-lowest px-3 py-2 text-xs text-on-surface focus:border-primary focus:ring-1 focus:ring-primary focus:outline-none"
                  />
                </div>
              </div>

              <div className="grid grid-cols-3 gap-4">
                <div>
                  <label className="block text-xs font-label font-semibold text-on-surface-variant mb-1">City</label>
                  <input
                    type="text"
                    value={city}
                    onChange={(e) => setCity(e.target.value)}
                    className="w-full rounded-xl border border-outline-variant/40 bg-surface-container-lowest px-3 py-2 text-xs text-on-surface focus:border-primary focus:ring-1 focus:ring-primary focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-label font-semibold text-on-surface-variant mb-1">State</label>
                  <input
                    type="text"
                    value={state}
                    onChange={(e) => setState(e.target.value)}
                    className="w-full rounded-xl border border-outline-variant/40 bg-surface-container-lowest px-3 py-2 text-xs text-on-surface focus:border-primary focus:ring-1 focus:ring-primary focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-label font-semibold text-on-surface-variant mb-1">PIN Code</label>
                  <input
                    type="text"
                    value={postalCode}
                    onChange={(e) => setPostalCode(e.target.value)}
                    className="w-full rounded-xl border border-outline-variant/40 bg-surface-container-lowest px-3 py-2 text-xs text-on-surface focus:border-primary focus:ring-1 focus:ring-primary focus:outline-none"
                  />
                </div>
              </div>

              <div className="pt-2 flex justify-end">
                <button
                  type="submit"
                  disabled={savingProfile}
                  className="rounded-xl bg-gradient-to-r from-primary to-primary-container text-on-primary px-6 py-2.5 text-xs font-label font-bold hover:opacity-95 shadow-md shadow-primary/20 transition-all disabled:opacity-50"
                >
                  {savingProfile ? 'Saving...' : hasPractice ? 'Update Practice Profile' : 'Complete Onboarding'}
                </button>
              </div>
            </form>
          )}

          {/* TAB 2: CLINIC FACILITIES */}
          {activeTab === 'FACILITIES' && (
            <div className="space-y-5 font-body">
              <form onSubmit={handleAddFacility} className="p-5 rounded-2xl border border-outline-variant/30 bg-surface-container-low/70 space-y-3">
                <h4 className="text-sm font-headline font-bold text-on-surface">Add Clinic Facility Location</h4>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <input
                    type="text"
                    required
                    placeholder="Facility name (e.g., Main OPD Wing)"
                    value={newFacilityName}
                    onChange={(e) => setNewFacilityName(e.target.value)}
                    className="w-full rounded-xl border border-outline-variant/40 bg-surface-container-lowest px-3 py-2 text-xs text-on-surface"
                  />
                  <input
                    type="text"
                    placeholder="City"
                    value={newFacilityCity}
                    onChange={(e) => setNewFacilityCity(e.target.value)}
                    className="w-full rounded-xl border border-outline-variant/40 bg-surface-container-lowest px-3 py-2 text-xs text-on-surface"
                  />
                  <input
                    type="text"
                    placeholder="Street address"
                    value={newFacilityAddress}
                    onChange={(e) => setNewFacilityAddress(e.target.value)}
                    className="w-full rounded-xl border border-outline-variant/40 bg-surface-container-lowest px-3 py-2 text-xs text-on-surface"
                  />
                  <input
                    type="text"
                    placeholder="Contact phone"
                    value={newFacilityPhone}
                    onChange={(e) => setNewFacilityPhone(e.target.value)}
                    className="w-full rounded-xl border border-outline-variant/40 bg-surface-container-lowest px-3 py-2 text-xs text-on-surface"
                  />
                </div>
                <div className="flex justify-end">
                  <button
                    type="submit"
                    disabled={savingFacilities}
                    className="rounded-xl bg-primary text-on-primary px-4 py-2 text-xs font-label font-bold hover:bg-primary-container transition disabled:opacity-50"
                  >
                    {savingFacilities ? 'Saving...' : 'Add Facility'}
                  </button>
                </div>
              </form>

              <div className="space-y-2">
                {facilities.map((f) => (
                  <div key={f.id} className="p-4 rounded-xl border border-outline-variant/30 bg-surface-container-lowest flex items-center justify-between text-xs">
                    <div>
                      <span className="font-bold text-on-surface">{f.name}</span>
                      {f.isPrimary && (
                        <span className="ml-2 rounded-full bg-teal-50 px-2 py-0.5 text-[10px] font-bold text-teal-700 border border-teal-200">Primary</span>
                      )}
                      <p className="text-on-surface-variant mt-0.5">{[f.address, f.city, f.phone].filter(Boolean).join(' • ') || 'Primary clinic address'}</p>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* TAB 3: STAFF MANAGEMENT */}
          {activeTab === 'STAFF' && (
            <div className="space-y-5">
              {/* Invite / Add Staff Member Form */}
              <form onSubmit={handleAddStaff} className="p-5 rounded-2xl border border-outline-variant/30 bg-surface-container-low/70 space-y-3 font-body">
                <h4 className="text-sm font-headline font-bold text-on-surface">Invite or Grant Staff Account</h4>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                  <div>
                    <label className="block text-xs font-label font-semibold text-on-surface-variant mb-1">
                      Full Name (for new invite)
                    </label>
                    <input
                      type="text"
                      placeholder="Dr. Full Name"
                      value={newStaffFullName}
                      onChange={(e) => setNewStaffFullName(e.target.value)}
                      className="w-full rounded-xl border border-outline-variant/40 bg-surface-container-lowest px-3 py-2 text-xs text-on-surface focus:border-primary focus:ring-1 focus:ring-primary focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-label font-semibold text-on-surface-variant mb-1">
                      Staff Member Email *
                    </label>
                    <input
                      type="email"
                      required
                      placeholder="clinician@yourclinic.org"
                      value={newStaffEmail}
                      onChange={(e) => setNewStaffEmail(e.target.value)}
                      className="w-full rounded-xl border border-outline-variant/40 bg-surface-container-lowest px-3 py-2 text-xs text-on-surface focus:border-primary focus:ring-1 focus:ring-primary focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-label font-semibold text-on-surface-variant mb-1">Role</label>
                    <select
                      value={newStaffRole}
                      onChange={(e) => setNewStaffRole(e.target.value as any)}
                      className="w-full rounded-xl border border-outline-variant/40 bg-surface-container-lowest px-3 py-2 text-xs font-body font-medium text-on-surface focus:border-primary focus:ring-1 focus:ring-primary focus:outline-none"
                    >
                      <option value="RECEPTIONIST">Receptionist (Admin &amp; Billing)</option>
                      <option value="DOCTOR">Associate Doctor (Full Clinical)</option>
                    </select>
                  </div>
                </div>
                {issuedStaffActivation && (
                  <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900 space-y-1">
                    <div className="font-bold">Single-Use Activation Token for {issuedStaffActivation.email} (24h expiry):</div>
                    <div className="font-mono break-all select-all bg-white px-2.5 py-1.5 rounded border border-amber-200">
                      {issuedStaffActivation.token}
                    </div>
                  </div>
                )}
                <div className="flex justify-end">
                  <button
                    type="submit"
                    disabled={addingStaff}
                    className="rounded-xl bg-primary text-on-primary px-4 py-2 text-xs font-label font-bold hover:bg-primary-container transition disabled:opacity-50 shadow-sm"
                  >
                    {addingStaff ? 'Inviting...' : 'Invite / Grant Practice Access'}
                  </button>
                </div>
              </form>

              {/* Current Staff List */}
              <div className="rounded-2xl border border-outline-variant/30 overflow-hidden font-body shadow-sm">
                <table className="w-full text-left text-xs">
                  <thead className="bg-surface-container-low font-label font-bold text-on-surface-variant uppercase tracking-wider text-[11px] border-b border-outline-variant/20">
                    <tr>
                      <th className="px-4 py-3">Name</th>
                      <th className="px-4 py-3">Email</th>
                      <th className="px-4 py-3">Role</th>
                      <th className="px-4 py-3">Joined</th>
                      <th className="px-4 py-3 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-outline-variant/15">
                    {staff.map((s) => (
                      <tr key={s.membershipId} className="hover:bg-surface-container-low/50 transition-colors">
                        <td className="px-4 py-2.5 font-bold text-on-surface">{s.fullName}</td>
                        <td className="px-4 py-2.5 text-on-surface-variant">{s.email}</td>
                        <td className="px-4 py-2.5">
                          <span
                            className={`rounded-full px-2.5 py-0.5 font-label font-bold text-[10px] ${
                              s.role === 'OWNER'
                                ? 'bg-amber-100 text-amber-800'
                                : s.role === 'DOCTOR'
                                ? 'bg-primary/10 text-primary border border-primary/20'
                                : 'bg-surface-container-highest text-on-surface-variant'
                            }`}
                          >
                            {s.role}
                          </span>
                        </td>
                        <td className="px-4 py-2.5 text-on-surface-variant font-mono">
                          {new Date(s.joinedAt).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}
                        </td>
                        <td className="px-4 py-2.5 text-right">
                          {s.role !== 'OWNER' ? (
                            <button
                              type="button"
                              disabled={revokingUserId === s.userId}
                              onClick={() => handleRevokeStaff(s.userId, s.email)}
                              className="rounded-lg border border-error/30 px-2.5 py-1 text-[11px] font-label font-semibold text-error hover:bg-error-container/30 transition disabled:opacity-50"
                            >
                              {revokingUserId === s.userId ? 'Revoking...' : 'Revoke'}
                            </button>
                          ) : (
                            <span className="text-[11px] text-on-surface-variant">Owner</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* TAB 4: CLINIC PATIENTS & DOCTOR ASSIGNMENT */}
          {activeTab === 'PATIENTS' && (
            <div className="space-y-5 font-body">
              <form onSubmit={handleProvisionPatient} className="p-5 rounded-2xl border border-outline-variant/30 bg-surface-container-low/70 space-y-3">
                <h4 className="text-sm font-headline font-bold text-on-surface">Register &amp; Invite Clinic Patient</h4>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                  <input
                    type="text"
                    required
                    placeholder="Patient full name *"
                    value={newPatientName}
                    onChange={(e) => setNewPatientName(e.target.value)}
                    className="w-full rounded-xl border border-outline-variant/40 bg-surface-container-lowest px-3 py-2 text-xs text-on-surface"
                  />
                  <input
                    type="email"
                    required
                    placeholder="Patient email *"
                    value={newPatientEmail}
                    onChange={(e) => setNewPatientEmail(e.target.value)}
                    className="w-full rounded-xl border border-outline-variant/40 bg-surface-container-lowest px-3 py-2 text-xs text-on-surface"
                  />
                  <input
                    type="text"
                    placeholder="Emergency/phone (optional)"
                    value={newPatientPhone}
                    onChange={(e) => setNewPatientPhone(e.target.value)}
                    className="w-full rounded-xl border border-outline-variant/40 bg-surface-container-lowest px-3 py-2 text-xs text-on-surface"
                  />
                </div>
                {issuedPatientActivation && (
                  <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900 space-y-1">
                    <div className="font-bold">Single-Use Patient Activation Token for {issuedPatientActivation.email} (24h expiry):</div>
                    <div className="font-mono break-all select-all bg-white px-2.5 py-1.5 rounded border border-amber-200">
                      {issuedPatientActivation.token}
                    </div>
                  </div>
                )}
                <div className="flex justify-end">
                  <button
                    type="submit"
                    disabled={provisioningPatient}
                    className="rounded-xl bg-primary text-on-primary px-4 py-2 text-xs font-label font-bold hover:bg-primary-container transition disabled:opacity-50"
                  >
                    {provisioningPatient ? 'Provisioning...' : 'Register Patient & Issue Token'}
                  </button>
                </div>
              </form>

              <div className="rounded-2xl border border-outline-variant/30 overflow-hidden shadow-sm">
                <table className="w-full text-left text-xs">
                  <thead className="bg-surface-container-low font-label font-bold text-on-surface-variant uppercase tracking-wider text-[11px] border-b border-outline-variant/20">
                    <tr>
                      <th className="px-4 py-3">Patient</th>
                      <th className="px-4 py-3">Assigned Clinician</th>
                      <th className="px-4 py-3 text-right">Reassign Doctor</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-outline-variant/15">
                    {clinicPatients.length === 0 ? (
                      <tr>
                        <td colSpan={3} className="px-4 py-6 text-center text-on-surface-variant">
                          No patients assigned in this clinic yet.
                        </td>
                      </tr>
                    ) : (
                      clinicPatients.map((pt) => {
                        const assignableDoctors = staff.filter((s) => s.role === 'OWNER' || s.role === 'DOCTOR');
                        return (
                          <tr key={pt.assignmentId}>
                            <td className="px-4 py-2.5">
                              <div className="font-bold text-on-surface">{pt.patientName}</div>
                              <div className="text-[11px] text-on-surface-variant">{pt.patientEmail}</div>
                            </td>
                            <td className="px-4 py-2.5 text-on-surface-variant">{pt.doctorName}</td>
                            <td className="px-4 py-2.5 text-right">
                              <select
                                disabled={reassigningPatientId === pt.patientId}
                                value={pt.doctorId}
                                onChange={(e) => void handleReassignPatient(pt.patientId, e.target.value)}
                                className="rounded-lg border border-outline-variant/40 bg-surface-container-lowest px-2.5 py-1 text-xs text-on-surface"
                              >
                                {assignableDoctors.map((doc) => (
                                  <option key={doc.userId} value={doc.userId}>
                                    {doc.fullName} ({doc.role})
                                  </option>
                                ))}
                              </select>
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="border-t border-outline-variant/20 px-6 py-4 bg-surface-container-low/50 flex items-center justify-between font-body">
          <div className="text-xs text-on-surface-variant">
            Diabetes Care Clinical Practice Platform
          </div>
          <button
            onClick={onClose}
            className="rounded-xl border border-outline-variant/40 bg-surface-container-lowest px-4 py-1.5 text-xs font-label font-semibold text-on-surface hover:bg-surface-container transition-all"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
};
export default PracticeSettingsModal;
