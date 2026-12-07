'use client';

import { useState, useEffect, useCallback } from 'react';
import { istToday, shiftIstDate } from '@/lib/istDate';
import { useDelayedFlag } from '@/lib/hooks/useDelayedFlag';
import Link from 'next/link';
import { FollowUpIcon, MenuIcon, CalendarIcon, ClipboardIcon, CheckGlyph } from '@/components/icons';
import LiveSearchDropdown, { highlightMatch } from '@/components/LiveSearchDropdown';
import { useConfirm } from '@/components/ConfirmDialog';
import PageContainer from '@/components/PageContainer';
import { buttonClasses } from '@/components/Button';
import PageHeader from '@/components/PageHeader';
import { InlineLoader } from '@/components/BrandedLoader';
import { useCookieState } from '@/lib/hooks/useCookieState';

interface FollowUp {
  id: string;
  type: string;
  scheduledDate: string;
  actualDate?: string;
  durationMinutes?: number;
  notes?: string;
  outcome?: string;
  deal: { id: string; dealName: string; customer: { companyName: string } };
  lead?: { id: string; name: string; company?: string };
  createdBy: { id: string; firstName: string; lastName: string };
  createdAt: string;
}


const fmtDate = (d: string) =>
  new Date(d).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });

const fmtTime = (d: string) =>
  new Date(d).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: false });

const isOverdue = (d: string, done: boolean) => !done && new Date(d) < new Date();
const isToday = (d: string) => new Date(d).toDateString() === new Date().toDateString();
const isTomorrow = (d: string) => {
  const tmr = new Date(); tmr.setDate(tmr.getDate() + 1);
  return new Date(d).toDateString() === tmr.toDateString();
};

// IST calendar dates. These drive the "Due Today / Tomorrow / This Week"
// filters, and toISOString() returns the UTC date — so between midnight and
// 05:30 IST "Due Today" fetched yesterday's follow-ups, and the badge counted
// them. The old tomorrow/week forms were worse still: they advanced a *local*
// Date and then rendered it in UTC, mixing the two clocks in one expression.
const todayStr = () => istToday();
const tomorrowStr = () => shiftIstDate(istToday(), 1);
const weekEndStr = () => shiftIstDate(istToday(), 6);

