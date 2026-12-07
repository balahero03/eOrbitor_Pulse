'use client';

import { useState, useEffect } from 'react';
import { InlineLoader } from '@/components/BrandedLoader';
import { istToday, shiftIstDate } from '@/lib/istDate';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useRequireRole } from '@/lib/hooks/useRequireRole';
import { UserIcon, UsersIcon, ArrowDownTrayIcon } from '@heroicons/react/24/outline';
import SearchableSelect from '@/components/SearchableSelect';
import { readFilterCookie, saveFilterCookie } from '@/lib/filterCookies';
import { generatePersonalReportExcel, generateTeamReportExcel } from '@/lib/excel-export';

interface RecentReport {
  id: string;
  type: string;
  targetName?: string | null;
  generatedAt: string;
  startDate: string;
  endDate: string;
}

interface UserOption {
  id: string;
  firstName: string;
  lastName: string;
  role: string;
}

type ReportType = 'personal' | 'team';
type QuickFilter = { label: string; days?: number; ytd?: boolean; today?: boolean; thisMonth?: boolean };

const REPORTS_COOKIE = 'eorbitor_reports_prefs';

const REPORT_TYPES: { value: ReportType; label: string; description: string; icon: any }[] = [
  { value: 'personal', label: 'Individual Lead & Sales Report', description: 'Leads created, each lead value, success/failure summary & activity', icon: UserIcon },
  { value: 'team', label: 'Team Lead & Sales Report', description: 'Team-wide lead counts, per-rep breakdown & all lead values', icon: UsersIcon },
];

const QUICK_FILTERS: QuickFilter[] = [
  { label: 'Today', today: true },
  { label: 'Last 7 Days', days: 7 },
  { label: 'Last 30 Days', days: 30 },
  { label: 'Last 90 Days', days: 90 },
  { label: 'This Month', thisMonth: true },
  { label: 'Year-to-Date', ytd: true },
];

const MANAGER_ROLES = ['BACKEND_TEAM', 'ADMIN', 'SUPER_ADMIN'];


