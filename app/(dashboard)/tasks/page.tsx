'use client';

import { useState, useEffect, useCallback } from 'react';
import { InlineLoader } from '@/components/BrandedLoader';
import { useCookieState } from '@/lib/hooks/useCookieState';
import { useRouter } from 'next/navigation';
import { useDelayedFlag } from '@/lib/hooks/useDelayedFlag';
import Link from 'next/link';
import { WarningIcon } from '@/components/icons';
import { useCurrentUser } from '@/lib/hooks/useCurrentUser';
import { useNotificationHighlight } from '@/lib/hooks/useNotificationHighlight';
import { highlightRingClass, highlightRowClass } from '@/lib/notificationHighlight';
import LiveSearchDropdown, { highlightMatch } from '@/components/LiveSearchDropdown';
import PageContainer from '@/components/PageContainer';
import { buttonClasses } from '@/components/Button';
import PageHeader from '@/components/PageHeader';

interface Task {
  id: string;
  title: string;
  description?: string;
  status: string;
  priority: string;
  dueDate?: string;
  assignedTo: { id: string; firstName: string; lastName: string; email: string };
  createdBy: { id: string; firstName: string; lastName: string };
  relatedDeal?: { id: string; dealName: string };
  createdAt: string;
  completedAt?: string;
  tags: string[];
}

const PRIORITY_COLORS: Record<string, string> = {
  LOW: 'bg-gray-100 text-gray-600',
  MEDIUM: 'bg-blue-100 text-blue-700',
  HIGH: 'bg-orange-100 text-orange-700',
  URGENT: 'bg-red-100 text-red-700',
};

const STATUS_COLORS: Record<string, string> = {
  TODO: 'bg-gray-100 text-gray-700',
  IN_PROGRESS: 'bg-blue-100 text-blue-700',
  COMPLETED: 'bg-green-100 text-green-700',
  CANCELLED: 'bg-red-100 text-red-600',
};

// Where a task sits relative to the viewer — helps tell apart a personal
// to-do, work you handed off, and work someone handed to you.
function originBadge(task: Task, currentUserId: string): { label: string; className: string } | null {
  const createdByMe = task.createdBy?.id === currentUserId;
  const assignedToMe = task.assignedTo?.id === currentUserId;
  if (createdByMe && assignedToMe) return { label: 'Personal', className: 'bg-slate-100 text-slate-600' };
  if (createdByMe) return { label: 'You assigned', className: 'bg-indigo-100 text-indigo-700' };
  if (assignedToMe) return { label: 'Assigned to you', className: 'bg-emerald-100 text-emerald-700' };
  return null;
}

function stripHtml(html?: string): string {
  if (!html) return '';
  return html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
}

