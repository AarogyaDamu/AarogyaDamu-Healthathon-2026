import type { UsageMonitoringSummaryResponse } from '@aarogyadamu/contracts';
import {
    Activity,
    AlertTriangle,
    Download,
    RefreshCw,
    ShieldCheck,
    Smartphone,
    Stethoscope,
    Users,
} from 'lucide-react';
import { useCallback, useEffect, useState, type FC } from 'react';
import { exportUsageMonitoringReport, getUsageMonitoringSummary } from '../api/client';

type MonitoringSection = 'DOCTOR' | 'PATIENT' | 'ANDROID';

function formatMs(val: number | null): string {
  if (val === null || val === undefined) return 'No data';
  if (val < 1000) return `${val} ms`;
  return `${(val / 1000).toFixed(2)} s`;
}

function formatDateTime(iso: string | null): string {
  if (!iso) return 'None recorded';
  try {
    return new Date(iso).toLocaleString();
  } catch {
    return iso;
  }
}

export const OwnerUsageDashboard: FC = () => {
  const [section, setSection] = useState<MonitoringSection>('DOCTOR');
  const [daysPreset, setDaysPreset] = useState<7 | 30 | 90>(30);
  const [customStart, setCustomStart] = useState('');
  const [customEnd, setCustomEnd] = useState('');
  const [summary, setSummary] = useState<UsageMonitoringSummaryResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);

  const resolveRange = useCallback(() => {
    if (customStart && customEnd) {
      return {
        startDate: new Date(`${customStart}T00:00:00.000Z`).toISOString(),
        endDate: new Date(`${customEnd}T23:59:59.999Z`).toISOString(),
      };
    }
    const end = new Date();
    const start = new Date(end.getTime() - daysPreset * 86_400_000);
    return {
      startDate: start.toISOString(),
      endDate: end.toISOString(),
    };
  }, [customStart, customEnd, daysPreset]);

  const loadSummary = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const range = resolveRange();
      const result = await getUsageMonitoringSummary(range);
      setSummary(result);
    } catch (err: any) {
      setError(err?.message || 'Unable to load owner usage analytics.');
    } finally {
      setLoading(false);
    }
  }, [resolveRange]);

  useEffect(() => {
    void loadSummary();
  }, [loadSummary]);

  const handleExport = async (format: 'csv' | 'json') => {
    setExporting(true);
    try {
      const range = resolveRange();
      const blob = await exportUsageMonitoringReport({ ...range, format });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `aarogyadamu-usage-report.${format}`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 30000);
    } catch (err: any) {
      setError(err?.message || 'Unable to export usage report.');
    } finally {
      setExporting(false);
    }
  };

  return (
    <section aria-label="Owner Usage Monitoring Dashboard" className="space-y-6">
      <div className="flex flex-col gap-4 rounded-2xl border border-slate-200 bg-white p-6 shadow-xs lg:flex-row lg:items-center lg:justify-between">
        <div>
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-5 w-5 text-teal-700" />
            <h1 className="text-xl font-bold text-slate-900">Owner Usage &amp; Telemetry Monitor</h1>
          </div>
          <p className="mt-1 text-sm text-slate-600">
            Practice OWNER-only operational analytics using pseudonymous identifiers (zero patient PHI).
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {([7, 30, 90] as const).map((days) => (
            <button
              key={days}
              type="button"
              onClick={() => {
                setCustomStart('');
                setCustomEnd('');
                setDaysPreset(days);
              }}
              className={`rounded-lg border px-3 py-1.5 text-xs font-semibold transition-colors ${
                !customStart && daysPreset === days
                  ? 'border-teal-700 bg-teal-700 text-white'
                  : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
              }`}
            >
              Last {days}d
            </button>
          ))}
          <input
            type="date"
            aria-label="Start date"
            value={customStart}
            onChange={(e) => setCustomStart(e.target.value)}
            className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs text-slate-700"
          />
          <input
            type="date"
            aria-label="End date"
            value={customEnd}
            onChange={(e) => setCustomEnd(e.target.value)}
            className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs text-slate-700"
          />
          <button
            type="button"
            onClick={() => void loadSummary()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
          <button
            type="button"
            onClick={() => void handleExport('csv')}
            disabled={exporting || !summary}
            className="inline-flex items-center gap-1.5 rounded-lg bg-teal-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-teal-800 disabled:opacity-50"
          >
            <Download className="h-3.5 w-3.5" />
            Export CSV
          </button>
          <button
            type="button"
            onClick={() => void handleExport('json')}
            disabled={exporting || !summary}
            className="inline-flex items-center gap-1.5 rounded-lg border border-teal-700 px-3 py-1.5 text-xs font-semibold text-teal-800 hover:bg-teal-50 disabled:opacity-50"
          >
            Export JSON
          </button>
        </div>
      </div>

      {/* Section Tabs */}
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => setSection('DOCTOR')}
          className={`inline-flex items-center gap-2 rounded-xl px-4 py-2 text-sm font-semibold transition-colors ${
            section === 'DOCTOR'
              ? 'bg-[#101A2E] text-white'
              : 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
          }`}
        >
          <Stethoscope className="h-4 w-4" />
          Doctor Usage
        </button>
        <button
          type="button"
          onClick={() => setSection('PATIENT')}
          className={`inline-flex items-center gap-2 rounded-xl px-4 py-2 text-sm font-semibold transition-colors ${
            section === 'PATIENT'
              ? 'bg-[#101A2E] text-white'
              : 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
          }`}
        >
          <Users className="h-4 w-4" />
          Patient Usage
        </button>
        <button
          type="button"
          onClick={() => setSection('ANDROID')}
          className={`inline-flex items-center gap-2 rounded-xl px-4 py-2 text-sm font-semibold transition-colors ${
            section === 'ANDROID'
              ? 'bg-[#101A2E] text-white'
              : 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
          }`}
        >
          <Smartphone className="h-4 w-4" />
          Android App Usage
        </button>
      </div>

      {error && (
        <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800">
          {error}
        </div>
      )}

      {loading && !summary && (
        <div className="rounded-xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500">
          Loading real practice usage telemetry…
        </div>
      )}

      {summary && section === 'DOCTOR' && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
            <MetricCard label="Registered Doctors" value={summary.doctorUsage.registeredDoctors} />
            <MetricCard label="Portal Visits" value={summary.doctorUsage.portalVisits} />
            <MetricCard label="Successful Logins" value={summary.doctorUsage.successfulLogins} />
            <MetricCard label="Failed Logins" value={summary.doctorUsage.failedLogins} />
            <MetricCard label="Active Token Sessions" value={summary.doctorUsage.activeTokenSessions} />
            <MetricCard label="Assigned Patients" value={summary.doctorUsage.assignedPatientCount} />
            <MetricCard label="Records Opened" value={summary.doctorUsage.patientRecordsOpened} />
            <MetricCard label="Reports Uploaded / Reviewed" value={`${summary.doctorUsage.reportsUploaded} / ${summary.doctorUsage.reportsReviewed}`} />
            <MetricCard label="Doctor Notes Created" value={summary.doctorUsage.doctorNotesCreated} />
            <MetricCard label="Logout Events" value={summary.doctorUsage.logoutCount} />
            <MetricCard label="Avg Session Duration" value={formatMs(summary.doctorUsage.avgSessionDurationMs)} />
            <MetricCard label="Last Successful Login" value={formatDateTime(summary.doctorUsage.lastSuccessfulLoginAt)} />
          </div>
          <TrendTable title="Doctor Login Success & Failure Trend" points={summary.doctorUsage.loginTrend} />
        </div>
      )}

      {summary && section === 'PATIENT' && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
            <MetricCard label="Registered Patients" value={summary.patientUsage.registeredPatients} />
            <MetricCard label="Portal / App Opens" value={summary.patientUsage.portalOpens} />
            <MetricCard label="Successful Logins" value={summary.patientUsage.successfulLogins} />
            <MetricCard label="Failed Logins" value={summary.patientUsage.failedLogins} />
            <MetricCard label="Active Token Sessions" value={summary.patientUsage.activeTokenSessions} />
            <MetricCard label="Dashboard Opens" value={summary.patientUsage.healthDashboardOpens} />
            <MetricCard label="Reports Viewed" value={summary.patientUsage.medicalReportsViewed} />
            <MetricCard label="Reports Downloaded" value={summary.patientUsage.reportsDownloaded} />
            <MetricCard label="Observations Added" value={summary.patientUsage.healthObservationsAdded} />
            <MetricCard label="Medicines Accesses" value={summary.patientUsage.medicinesInventoryAccesses} />
            <MetricCard label="Avg Session Duration" value={formatMs(summary.patientUsage.avgSessionDurationMs)} />
            <MetricCard label="Last Active Time" value={formatDateTime(summary.patientUsage.lastActiveAt)} />
          </div>
          <TrendTable title="Patient Login Success & Failure Trend" points={summary.patientUsage.loginTrend} />
        </div>
      )}

      {summary && section === 'ANDROID' && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
            <MetricCard label="Tracked APK Downloads" value={summary.androidUsage.apkDownloads} />
            <MetricCard label="First-Open Observations" value={summary.androidUsage.firstOpenObservations} />
            <MetricCard label="Daily Active Devices" value={summary.androidUsage.dailyActiveDevices} />
            <MetricCard label="Monthly Active Devices" value={summary.androidUsage.monthlyActiveDevices} />
            <MetricCard label="Crashes Reported" value={summary.androidUsage.crashes} />
            <MetricCard label="Avg / P95 Startup" value={`${formatMs(summary.androidUsage.avgStartupTimeMs)} / ${formatMs(summary.androidUsage.p95StartupTimeMs)}`} />
            <MetricCard label="Avg / P95 Login Latency" value={`${formatMs(summary.androidUsage.avgLoginLatencyMs)} / ${formatMs(summary.androidUsage.p95LoginLatencyMs)}`} />
            <MetricCard label="Last Successful Sync" value={formatDateTime(summary.androidUsage.lastSuccessfulSyncAt)} />
          </div>

          <div className="grid gap-4 md:grid-cols-2">
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <h3 className="flex items-center gap-2 text-sm font-bold text-slate-900">
                <Activity className="h-4 w-4 text-teal-700" />
                App Version &amp; Android OS Distribution
              </h3>
              {summary.androidUsage.versionDistribution.length === 0 ? (
                <p className="mt-3 text-xs text-slate-500">No Android device telemetry recorded in this window.</p>
              ) : (
                <table className="mt-3 w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 text-slate-500">
                      <th className="py-1.5">App Version</th>
                      <th className="py-1.5">Android OS</th>
                      <th className="py-1.5">Devices</th>
                      <th className="py-1.5">Events</th>
                    </tr>
                  </thead>
                  <tbody>
                    {summary.androidUsage.versionDistribution.map((row) => (
                      <tr key={`${row.appVersion}-${row.osVersion}`} className="border-b border-slate-100">
                        <td className="py-1.5 font-medium text-slate-800">{row.appVersion}</td>
                        <td className="py-1.5 text-slate-600">{row.osVersion}</td>
                        <td className="py-1.5 text-slate-700">{row.uniqueDevices}</td>
                        <td className="py-1.5 text-slate-700">{row.eventCount}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>

            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <h3 className="flex items-center gap-2 text-sm font-bold text-slate-900">
                <AlertTriangle className="h-4 w-4 text-amber-600" />
                Crash Summary (Non-PHI Error Categories)
              </h3>
              {summary.androidUsage.crashCategories.length === 0 ? (
                <p className="mt-3 text-xs text-slate-500">No crashes reported in this window.</p>
              ) : (
                <ul className="mt-3 space-y-1.5 text-xs">
                  {summary.androidUsage.crashCategories.map((c) => (
                    <li key={c.category} className="flex justify-between rounded bg-slate-50 px-3 py-1.5">
                      <span className="font-mono text-slate-800">{c.category}</span>
                      <span className="font-bold text-rose-700">{c.count}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </div>
      )}

      {summary && (
        <aside className="rounded-xl border border-teal-200 bg-teal-50/70 p-4 text-xs text-teal-950">
          <p className="font-bold">Measurement Semantics &amp; Privacy Guarantees</p>
          <ul className="mt-1.5 list-disc space-y-1 pl-4">
            {summary.semanticsNotes.map((note) => (
              <li key={note}>{note}</li>
            ))}
          </ul>
        </aside>
      )}
    </section>
  );
};

const MetricCard: FC<{ label: string; value: string | number }> = ({ label, value }) => (
  <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs">
    <p className="text-xs font-medium text-slate-500">{label}</p>
    <p className="mt-1.5 text-lg font-bold text-slate-900">{value}</p>
  </div>
);

const TrendTable: FC<{ title: string; points: Array<{ date: string; successCount: number; failureCount: number }> }> = ({
  title,
  points,
}) => {
  const nonEmpty = points.filter((p) => p.successCount > 0 || p.failureCount > 0);
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-4">
      <h3 className="text-sm font-bold text-slate-900">{title}</h3>
      {nonEmpty.length === 0 ? (
        <p className="mt-2 text-xs text-slate-500">No login events recorded in selected date range.</p>
      ) : (
        <table className="mt-3 w-full text-left text-xs">
          <thead>
            <tr className="border-b border-slate-200 text-slate-500">
              <th className="py-1.5">Date (UTC)</th>
              <th className="py-1.5">Successful</th>
              <th className="py-1.5">Failed</th>
            </tr>
          </thead>
          <tbody>
            {nonEmpty.slice(-14).map((p) => (
              <tr key={p.date} className="border-b border-slate-100">
                <td className="py-1.5 font-mono text-slate-700">{p.date}</td>
                <td className="py-1.5 font-semibold text-emerald-700">{p.successCount}</td>
                <td className="py-1.5 font-semibold text-rose-700">{p.failureCount}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
};