export default function ReportsPage() {
  const router = useRouter();
  // Reports are admin-only; managers and sales execs are redirected away.
  useRequireRole(['SUPER_ADMIN', 'ADMIN']);

  const [reportType, setReportType] = useState<ReportType>('personal');
  const [selectedUserId, setSelectedUserId] = useState('');
  const [users, setUsers] = useState<UserOption[]>([]);
  const [currentUser, setCurrentUser] = useState<UserOption | null>(null);
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [recentReports, setRecentReports] = useState<RecentReport[]>([]);
  const [loadingInit, setLoadingInit] = useState(true);
  const [generating, setGenerating] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [error, setError] = useState('');
  const [activeFilter, setActiveFilter] = useState('Last 30 Days');
  const [prefsHydrated, setPrefsHydrated] = useState(false);

  useEffect(() => {
    const today = istToday();
    const defaults = {
      reportType: 'personal',
      selectedUserId: '',
      activeFilter: 'Last 30 Days',
      startDate: shiftIstDate(today, -30),
      endDate: today,
    };
    const saved = readFilterCookie(REPORTS_COOKIE, defaults);
    setReportType(saved.reportType === 'team' ? 'team' : 'personal');
    if (saved.selectedUserId) setSelectedUserId(saved.selectedUserId);
    setActiveFilter(saved.activeFilter);
    setStartDate(saved.startDate || defaults.startDate);
    setEndDate(saved.endDate || defaults.endDate);
    setPrefsHydrated(true);
  }, []);

  useEffect(() => {
    if (!prefsHydrated) return;
    saveFilterCookie(REPORTS_COOKIE, {
      reportType,
      selectedUserId,
      activeFilter,
      startDate,
      endDate,
    });
  }, [reportType, selectedUserId, activeFilter, startDate, endDate, prefsHydrated]);

  useEffect(() => {
    const init = async () => {
      try {
        const token = localStorage.getItem('token');
        const headers = { Authorization: `Bearer ${token}` };

        const [meRes, usersRes, reportsRes] = await Promise.all([
          fetch('/api/auth/me', { headers }),
          fetch('/api/users?active=true', { headers }),
          fetch('/api/reports/recent', { headers }),
        ]);

        if (meRes.ok) {
          const me = await meRes.json();
          setCurrentUser(me);
          setSelectedUserId((prev) => prev || me.id);
        }

        if (usersRes.ok) {
          const data = await usersRes.json();
          const list: UserOption[] = Array.isArray(data) ? data : (data.users ?? []);
          setUsers(list);
        }

        if (reportsRes.ok) {
          setRecentReports(await reportsRes.json());
        }
      } catch (e) {
        console.error('Init error:', e);
      } finally {
        setLoadingInit(false);
      }
    };
    init();
  }, []);

  // Ranges are built by shifting IST calendar dates rather than by doing
  // arithmetic on Date objects and rendering them with toISOString(). The old
  // form mixed the two: `new Date(today.getFullYear(), 0, 1)` is local
  // midnight on 1 January, and toISOString() then reported that instant in
  // UTC — which for any IST user is 31 December. Year-to-Date silently began
  // in the previous year, every time, at every hour of the day.
  const applyQuickFilter = (filter: QuickFilter) => {
    const today = istToday();
    setActiveFilter(filter.label);
    if (filter.today) {
      setStartDate(today);
    } else if (filter.thisMonth) {
      setStartDate(`${today.slice(0, 7)}-01`);
    } else if (filter.ytd) {
      setStartDate(`${today.slice(0, 4)}-01-01`);
    } else if (filter.days) {
      setStartDate(shiftIstDate(today, -filter.days));
    }
    setEndDate(today);
  };

  const resetPreferences = () => {
    const today = istToday();
    setReportType('personal');
    if (currentUser) setSelectedUserId(currentUser.id);
    setActiveFilter('Last 30 Days');
    setStartDate(shiftIstDate(today, -30));
    setEndDate(today);
    setError('');
  };

  const fetchGeneratedReport = async () => {
    const token = localStorage.getItem('token');
    const params = new URLSearchParams({ startDate, endDate });

    let endpoint = '';
    if (reportType === 'personal') {
      endpoint = '/api/reports/personal';
      params.set('userId', selectedUserId);
    } else {
      endpoint = '/api/reports/team';
      params.set('managerId', selectedUserId);
    }

    const res = await fetch(`${endpoint}?${params.toString()}`, {
      headers: { Authorization: `Bearer ${token}` },
    });

    const json = await res.json();
    if (!res.ok) {
      throw new Error(json.message ?? 'Failed to generate report');
    }
    return json;
  };

  const handleGenerate = async () => {
    setError('');
    if (!startDate || !endDate) {
      setError('Please select a date range.');
      return;
    }

    setGenerating(true);
    try {
      const json = await fetchGeneratedReport();
      router.push(`/reports/${json.id}`);
    } catch (e: any) {
      setError(e.message ?? 'Unexpected error');
    } finally {
      setGenerating(false);
    }
  };

  const handleDirectDownload = async () => {
    setError('');
    if (!startDate || !endDate) {
      setError('Please select a date range.');
      return;
    }

    setDownloading(true);
    try {
      const json = await fetchGeneratedReport();
      const buffer = reportType === 'personal'
        ? await generatePersonalReportExcel({
            user: json.user,
            period: json.period,
            metrics: json.metrics,
            topDeals: json.topDeals,
          })
        : await generateTeamReportExcel({
            manager: json.manager,
            period: json.period,
            teamSize: json.teamSize,
            metrics: json.metrics,
          });

      const blob = new Blob([new Uint8Array(buffer)], {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      const slug = (reportType === 'personal' ? json.user?.name : json.manager?.name || 'team')
        .replace(/\s+/g, '-');
      link.download = `${reportType}-report-${slug}-${startDate}.xlsx`;
      link.click();
      URL.revokeObjectURL(url);
    } catch (e: any) {
      setError(e.message ?? 'Failed to download Excel');
    } finally {
      setDownloading(false);
    }
  };

  const isManager = currentUser && MANAGER_ROLES.includes(currentUser.role);
  const showUserPicker = (reportType === 'personal' || reportType === 'team') && isManager;

  return (
    <div className="min-h-screen bg-gray-50 p-3 sm:p-6">
      <div className="max-w-6xl mx-auto">

        {/* Page header */}
        <div className="bg-white p-3 sm:p-4 rounded-xl border border-gray-100 shadow-sm mb-3 sm:mb-5">
          <h1 className="text-lg sm:text-2xl font-bold text-gray-900">Sales Reports</h1>
          <p className="text-xs sm:text-sm text-gray-500 mt-0.5">Generate detailed performance reports with custom date ranges</p>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-3 sm:gap-6">

          {/* ── Generate Form ── */}
          <div className="lg:col-span-2">
            <div className="bg-white rounded-xl shadow-sm border border-gray-200 p-3.5 sm:p-6">
              <div className="flex items-center justify-between mb-5">
                <h2 className="text-base font-semibold text-gray-800">Generate New Report</h2>
                <button
                  type="button"
                  onClick={resetPreferences}
                  className="text-xs text-gray-500 hover:text-blue-600 underline"
                >
                  Reset defaults
                </button>
              </div>

              {/* Report type */}
              <div className="mb-6">
                <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide mb-3">Report Type</p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {REPORT_TYPES.map(rt => (
                    <button
                      key={rt.value}
                      onClick={() => setReportType(rt.value)}
                      className={`p-3 rounded-lg border-2 text-left transition-all ${
                        reportType === rt.value
                          ? 'border-blue-500 bg-blue-50'
                          : 'border-gray-200 hover:border-gray-300 bg-white'
                      }`}
                    >
                      <rt.icon className={`h-6 w-6 mb-2 ${
                        reportType === rt.value ? 'text-blue-500' : 'text-gray-400'
                      }`} />
                      <p className="text-sm font-semibold text-gray-800">{rt.label}</p>
                      <p className="text-xs text-gray-500 mt-0.5">{rt.description}</p>
                    </button>
                  ))}
                </div>
              </div>

              {/* User picker (managers only) */}
              {showUserPicker && (
                <div className="mb-6">
                  <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide mb-2">
                    {reportType === 'team' ? 'Viewing as Manager' : 'Select User'}
                  </p>
                  <SearchableSelect
                    value={selectedUserId}
                    onChange={setSelectedUserId}
                    placeholder="Select a user…"
                    options={users.map(u => ({ value: u.id, label: `${u.firstName} ${u.lastName}`, sublabel: u.role }))}
                  />
                </div>
              )}

              {/* Quick date filters */}
              <div className="mb-5">
                <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide mb-2">Quick Filters</p>
                <div className="flex flex-wrap gap-2">
                  {QUICK_FILTERS.map(f => (
                    <button
                      key={f.label}
                      onClick={() => applyQuickFilter(f)}
                      className={`px-3 py-1.5 rounded-full text-xs font-medium transition-colors ${
                        activeFilter === f.label
                          ? 'bg-blue-600 text-white'
                          : 'bg-gray-100 text-gray-700 hover:bg-gray-200'
                      }`}
                    >
                      {f.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Custom date range */}
              <div className="mb-6">
                <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide mb-2">Custom Range</p>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="text-xs text-gray-500 mb-1 block">From</label>
                    <input
                      type="date"
                      value={startDate}
                      onChange={e => { setStartDate(e.target.value); setActiveFilter(''); }}
                      className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm text-gray-800 focus:outline-none focus:ring-2 focus:ring-blue-500"
                    />
                  </div>
                  <div>
                    <label className="text-xs text-gray-500 mb-1 block">To</label>
                    <input
                      type="date"
                      value={endDate}
                      onChange={e => { setEndDate(e.target.value); setActiveFilter(''); }}
                      className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm text-gray-800 focus:outline-none focus:ring-2 focus:ring-blue-500"
                    />
                  </div>
                </div>
              </div>

              {error && (
                <div className="mb-4 px-4 py-3 bg-red-50 border border-red-200 rounded-lg text-sm text-red-700">
                  {error}
                </div>
              )}

              {/* Selection summary */}
              {startDate && endDate && (
                <div className="mb-4 px-3.5 py-2.5 bg-gray-50 border border-gray-200 rounded-lg text-xs text-gray-600 flex flex-wrap items-center justify-between gap-2">
                  <span>
                    <strong className="text-gray-800">
                      {reportType === 'personal' ? 'Individual' : 'Team'}
                    </strong>
                    {' · '}
                    {users.find((u) => u.id === selectedUserId)
                      ? `${users.find((u) => u.id === selectedUserId)!.firstName} ${users.find((u) => u.id === selectedUserId)!.lastName}`.trim()
                      : 'Current User'}
                  </span>
                  <span className="font-mono text-gray-500">{startDate} → {endDate}</span>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <button
                  onClick={handleGenerate}
                  disabled={generating || downloading || loadingInit || !startDate || !endDate}
                  className="w-full py-3 bg-blue-600 hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed text-white text-sm font-semibold rounded-lg transition-colors"
                >
                  {generating ? (
                    <span className="flex items-center justify-center gap-2">
                      <span className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin" />
                      Generating…
                    </span>
                  ) : (
                    'Generate & View Report'
                  )}
                </button>

                <button
                  onClick={handleDirectDownload}
                  disabled={generating || downloading || loadingInit || !startDate || !endDate}
                  className="w-full py-3 bg-green-600 hover:bg-green-700 disabled:opacity-50 disabled:cursor-not-allowed text-white text-sm font-semibold rounded-lg transition-colors flex items-center justify-center gap-2"
                >
                  {downloading ? (
                    <>
                      <span className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin" />
                      Exporting…
                    </>
                  ) : (
                    <>
                      <ArrowDownTrayIcon className="w-4 h-4" />
                      Download Excel
                    </>
                  )}
                </button>
              </div>
            </div>
          </div>

          {/* ── Recent Reports sidebar ── */}
          <div className="lg:col-span-1 space-y-4">
            <div className="bg-white rounded-xl shadow-sm border border-gray-200 p-5">
              <h3 className="text-sm font-semibold text-gray-800 mb-4">Recent Reports</h3>
              {loadingInit ? (
                <InlineLoader size="sm" />
              ) : recentReports.length === 0 ? (
                <p className="text-sm text-gray-400 text-center py-6">No reports yet</p>
              ) : (
                <div className="space-y-2">
                  {recentReports.map(r => (
                    <Link
                      key={r.id}
                      href={`/reports/${r.id}`}
                      className="block p-3 rounded-lg border border-gray-200 hover:border-blue-300 hover:bg-blue-50 transition-all group"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full flex-shrink-0 ${
                            r.type === 'PERSONAL' ? 'bg-blue-100 text-blue-700' :
                            r.type === 'TEAM' ? 'bg-green-100 text-green-700' :
                            'bg-purple-100 text-purple-700'
                          }`}>
                            {r.type}
                          </span>
                          {r.targetName && (
                            <span className="text-xs font-semibold text-gray-800 truncate">
                              {r.targetName}
                            </span>
                          )}
                        </div>
                        <span className="text-xs text-gray-400 group-hover:text-blue-500 flex-shrink-0">View →</span>
                      </div>
                      <p className="text-xs text-gray-500 mt-1.5">
                        {new Date(r.startDate).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}
                        {' – '}
                        {new Date(r.endDate).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })}
                      </p>
                    </Link>
                  ))}
                </div>
              )}
            </div>

            {/* Tips card */}
            <div className="bg-blue-50 border border-blue-100 rounded-xl p-4">
              <p className="text-xs font-semibold text-blue-800 mb-2">What&apos;s Included</p>
              <ul className="text-xs text-blue-700 space-y-1.5 list-disc list-inside">
                <li>Total leads created, Success, Failure &amp; Active counts</li>
                <li>Individual lead quote values &amp; outcome status</li>
                <li>One-click Excel download with full lead breakdown</li>
              </ul>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