export default function TasksPage() {
  const router = useRouter();
  const { user: currentUser } = useCurrentUser();
  // Deep-linked from a task-assigned notification — rings the matching row.
  const flashTaskId = useNotificationHighlight('task');
  // Assigning to someone else (not just yourself) is only meaningful for
  // roles that actually have another person to assign to — see canAssign()
  // in /api/tasks: admins and Backend Team managers, not individual reps.
  const canAssignOthers = !!currentUser && ['SUPER_ADMIN', 'ADMIN', 'BACKEND_TEAM'].includes(currentUser.role);
  // "My Tasks" is only a distinct view for roles whose default list already
  // includes other people's tasks — an On-Field rep's list is their own tasks
  // either way, so the toggle would just be a no-op for them.
  const showMyTasksTab = canAssignOthers;
  const [savedState, setSavedState, hydrated] = useCookieState('eorbitor_tasks_state', {
    myTasksOnly: false,
    status: '',
    priority: '',
    search: '',
    page: 1,
  });
  const myTasksOnly = savedState.myTasksOnly;
  const setMyTasksOnly = (v: boolean) => setSavedState((s) => ({ ...s, myTasksOnly: v }));
  const page = savedState.page;
  const setPage = (v: number | ((p: number) => number)) =>
    setSavedState((s) => ({ ...s, page: typeof v === 'function' ? v(s.page) : v }));

  const [tasks, setTasks] = useState<Task[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const showRefreshing = useDelayedFlag(refreshing);
  const [total, setTotal] = useState(0);
  const limit = 20;

  const [showFilters, setShowFilters] = useState(false);
  const [filters, setFilters] = useState({
    status: '',
    priority: '',
    search: '',
  });
  const applied = { status: savedState.status, priority: savedState.priority, search: savedState.search };
  const setApplied = (v: { status: string; priority: string; search: string } | ((prev: { status: string; priority: string; search: string }) => { status: string; priority: string; search: string })) =>
    setSavedState((s) => {
      const next = typeof v === 'function' ? v({ status: s.status, priority: s.priority, search: s.search }) : v;
      return { ...s, ...next };
    });

  useEffect(() => {
    if (!hydrated) return;
    setFilters({ status: savedState.status, priority: savedState.priority, search: savedState.search });
  }, [hydrated]);

  const fetchTasks = useCallback(async () => {
    setRefreshing(true);
    try {
      const token = localStorage.getItem('token');
      const params = new URLSearchParams({ page: String(page), limit: String(limit) });
      if (applied.status) params.set('status', applied.status);
      if (applied.priority) params.set('priority', applied.priority);
      if (applied.search) params.set('search', applied.search);
      if (myTasksOnly && currentUser) params.set('assignedToId', currentUser.id);

      const res = await fetch(`/api/tasks?${params}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) throw new Error('Failed to fetch tasks');
      const data = await res.json();
      setTasks(data.tasks || []);
      setTotal(data.pagination?.total || 0);
    } catch (err) {
      console.error(err);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [page, applied, myTasksOnly, currentUser]);

  useEffect(() => {
    if (!hydrated) return;
    fetchTasks();
  }, [fetchTasks, hydrated]);

  const applyFilters = () => {
    setPage(1);
    setApplied({ ...filters });
  };

  const resetFilters = () => {
    const empty = { status: '', priority: '', search: '' };
    setFilters(empty);
    setApplied(empty);
    setPage(1);
  };

  const isOverdue = (task: Task) =>
    task.dueDate && task.status !== 'COMPLETED' && task.status !== 'CANCELLED' &&
    new Date(task.dueDate) < new Date();

  const fetchTaskSuggestions = useCallback(async (query: string): Promise<Task[]> => {
    const token = localStorage.getItem('token');
    const params = new URLSearchParams({ search: query, page: '1', limit: '8' });
    const res = await fetch(`/api/tasks?${params}`, { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) throw new Error('Search failed');
    const data = await res.json();
    return (data.tasks || []) as Task[];
  }, []);

  const renderTaskSuggestion = (task: Task, query: string) => (
    <div className="min-w-0">
      <div className="flex items-center justify-between gap-2">
        <span className="text-sm font-semibold text-gray-900 truncate">{highlightMatch(task.title, query)}</span>
        <span className={`flex-shrink-0 text-[10px] px-1.5 py-0.5 rounded-full font-medium ${STATUS_COLORS[task.status] || 'bg-gray-100 text-gray-600'}`}>
          {task.status.replace('_', ' ')}
        </span>
      </div>
      <p className="text-xs text-gray-500 mt-0.5 truncate">
        {task.relatedDeal?.dealName ? <>{highlightMatch(task.relatedDeal.dealName, query)} · </> : null}
        {task.dueDate ? `Due ${new Date(task.dueDate).toLocaleDateString('en-IN', { day: '2-digit', month: 'short' })}` : 'No due date'}
        {task.assignedTo ? <> · {highlightMatch(`${task.assignedTo.firstName} ${task.assignedTo.lastName}`, query)}</> : ''}
      </p>
    </div>
  );

  const totalPages = Math.ceil(total / limit);

  return (
    <PageContainer>
      <PageHeader
        title="Tasks"
        subtitle={`${total} total tasks`}
        actions={
          <>
            {canAssignOthers && (
              <Link href="/tasks/new?assign=1" className={buttonClasses({ variant: 'secondary' })}>
                {/* The verb alone is unambiguous next to "+ New" and saves the
                    width that pushed these onto their own row on a phone. */}
                <span className="sm:hidden">Assign</span>
                <span className="hidden sm:inline">Assign Task</span>
              </Link>
            )}
            <Link href="/tasks/new" className={buttonClasses()}>
              <span className="sm:hidden">+ New</span>
              <span className="hidden sm:inline">+ New Task</span>
            </Link>
          </>
        }
      />

      {showMyTasksTab && (
        <div className="flex gap-1 bg-gray-100 rounded-lg p-1 w-full sm:w-fit mb-4">
          <button
            onClick={() => { setMyTasksOnly(false); setPage(1); }}
            className={`tab-button flex-1 sm:flex-none px-4 py-1.5 rounded-md text-sm font-semibold transition-all duration-200 ease-out ${
              !myTasksOnly ? 'bg-white text-gray-900 shadow-sm' : 'text-gray-500 hover:text-gray-700'
            }`}
          >
            All Tasks
          </button>
          <button
            onClick={() => { setMyTasksOnly(true); setPage(1); }}
            className={`tab-button flex-1 sm:flex-none px-4 py-1.5 rounded-md text-sm font-semibold transition-all duration-200 ease-out ${
              myTasksOnly ? 'bg-white text-gray-900 shadow-sm' : 'text-gray-500 hover:text-gray-700'
            }`}
          >
            My Tasks
          </button>
        </div>
      )}

      {/* Quick Status Filter Pills */}
      <div className="flex gap-2 overflow-x-auto pt-2 pb-2 px-1 -mx-1 whitespace-nowrap mb-4 scrollbar-none max-w-full">
        {[
          { value: '', label: 'All Statuses' },
          { value: 'TODO', label: 'To Do' },
          { value: 'IN_PROGRESS', label: 'In Progress' },
          { value: 'COMPLETED', label: 'Completed' },
          { value: 'CANCELLED', label: 'Cancelled' },
        ].map(s => (
          <button
            key={s.value}
            onClick={() => {
              const next = applied.status === s.value ? '' : s.value;
              setFilters(f => ({ ...f, status: next }));
              setApplied(f => ({ ...f, status: next }));
              setPage(1);
            }}
            className={`filter-pill px-3.5 py-1.5 rounded-full text-xs font-semibold border transition-all duration-200 ease-out ${applied.status === s.value
                ? 'bg-blue-600 text-white border-blue-600 shadow-sm scale-[1.02] ring-2 ring-blue-400/40'
                : 'bg-white text-gray-600 border-gray-200 hover:border-gray-300 hover:bg-gray-50/80 hover:text-gray-900'
              }`}
          >
            {s.label}
          </button>
        ))}
      </div>

      {/* Search bar + filter toggle (Leads-style) */}
      <div className="bg-white rounded-xl border border-gray-200 shadow-sm p-3.5 sm:p-4 mb-4">
        <div className="flex flex-col sm:flex-row gap-2.5 sm:gap-3 items-stretch sm:items-center">
          <LiveSearchDropdown<Task>
            value={filters.search}
            onChange={(v) => setFilters(f => ({ ...f, search: v }))}
            onSearch={applyFilters}
            fetchSuggestions={fetchTaskSuggestions}
            getKey={(t) => t.id}
            getHref={(t) => `/tasks#task-${t.id}`}
            renderItem={renderTaskSuggestion}
            placeholder="Search by title, description, assigned user, deal..."
            ariaLabel="Search tasks"
            cacheKeyPrefix="tasks"
            className="w-full sm:flex-1 min-w-0"
          />
          <div className="flex items-center gap-2 flex-shrink-0 justify-end">
            <button
              type="button"
              onClick={() => setShowFilters(f => !f)}
              className={`flex-1 sm:flex-initial flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-lg border text-xs sm:text-sm font-semibold transition-colors ${showFilters || Boolean(applied.status || applied.priority)
                  ? 'bg-blue-600 text-white border-blue-600'
                  : 'bg-white text-gray-700 border-gray-200 hover:border-gray-400 hover:bg-gray-50'
                }`}
            >
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 4a1 1 0 011-1h16a1 1 0 011 1v2a1 1 0 01-.293.707L13 13.414V19a1 1 0 01-.553.894l-4 2A1 1 0 017 21v-7.586L3.293 6.707A1 1 0 013 6V4z" />
              </svg>
              Filters
              {[applied.status, applied.priority].filter(Boolean).length > 0 && (
                <span className="bg-white text-blue-600 rounded-full w-4 h-4 flex items-center justify-center text-[10px] font-bold ml-0.5">
                  {[applied.status, applied.priority].filter(Boolean).length}
                </span>
              )}
            </button>
            <button
              type="button"
              onClick={applyFilters}
              className="flex-1 sm:flex-initial px-4 py-2 bg-blue-600 text-white rounded-lg text-xs sm:text-sm font-semibold hover:bg-blue-700 transition-colors shadow-sm text-center"
            >
              Search
            </button>
            {(applied.status || applied.priority || applied.search || filters.search) && (
              <button
                type="button"
                onClick={resetFilters}
                className="text-xs text-gray-500 hover:text-red-600 underline px-1"
              >
                Clear all
              </button>
            )}
          </div>
        </div>

        {/* Expanded filter panel */}
        {showFilters && (
          <div className="mt-4 pt-4 border-t border-gray-200 grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3">
            <div>
              <label className="block text-xs font-semibold text-gray-500 uppercase mb-1">Status</label>
              <select
                value={filters.status}
                onChange={(e) => {
                  setFilters(f => ({ ...f, status: e.target.value }));
                  setApplied(f => ({ ...f, status: e.target.value }));
                  setPage(1);
                }}
                className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 bg-white"
              >
                <option value="">All Statuses</option>
                <option value="TODO">To Do</option>
                <option value="IN_PROGRESS">In Progress</option>
                <option value="COMPLETED">Completed</option>
                <option value="CANCELLED">Cancelled</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-semibold text-gray-500 uppercase mb-1">Priority</label>
              <select
                value={filters.priority}
                onChange={(e) => {
                  setFilters(f => ({ ...f, priority: e.target.value }));
                  setApplied(f => ({ ...f, priority: e.target.value }));
                  setPage(1);
                }}
                className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 bg-white"
              >
                <option value="">All Priorities</option>
                <option value="URGENT">Urgent</option>
                <option value="HIGH">High</option>
                <option value="MEDIUM">Medium</option>
                <option value="LOW">Low</option>
              </select>
            </div>
          </div>
        )}
      </div>

      <div className="bg-white rounded-xl border border-gray-200 shadow-sm overflow-hidden">
        {loading ? (
          <InlineLoader message="Loading tasks…" />
        ) : tasks.length === 0 ? (
          <div className="p-8 text-center text-gray-500">No tasks found.</div>
        ) : (
          <div className={`transition-opacity duration-200 ${showRefreshing ? 'opacity-40' : 'opacity-100'}`}>
            {/* Mobile Card List (< 640px) */}
            <div className="block sm:hidden divide-y divide-gray-200">
              {tasks.map(task => {
                const badge = currentUser ? originBadge(task, currentUser.id) : null;
                return (
                  <Link
                    key={task.id}
                    id={`task-card-${task.id}`}
                    data-highlight-id={task.id}
                    href={`/tasks/${task.id}`}
                    className={`block p-4 active:bg-blue-50/70 transition-colors space-y-2 rounded-xl ${highlightRingClass(flashTaskId === task.id)}`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="space-y-1">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <h3 className="font-bold text-gray-900 text-sm">{task.title}</h3>
                          {badge && (
                            <span className={`px-1.5 py-0.5 rounded text-[10px] font-semibold uppercase tracking-wide ${badge.className}`}>
                              {badge.label}
                            </span>
                          )}
                        </div>
                        {task.relatedDeal && (
                          <p className="text-xs text-blue-600 font-medium">{task.relatedDeal.dealName}</p>
                        )}
                      </div>
                      <span className={`px-2 py-0.5 rounded-full text-[11px] font-semibold flex-shrink-0 ${STATUS_COLORS[task.status] || ''}`}>
                        {task.status.replace('_', ' ')}
                      </span>
                    </div>

                    <div className="flex items-center justify-between gap-2 text-xs pt-0.5">
                      <span className={`px-2 py-0.5 rounded-full text-[10px] font-semibold ${PRIORITY_COLORS[task.priority] || ''}`}>
                        {task.priority} Priority
                      </span>
                      {task.dueDate && (
                        <span className={`text-[11px] ${isOverdue(task) ? 'text-red-600 font-bold' : 'text-gray-500'}`}>
                          Due: {new Date(task.dueDate).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}
                        </span>
                      )}
                    </div>
                  </Link>
                );
              })}
            </div>

            {/* Desktop / Tablet Table View (>= 640px) */}
            <div className="hidden sm:block overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-gray-50 border-b border-gray-200">
                  <tr>
                    <th className="text-left px-4 py-3 font-semibold text-gray-700">Task</th>
                    <th className="text-left px-4 py-3 font-semibold text-gray-700">Priority</th>
                    <th className="text-left px-4 py-3 font-semibold text-gray-700">Status</th>
                    <th className="text-left px-4 py-3 font-semibold text-gray-700">Assigned To</th>
                    <th className="text-left px-4 py-3 font-semibold text-gray-700">Due Date</th>
                    <th className="text-left px-4 py-3 font-semibold text-gray-700">Deal</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {tasks.map(task => {
                    const badge = currentUser ? originBadge(task, currentUser.id) : null;
                    return (
                    <tr key={task.id} id={`task-${task.id}`} onClick={() => router.push(`/tasks/${task.id}`)} className={`cursor-pointer table-row-interactive transition-all duration-150 ease-in-out hover:bg-blue-50/40 ${highlightRowClass(flashTaskId === task.id)}`}>
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-semibold text-gray-900 group-hover:text-blue-600 transition-colors">
                            {task.title}
                          </span>
                          {badge && (
                            <span className={`px-1.5 py-0.5 rounded text-[10px] font-semibold uppercase tracking-wide ${badge.className}`}>
                              {badge.label}
                            </span>
                          )}
                        </div>
                        {task.description && (
                          <p className="text-gray-400 text-xs mt-0.5 truncate max-w-xs">{stripHtml(task.description)}</p>
                        )}
                        {task.tags.length > 0 && (
                          <div className="flex gap-1 mt-1 flex-wrap">
                            {task.tags.map(tag => (
                              <span key={tag} className="px-1.5 py-0.5 bg-gray-100 text-gray-500 rounded text-xs">{tag}</span>
                            ))}
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        <span className={`px-2 py-0.5 rounded-full text-xs font-medium ${PRIORITY_COLORS[task.priority] || ''}`}>
                          {task.priority}
                        </span>
                      </td>
                      <td className="px-4 py-3">
                        <span className={`px-2 py-0.5 rounded-full text-xs font-medium ${STATUS_COLORS[task.status] || ''}`}>
                          {task.status.replace('_', ' ')}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-gray-700">
                        {task.assignedTo ? `${task.assignedTo.firstName} ${task.assignedTo.lastName}` : <span className="text-gray-400 italic">Unassigned</span>}
                      </td>
                      <td className="px-4 py-3">
                        {task.dueDate ? (
                          <span className={`inline-flex items-center gap-1 ${isOverdue(task) ? 'text-red-600 font-medium' : 'text-gray-700'}`}>
                            {isOverdue(task) && <WarningIcon className="w-3.5 h-3.5" color="text-red-500" />}
                            {new Date(task.dueDate).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })}
                          </span>
                        ) : (
                          <span className="text-gray-400">—</span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-gray-600">
                        {task.relatedDeal ? task.relatedDeal.dealName : <span className="text-gray-400">—</span>}
                      </td>
                    </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {totalPages > 1 && (
          <div className="flex items-center justify-between px-4 py-3 border-t border-gray-200">
            <p className="text-sm text-gray-500">
              Page {page} of {totalPages} · {total} tasks
            </p>
            <div className="flex gap-2">
              <button
                onClick={() => setPage(p => Math.max(1, p - 1))}
                disabled={page === 1}
                className="px-3 py-1 border border-gray-300 text-gray-700 rounded-lg text-sm hover:bg-gray-50 disabled:opacity-40"
              >
                Previous
              </button>
              <button
                onClick={() => setPage(p => Math.min(totalPages, p + 1))}
                disabled={page === totalPages}
                className="px-3 py-1 border border-gray-300 text-gray-700 rounded-lg text-sm hover:bg-gray-50 disabled:opacity-40"
              >
                Next
              </button>
            </div>
          </div>
        )}
      </div>
    </PageContainer>
  );
}