export default function FollowUpsPage() {
  const confirm = useConfirm();
  const [currentUser, setCurrentUser] = useState<any>(null);
  const [followUps, setFollowUps] = useState<FollowUp[]>([]);
  const [pagination, setPagination] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  // `loading` gates only the first paint; `refreshing` covers every later
  // fetch so a type/status/date filter change dims the current rows instead
  // of replacing them with a spinner.
  const [refreshing, setRefreshing] = useState(false);
  // Only actually dims the list once the fetch has been running for 150ms —
  // see lib/hooks/useDelayedFlag.ts. Without this, a fast API response
  // reverses the opacity transition before it ever finishes animating, which
  // reads as a one-frame flicker rather than a fade.
  const showRefreshing = useDelayedFlag(refreshing);
  const [tabCounts, setTabCounts] = useState({ today: 0, overdue: 0 });

  // Filters & view state persisted in cookie
  const [savedState, setSavedState, hydrated] = useCookieState('eorbitor_followups_state', {
    page: 1,
    search: '',
    type: '',
    status: '',
    fromDate: '',
    toDate: '',
    quickFilter: '',
    viewMode: 'list' as 'list' | 'calendar',
  });
  const page = savedState.page;
  const search = savedState.search;
  const type = savedState.type;
  const status = savedState.status;
  const fromDate = savedState.fromDate;
  const toDate = savedState.toDate;
  const quickFilter = savedState.quickFilter;
  const viewMode = savedState.viewMode;
  const setPage = (v: number | ((p: number) => number)) =>
    setSavedState((s) => ({ ...s, page: typeof v === 'function' ? v(s.page) : v }));
  const setSearch = (v: string) => setSavedState((s) => ({ ...s, search: v }));
  const setType = (v: string) => setSavedState((s) => ({ ...s, type: v }));
  const setStatus = (v: string) => setSavedState((s) => ({ ...s, status: v }));
  const setFromDate = (v: string) => setSavedState((s) => ({ ...s, fromDate: v }));
  const setToDate = (v: string) => setSavedState((s) => ({ ...s, toDate: v }));
  const setQuickFilter = (v: string) => setSavedState((s) => ({ ...s, quickFilter: v }));
  const setViewMode = (v: 'list' | 'calendar') => setSavedState((s) => ({ ...s, viewMode: v }));

  // Calendar
  const [showFilters, setShowFilters] = useState(false);
  const [calendarMonth, setCalendarMonth] = useState(new Date());

  const resetPage = () => setPage(1);

  const applyQuick = (key: string) => {
    setQuickFilter(key);
    setStatus('');
    if (key === 'today') {
      setFromDate(todayStr()); setToDate(todayStr());
    } else if (key === 'tomorrow') {
      setFromDate(tomorrowStr()); setToDate(tomorrowStr());
    } else if (key === 'this_week') {
      setFromDate(todayStr()); setToDate(weekEndStr());
    } else if (key === 'overdue') {
      setFromDate(''); setToDate(''); setStatus('overdue');
    } else {
      setFromDate(''); setToDate('');
    }
    resetPage();
  };

  const clearFilters = () => {
    setSearch(''); setType(''); setStatus('');
    setFromDate(''); setToDate(''); setQuickFilter('');
    setPage(1);
  };

  const fetchFollowUpSuggestions = useCallback(async (query: string): Promise<FollowUp[]> => {
    const token = localStorage.getItem('token');
    const params = new URLSearchParams({ search: query, page: '1', limit: '8' });
    const res = await fetch(`/api/followups?${params}`, { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) throw new Error('Search failed');
    const data = await res.json();
    return (data.followUps || []) as FollowUp[];
  }, []);

  const renderFollowUpSuggestion = (f: FollowUp, query: string) => {
    const who = f.deal?.customer?.companyName || f.lead?.name || f.lead?.company || '—';
    return (
      <div className="min-w-0">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <FollowUpIcon type={f.type} className="w-3.5 h-3.5 flex-shrink-0" />
            <span className="text-sm font-semibold text-gray-900 truncate">{highlightMatch(who, query)}</span>
          </div>
          <span className="flex-shrink-0 text-[10px] px-1.5 py-0.5 rounded-full bg-gray-100 text-gray-600 font-medium">
            {f.type.replace('_', ' ')}
          </span>
        </div>
        <p className="text-xs text-gray-500 mt-0.5 truncate">
          {f.deal?.dealName ? <>{highlightMatch(f.deal.dealName, query)} · </> : null}
          {fmtDate(f.scheduledDate)}
          {f.notes ? <> · {highlightMatch(f.notes, query)}</> : null}
        </p>
      </div>
    );
  };

  const fetchFollowUps = useCallback(async () => {
    setRefreshing(true);
    try {
      const token = localStorage.getItem('token');
      const params = new URLSearchParams({ page: page.toString(), limit: '50' });
      if (type) params.set('type', type);
      if (status) params.set('status', status);
      if (fromDate) params.set('fromDate', fromDate);
      if (toDate) params.set('toDate', toDate);
      if (search) params.set('search', search);

      const res = await fetch(`/api/followups?${params}`, {
        headers: { Authorization: `Bearer ${localStorage.getItem('token')}` },
      });
      if (!res.ok) throw new Error();
      const data = await res.json();
      setFollowUps(data.followUps);
      setPagination(data.pagination);
    } catch { } finally { setLoading(false); setRefreshing(false); }
  }, [page, type, status, fromDate, toDate, search]);

  useEffect(() => {
    if (!hydrated) return;
    fetchFollowUps();
  }, [fetchFollowUps, hydrated]);

  const fetchCounts = useCallback(async () => {
    try {
      const headers = { Authorization: `Bearer ${localStorage.getItem('token')}` };
      const [todayRes, overdueRes] = await Promise.all([
        fetch(`/api/followups?fromDate=${todayStr()}&toDate=${todayStr()}&limit=1`, { headers }).then(r => r.ok ? r.json() : { pagination: { total: 0 } }),
        fetch(`/api/followups?status=overdue&limit=1`, { headers }).then(r => r.ok ? r.json() : { pagination: { total: 0 } }),
      ]);
      setTabCounts({ today: todayRes.pagination.total, overdue: overdueRes.pagination.total });
    } catch { /* non-critical */ }
  }, []);

  useEffect(() => { fetchCounts(); }, [fetchCounts]);

  useEffect(() => {
    fetch('/api/auth/me', {
      headers: { Authorization: `Bearer ${localStorage.getItem('token')}` }
    })
      .then(r => r.ok ? r.json() : null)
      .then(u => setCurrentUser(u));
  }, []);

  const handleDelete = async (id: string) => {
    if (!(await confirm('This follow-up will be permanently deleted.', { title: 'Delete this follow-up?', danger: true }))) return;
    const res = await fetch(`/api/followups/${id}`, { method: 'DELETE', headers: { Authorization: `Bearer ${localStorage.getItem('token')}` } });
    if (res.ok) { setFollowUps(prev => prev.filter(f => f.id !== id)); fetchCounts(); }
  };

  // Calendar helpers
  const getFollowUpsForDate = (date: Date) =>
    followUps.filter(f => new Date(f.scheduledDate).toDateString() === date.toDateString());

  const renderCalendar = () => {
    const daysInMonth = new Date(calendarMonth.getFullYear(), calendarMonth.getMonth() + 1, 0).getDate();
    const firstDay = new Date(calendarMonth.getFullYear(), calendarMonth.getMonth(), 1).getDay();
    const cells = [];
    for (let i = 0; i < firstDay; i++) cells.push(<div key={`e${i}`} className="bg-gray-50 h-24" />);
    for (let d = 1; d <= daysInMonth; d++) {
      const date = new Date(calendarMonth.getFullYear(), calendarMonth.getMonth(), d);
      const fups = getFollowUpsForDate(date);
      const today = date.toDateString() === new Date().toDateString();
      cells.push(
        <div key={d} className={`border border-gray-100 h-24 p-1.5 ${today ? 'bg-blue-50' : 'hover:bg-gray-50'}`}>
          <p className={`text-xs font-bold mb-1 ${today ? 'text-blue-700' : 'text-gray-600'}`}>{d}</p>
          <div className="space-y-0.5">
            {fups.slice(0, 2).map(f => (
              <Link key={f.id} href={`/followups/${f.id}`} title={`${f.deal.customer.companyName} — ${fmtTime(f.scheduledDate)}`}
                className={`block text-[10px] px-1 py-0.5 rounded truncate hover:opacity-85 transition-opacity ${isOverdue(f.scheduledDate, !!f.actualDate) ? 'bg-red-100 text-red-700' : 'bg-blue-50 text-blue-700'}`}>
                <span className="inline-flex items-center gap-1"><FollowUpIcon type={f.type} className="w-3.5 h-3.5" /> {f.deal.customer.companyName}</span>
              </Link>
            ))}
            {fups.length > 2 && <p className="text-[10px] text-gray-400">+{fups.length - 2} more</p>}
          </div>
        </div>
      );
    }
    return cells;
  };

  const hasFilters = search || type || status || fromDate || toDate;

  return (
    <PageContainer>
      {/* Header */}
      <PageHeader
        title="Follow-ups"
        subtitle="Track all scheduled follow-up activities"
        actions={
          <Link href="/followups/new" className={buttonClasses()}>
            <span className="sm:hidden">+ Schedule</span>
            <span className="hidden sm:inline">+ Schedule Follow-up</span>
          </Link>
        }
      />

      {/* Quick filter chips */}
      <div className="flex gap-2 overflow-x-auto pt-2 pb-2 px-1 -mx-1 whitespace-nowrap scrollbar-none">
        {[
          { key: '', label: 'All' },
          { key: 'today', label: 'Today' },
          { key: 'tomorrow', label: 'Tomorrow' },
          { key: 'this_week', label: 'This Week' },
          { key: 'overdue', label: 'Overdue' },
        ].map(q => (
          <button key={q.key} onClick={() => applyQuick(q.key)}
            className={`filter-pill px-3.5 py-1.5 rounded-full text-sm font-semibold border transition-all duration-200 ease-out ${quickFilter === q.key
              ? q.key === 'overdue'
                ? 'bg-red-600 text-white border-red-600 shadow-sm scale-[1.02] ring-2 ring-red-400/40'
                : 'bg-blue-600 text-white border-blue-600 shadow-sm scale-[1.02] ring-2 ring-blue-400/40'
              : 'bg-white text-gray-600 border-gray-200 hover:border-gray-300 hover:bg-gray-50/80 hover:text-gray-900'
              }`}>
            {q.label}
            {q.key === 'today' && tabCounts.today > 0 && (
              <span className={`ml-1.5 text-xs px-1.5 py-0.5 rounded-full transition-colors ${quickFilter === 'today' ? 'bg-white text-blue-700 font-bold' : 'bg-blue-100 text-blue-700'}`}>
                {tabCounts.today}
              </span>
            )}
            {q.key === 'overdue' && tabCounts.overdue > 0 && (
              <span className={`ml-1.5 text-xs px-1.5 py-0.5 rounded-full transition-colors ${quickFilter === 'overdue' ? 'bg-white text-red-600 font-bold' : 'bg-red-100 text-red-700'}`}>
                {tabCounts.overdue}
              </span>
            )}
          </button>
        ))}
      </div>

      {/* Filters + View toggle */}
      {/* One grid at every width rather than a grid that becomes a wrapping
          flex row at sm. The old row let each control keep its intrinsic
          width, so through the tablet range the four short filters wrapped
          into ragged, unaligned rows. Stepping the column count keeps every
          label on a shared baseline. */}
      {/* Search bar + filter toggle (Leads-style) */}
      <div className="bg-white rounded-xl border border-gray-200 shadow-sm p-3.5 sm:p-4 mb-4">
        <div className="flex flex-col sm:flex-row gap-2.5 sm:gap-3 items-stretch sm:items-center">
          <LiveSearchDropdown<FollowUp>
            value={search}
            onChange={(v) => { setSearch(v); resetPage(); }}
            onSearch={resetPage}
            fetchSuggestions={fetchFollowUpSuggestions}
            getKey={(f) => f.id}
            getHref={(f) => `/followups/${f.id}`}
            renderItem={renderFollowUpSuggestion}
            placeholder="Search by customer, lead, deal, notes, user..."
            ariaLabel="Search follow-ups"
            cacheKeyPrefix="followups"
            className="w-full sm:flex-1 min-w-0"
          />
          <div className="flex items-center gap-2 flex-shrink-0 justify-end">
            <button
              type="button"
              onClick={() => setShowFilters(f => !f)}
              className={`flex-1 sm:flex-initial flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-lg border text-xs sm:text-sm font-semibold transition-colors ${showFilters || Boolean(type || status || fromDate || toDate)
                  ? 'bg-blue-600 text-white border-blue-600'
                  : 'bg-white text-gray-700 border-gray-200 hover:border-gray-400 hover:bg-gray-50'
                }`}
            >
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 4a1 1 0 011-1h16a1 1 0 011 1v2a1 1 0 01-.293.707L13 13.414V19a1 1 0 01-.553.894l-4 2A1 1 0 017 21v-7.586L3.293 6.707A1 1 0 013 6V4z" />
              </svg>
              Filters
              {[type, status, fromDate, toDate].filter(Boolean).length > 0 && (
                <span className="bg-white text-blue-600 rounded-full w-4 h-4 flex items-center justify-center text-[10px] font-bold ml-0.5">
                  {[type, status, fromDate, toDate].filter(Boolean).length}
                </span>
              )}
            </button>
            <button
              type="button"
              onClick={resetPage}
              className="flex-1 sm:flex-initial px-4 py-2 bg-blue-600 text-white rounded-lg text-xs sm:text-sm font-semibold hover:bg-blue-700 transition-colors shadow-sm text-center"
            >
              Search
            </button>
            {hasFilters && (
              <button
                type="button"
                onClick={clearFilters}
                className="text-xs text-gray-500 hover:text-red-600 underline px-1"
              >
                Clear all
              </button>
            )}
          </div>
        </div>

        {/* Expanded filter panel */}
        {showFilters && (
          <div className="mt-4 pt-4 border-t border-gray-200 grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-3">
            <div>
              <label className="block text-xs font-semibold text-gray-500 uppercase mb-1">Type</label>
              <select value={type} onChange={e => { setType(e.target.value); resetPage(); }}
                className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 bg-white">
                <option value="">All Types</option>
                <option value="CALL">Call</option>
                <option value="EMAIL">Email</option>
                <option value="MEETING">Meeting</option>
                <option value="WHATSAPP">WhatsApp</option>
                <option value="SITE_VISIT">Site Visit</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-semibold text-gray-500 uppercase mb-1">Status</label>
              <select value={status} onChange={e => { setStatus(e.target.value); setQuickFilter(''); resetPage(); }}
                className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 bg-white">
                <option value="">All Status</option>
                <option value="pending">Pending</option>
                <option value="completed">Completed</option>
                <option value="overdue">Overdue</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-semibold text-gray-500 uppercase mb-1">From Date</label>
              <input type="date" value={fromDate} onChange={e => { setFromDate(e.target.value); setQuickFilter(''); resetPage(); }}
                className="w-full min-w-0 border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 bg-white" />
            </div>

            <div>
              <label className="block text-xs font-semibold text-gray-500 uppercase mb-1">To Date</label>
              <input type="date" value={toDate} onChange={e => { setToDate(e.target.value); setQuickFilter(''); resetPage(); }}
                className="w-full min-w-0 border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 bg-white" />
            </div>
          </div>
        )}
      </div>

      {/* View toggle — deliberately outside the filter panel. It chooses what
          you are looking at rather than narrowing it, so hiding it behind a
          collapsed "Filters" control on a phone would bury the only route to
          the calendar. */}
      <div className="flex gap-1 bg-gray-100 rounded-lg p-1 w-full sm:w-fit">
        <button onClick={() => setViewMode('list')}
          className={`flex-1 sm:flex-none justify-center px-3 py-1.5 text-sm rounded-md font-medium transition-colors inline-flex items-center gap-1.5 ${viewMode === 'list' ? 'bg-white shadow-sm text-gray-900' : 'text-gray-500 hover:text-gray-700'}`}>
          <MenuIcon className="w-4 h-4" /> List
        </button>
        <button onClick={() => setViewMode('calendar')}
          className={`flex-1 sm:flex-none justify-center px-3 py-1.5 text-sm rounded-md font-medium transition-colors inline-flex items-center gap-1.5 ${viewMode === 'calendar' ? 'bg-white shadow-sm text-gray-900' : 'text-gray-500 hover:text-gray-700'}`}>
          <CalendarIcon className="w-4 h-4" color="text-current" /> Calendar
        </button>
      </div>

      {/* List View */}
      {viewMode === 'list' && (
        <div className="bg-white rounded-xl border border-gray-200 shadow-sm overflow-hidden">
          {loading ? (
            <InlineLoader />
          ) : followUps.length === 0 ? (
            <div className="text-center py-16">
              <ClipboardIcon className="w-9 h-9 mx-auto mb-2" color="text-gray-300" />
              <p className="text-gray-500 font-medium">No follow-ups found</p>
              {hasFilters && <button onClick={clearFilters} className="mt-3 text-blue-600 text-sm hover:underline">Clear filters</button>}
            </div>
          ) : (
            <div className={`transition-opacity duration-200 ${showRefreshing ? 'opacity-40' : 'opacity-100'}`}>
              {/* Mobile Card View (< 640px) — a 7-column table is unusable on a
                  phone, so follow-ups get the same card treatment as the other
                  list pages (leads, tasks, orders, quotations). */}
              <div className="block lg:hidden divide-y divide-gray-200">
                {followUps.map(f => {
                  const done = !!f.actualDate;
                  const overdue = isOverdue(f.scheduledDate, done);
                  const today = isToday(f.scheduledDate);
                  const tomorrow = isTomorrow(f.scheduledDate);
                  const canDelete = currentUser && (['SUPER_ADMIN', 'ADMIN'].includes(currentUser.role) || f.createdBy.id === currentUser.id);
                  return (
                    <div key={f.id} className={`p-4 space-y-2 ${overdue ? 'bg-red-50/40' : ''}`}>
                      <div className="flex items-start justify-between gap-2">
                        <Link href={`/followups/${f.id}`} className="block min-w-0 flex-1 active:text-blue-600">
                          <p className="font-bold text-gray-900 text-sm truncate">{f.deal.customer.companyName}</p>
                          {f.lead && <p className="text-xs text-gray-400 mt-0.5 truncate">{f.lead.name}</p>}
                        </Link>
                        {done ? (
                          <span className="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 bg-green-100 text-green-700 rounded-full font-semibold flex-shrink-0"><CheckGlyph className="w-3 h-3" /> Done</span>
                        ) : overdue ? (
                          <span className="text-[11px] px-2 py-0.5 bg-red-100 text-red-700 rounded-full font-semibold flex-shrink-0">Overdue</span>
                        ) : (
                          <span className="text-[11px] px-2 py-0.5 bg-yellow-100 text-yellow-700 rounded-full font-semibold flex-shrink-0">Pending</span>
                        )}
                      </div>

                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="inline-flex items-center gap-1 text-[11px] font-medium px-2 py-0.5 rounded-full bg-gray-100 text-gray-700">
                          <FollowUpIcon type={f.type} className="w-3 h-3" /> {f.type.replace('_', ' ')}
                        </span>
                        <span className="text-xs text-gray-600 font-medium">{fmtDate(f.scheduledDate)}</span>
                        <span className="text-[11px] text-gray-400">{fmtTime(f.scheduledDate)}</span>
                        {today && !done && <span className="text-[10px] px-1.5 py-0.5 bg-blue-100 text-blue-700 rounded-full font-semibold">Today</span>}
                        {tomorrow && !done && <span className="text-[10px] px-1.5 py-0.5 bg-purple-100 text-purple-700 rounded-full font-semibold">Tomorrow</span>}
                      </div>

                      {f.notes && <p className="text-xs text-gray-500 line-clamp-2">{f.notes}</p>}

                      <div className="flex items-center justify-between gap-2 pt-0.5">
                        <span className="text-[11px] text-gray-400">by {f.createdBy.firstName}</span>
                        {/* These were bare text links: 16px tall, 12px apart,
                            with Delete sitting right beside View Details and no
                            touch feedback on either. At that size on a phone the
                            destructive one is a plausible mis-tap. Padding gives
                            each a 40px target without moving the text, and the
                            negative margin keeps the row's right edge where it
                            was. Desktop is unchanged from `sm` up. */}
                        <div className="flex items-center gap-1 sm:gap-3 -mr-2 sm:mr-0">
                          <Link href={`/followups/${f.id}`} className="text-blue-600 text-xs font-semibold inline-flex items-center min-h-[40px] sm:min-h-0 px-2 sm:px-0 rounded-md active:bg-blue-50">View Details</Link>
                          {canDelete && (
                            <button onClick={() => handleDelete(f.id)} className="text-red-500 text-xs font-semibold inline-flex items-center min-h-[40px] sm:min-h-0 px-2 sm:px-0 rounded-md active:bg-red-50">Delete</button>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Desktop / Tablet Table View (>= 640px) */}
              <div className="hidden lg:block overflow-x-auto">
                <table className="w-full text-sm min-w-[940px]">
                  <thead className="bg-gray-50 border-b border-gray-100">
                    <tr>
                      <th className="px-4 py-3 text-left text-xs font-semibold text-gray-500 uppercase w-28">Type</th>
                      <th className="px-4 py-3 text-left text-xs font-semibold text-gray-500 uppercase">Customer</th>
                      <th className="px-4 py-3 text-left text-xs font-semibold text-gray-500 uppercase w-52">Scheduled</th>
                      <th className="px-4 py-3 text-left text-xs font-semibold text-gray-500 uppercase w-24">Status</th>
                      <th className="px-4 py-3 text-left text-xs font-semibold text-gray-500 uppercase">Notes</th>
                      <th className="px-4 py-3 text-left text-xs font-semibold text-gray-500 uppercase w-20">By</th>
                      <th className="px-4 py-3 w-20"></th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-50">
                    {followUps.map(f => {
                      const done = !!f.actualDate;
                      const overdue = isOverdue(f.scheduledDate, done);
                      const today = isToday(f.scheduledDate);
                      const tomorrow = isTomorrow(f.scheduledDate);
                      return (
                        <tr key={f.id} className={`hover:bg-gray-50 transition-colors ${overdue ? 'bg-red-50/40' : ''}`}>
                          <td className="px-4 py-3.5">
                            <span className="inline-flex items-center gap-1.5 text-xs font-medium px-2 py-1 rounded-full bg-gray-100 text-gray-700">
                              <FollowUpIcon type={f.type} className="w-3.5 h-3.5" /> {f.type.replace('_', ' ')}
                            </span>
                          </td>
                          <td className="px-4 py-3.5">
                            <Link href={`/followups/${f.id}`} className="block group hover:text-blue-600">
                              <p className="font-semibold text-gray-900 group-hover:text-blue-600 transition-colors">{f.deal.customer.companyName}</p>
                              {f.lead && <p className="text-xs text-gray-400 mt-0.5">{f.lead.name}</p>}
                            </Link>
                          </td>
                          <td className="px-4 py-3.5">
                            <div className="flex items-baseline gap-2 flex-wrap">
                              <p className="font-medium text-gray-900 whitespace-nowrap">{fmtDate(f.scheduledDate)}</p>
                              <p className="text-xs text-gray-400 whitespace-nowrap">{fmtTime(f.scheduledDate)}</p>
                              {today && !done && (
                                <span className="text-[10px] px-1.5 py-0.5 bg-blue-100 text-blue-700 rounded-full font-semibold whitespace-nowrap">Today</span>
                              )}
                              {tomorrow && !done && (
                                <span className="text-[10px] px-1.5 py-0.5 bg-purple-100 text-purple-700 rounded-full font-semibold whitespace-nowrap">Tomorrow</span>
                              )}
                            </div>
                          </td>
                          <td className="px-4 py-3.5">
                            {done ? (
                              <span className="inline-flex items-center gap-1 text-xs px-2 py-1 bg-green-100 text-green-700 rounded-full font-medium"><CheckGlyph className="w-3.5 h-3.5" /> Done</span>
                            ) : overdue ? (
                              <span className="text-xs px-2 py-1 bg-red-100 text-red-700 rounded-full font-medium">Overdue</span>
                            ) : (
                              <span className="text-xs px-2 py-1 bg-yellow-100 text-yellow-700 rounded-full font-medium">Pending</span>
                            )}
                          </td>
                          <td className="px-4 py-3.5 text-gray-500 max-w-[180px]">
                            <p className="truncate text-xs" title={f.notes || ''}>{f.notes || '—'}</p>
                          </td>
                          <td className="px-4 py-3.5 text-xs text-gray-400">
                            {f.createdBy.firstName}
                          </td>
                          <td className="px-4 py-3.5">
                            <div className="flex items-center gap-3">
                              <Link href={`/followups/${f.id}`} className="text-blue-600 hover:text-blue-800 text-xs font-semibold whitespace-nowrap">View Details</Link>
                              {currentUser && (['SUPER_ADMIN', 'ADMIN'].includes(currentUser.role) || f.createdBy.id === currentUser.id) && (
                                <>
                                  <span className="text-gray-300 text-xs">|</span>
                                  <button onClick={() => handleDelete(f.id)} className="text-red-500 hover:text-red-700 text-xs font-semibold whitespace-nowrap">Delete</button>
                                </>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {/* Pagination */}
              {pagination && pagination.pages > 1 && (
                <div className="flex flex-col xs:flex-row xs:items-center justify-between gap-2 px-4 py-3 border-t border-gray-100">
                  <p className="text-xs sm:text-sm text-gray-500">
                    {pagination.total} results · page {page} of {pagination.pages}
                  </p>
                  <div className="flex gap-2 flex-wrap">
                    <button onClick={() => setPage(p => p - 1)} disabled={page === 1}
                      className="px-3 py-1.5 text-sm border rounded-lg disabled:opacity-40 hover:bg-gray-50">← Prev</button>
                    <button onClick={() => setPage(p => p + 1)} disabled={page >= pagination.pages}
                      className="px-3 py-1.5 text-sm border rounded-lg disabled:opacity-40 hover:bg-gray-50">Next →</button>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Calendar View */}
      {viewMode === 'calendar' && (
        <div className="bg-white rounded-xl border border-gray-200 shadow-sm p-4">
          <div className="flex items-center justify-between mb-4">
            <button onClick={() => setCalendarMonth(new Date(calendarMonth.getFullYear(), calendarMonth.getMonth() - 1))}
              className="px-3 py-1.5 border rounded-lg text-sm hover:bg-gray-50">← Prev</button>
            <div className="text-center">
              <h2 className="text-lg font-bold text-gray-900">
                {calendarMonth.toLocaleString('default', { month: 'long', year: 'numeric' })}
              </h2>
              <button onClick={() => setCalendarMonth(new Date())} className="text-xs text-blue-600 hover:underline">Today</button>
            </div>
            <button onClick={() => setCalendarMonth(new Date(calendarMonth.getFullYear(), calendarMonth.getMonth() + 1))}
              className="px-3 py-1.5 border rounded-lg text-sm hover:bg-gray-50">Next →</button>
          </div>
          {/* Seven columns inside a 360px phone leaves ~45px per day, which
              crushes the entry labels to a couple of characters. Give the grid
              a floor width and let it scroll sideways instead — the month stays
              readable, and it still fills the card on wider screens. */}
          <div className="overflow-x-auto -mx-4 px-4 sm:mx-0 sm:px-0">
            <div className="grid grid-cols-7 border-t border-l border-gray-100 min-w-[560px]">
              {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map(d => (
                <div key={d} className="border-r border-b border-gray-100 p-2 text-center text-xs font-bold text-gray-400 bg-gray-50">{d}</div>
              ))}
              {renderCalendar()}
            </div>
          </div>
          <div className="mt-3 flex gap-4 text-xs text-gray-500">
            <span className="flex items-center gap-1"><span className="w-3 h-3 rounded bg-blue-100 inline-block" /> Scheduled</span>
            <span className="flex items-center gap-1"><span className="w-3 h-3 rounded bg-red-100 inline-block" /> Overdue</span>
            <span className="flex items-center gap-1"><span className="w-3 h-3 rounded bg-blue-50 border border-blue-200 inline-block" /> Today</span>
          </div>
        </div>
      )}
    </PageContainer>
  );
}
