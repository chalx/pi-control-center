import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import type { RunV2 } from '../shared/types.js';
import { useControlCenterData, type TransportState } from './api/client.js';
import {
  collectProjects,
  filterRuns,
  formatClock,
  isTypingTarget,
  persistTheme,
  readStoredTheme,
  VIEW_ORDER,
  type StateFilter,
  type ThemeMode,
  type ViewId,
} from './lib/format.js';
import {
  FatalErrorView,
  LoadingDashboardSkeleton,
  ModeBadge,
} from './components/StatusBadge.js';
import { type InspectorTab } from './components/RunInspector.js';
import { OverviewView } from './views/OverviewView.js';
import { DependenciesView } from './views/DependenciesView.js';
import { ProjectDagView } from './views/ProjectDagView.js';
import { SessionsView } from './views/SessionsView.js';
import { UsageView } from './views/UsageView.js';
import { EfficiencyView } from './views/EfficiencyView.js';
import { SettingsView } from './views/SettingsView.js';

function transportLabel(state: TransportState): string {
  switch (state) {
    case 'connected':
      return 'Live · SSE';
    case 'reconnecting':
      return 'Reconnecting…';
    case 'polling':
      return 'Polling';
    default:
      return 'Offline';
  }
}

function pickDefaultRun(runs: RunV2[]): RunV2 | null {
  if (runs.length === 0) return null;
  return (
    runs.find((r) => r.state === 'running' && r.graph !== null) ??
    runs.find((r) => r.graph !== null) ??
    runs.find((r) => r.state === 'running') ??
    runs[0]
  );
}

export function App() {
  const {
    snapshot,
    history,
    loading,
    initialError,
    transportState,
    connectionNotice,
    lastSnapshotAt,
    retryNow,
  } = useControlCenterData();

  const [theme, setTheme] = useState<ThemeMode>(() => readStoredTheme());
  const [activeView, setActiveView] = useState<ViewId>('overview');
  const [projectFilter, setProjectFilter] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [stateFilter, setStateFilter] = useState<StateFilter>('all');
  const [staleOnly, setStaleOnly] = useState<boolean>(false);
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [preferredDagRunId, setPreferredDagRunId] = useState<string | null>(null);
  const [inspectorDrawerOpen, setInspectorDrawerOpen] = useState<boolean>(false);
  // One-shot navigation requests: consumed on mount, cleared again when the target view is left so
  // the Run Inspector default tab and the Project DAG selection are never changed implicitly.
  const [inspectorTab, setInspectorTab] = useState<InspectorTab | null>(null);
  const [taskFocus, setTaskFocus] = useState<{ projectId: string; taskId: string } | null>(null);

  const drawerOpenerRef = useRef<HTMLElement | null>(null);
  const tabRefs = useRef<Map<ViewId, HTMLButtonElement>>(new Map());
  const runSearchRef = useRef<HTMLInputElement | null>(null);
  const eventSearchRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    persistTheme(theme);
  }, [theme]);

  const toggleTheme = useCallback(() => {
    setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'));
  }, []);

  const projects = useMemo(() => collectProjects(snapshot), [snapshot]);

  useEffect(() => {
    if (projectFilter !== 'all' && projects.length > 0 && !projects.includes(projectFilter)) {
      setProjectFilter('all');
    }
  }, [projectFilter, projects]);

  const allRuns = snapshot?.runs ?? [];

  const runsById = useMemo(() => {
    const map = new Map<string, RunV2>();
    for (const run of allRuns) map.set(run.id, run);
    return map;
  }, [allRuns]);

  const projectRuns = useMemo(() => {
    if (projectFilter === 'all') return allRuns;
    return allRuns.filter((r) => r.project === projectFilter);
  }, [allRuns, projectFilter]);

  const filteredRuns = useMemo(
    () =>
      filterRuns(allRuns, {
        project: projectFilter,
        query: searchQuery,
        stateFilter,
        staleOnly,
      }),
    [allRuns, projectFilter, searchQuery, stateFilter, staleOnly],
  );

  useEffect(() => {
    if (filteredRuns.length === 0) {
      if (selectedRunId !== null && !runsById.has(selectedRunId)) {
        setSelectedRunId(null);
      }
      return;
    }
    if (!selectedRunId || !filteredRuns.some((r) => r.id === selectedRunId)) {
      const def = pickDefaultRun(filteredRuns);
      setSelectedRunId(def?.id ?? null);
    }
  }, [filteredRuns, runsById, selectedRunId]);

  const selectedRun = useMemo(() => {
    if (!selectedRunId) return null;
    return runsById.get(selectedRunId) ?? null;
  }, [runsById, selectedRunId]);

  const handleOpenInspectorDrawer = useCallback((runId: string, opener: HTMLElement | null) => {
    setSelectedRunId(runId);
    if (typeof window !== 'undefined' && window.innerWidth < 1280) {
      drawerOpenerRef.current = opener;
      setInspectorDrawerOpen(true);
    }
  }, []);

  const handleCloseInspectorDrawer = useCallback(() => {
    setInspectorDrawerOpen(false);
    const opener = drawerOpenerRef.current;
    drawerOpenerRef.current = null;
    window.requestAnimationFrame(() => {
      // The opener can live in another view (e.g. an Efficiency "Inspect" button); fall back to
      // the active nav tab when it has been unmounted so focus is never dropped.
      if (opener && opener.isConnected) opener.focus();
      else tabRefs.current.get(activeViewRef.current)?.focus();
    });
  }, []);

  const handleResetFilters = useCallback(() => {
    setSearchQuery('');
    setStateFilter('all');
    setStaleOnly(false);
    setProjectFilter('all');
  }, []);

  const handleInspectRunInOverview = useCallback((runId: string) => {
    setSelectedRunId(runId);
    setActiveView('overview');
    setSearchQuery('');
    setStateFilter('all');
    setStaleOnly(false);
  }, []);

  const handleExpandDependencies = useCallback((runId: string | null) => {
    setPreferredDagRunId(runId);
    setActiveView('dependencies');
  }, []);

  const handleInspectRunEfficiency = useCallback(
    (runId: string, opener: HTMLElement | null = null) => {
      const project = runsById.get(runId)?.project ?? null;
      setInspectorTab('efficiency');
      setSelectedRunId(runId);
      setActiveView('overview');
      setSearchQuery('');
      setStateFilter('all');
      setStaleOnly(false);
      if (project && projectFilter !== 'all' && projectFilter !== project) setProjectFilter('all');
      if (typeof window !== 'undefined' && window.innerWidth < 1280) {
        drawerOpenerRef.current = opener;
        setInspectorDrawerOpen(true);
      }
    },
    [projectFilter, runsById],
  );

  const handleJumpToTask = useCallback(
    (taskId: string) => {
      const rollupProject = snapshot?.efficiency?.tasks.find((t) => t.taskId === taskId)?.projectId;
      const taskProject = snapshot?.taskProjects?.projects.find((p) =>
        p.tasks.some((t) => t.id === taskId),
      )?.id;
      const projectId = rollupProject ?? taskProject ?? '';
      setTaskFocus({ projectId, taskId });
      setActiveView('tasks');
    },
    [snapshot],
  );

  const handleOpenEfficiencyView = useCallback(() => setActiveView('efficiency'), []);

  const activeViewRef = useRef<ViewId>('overview');
  activeViewRef.current = activeView;

  useEffect(() => {
    if (activeView !== 'overview' && inspectorTab !== null) setInspectorTab(null);
  }, [activeView, inspectorTab]);

  useEffect(() => {
    if (activeView !== 'tasks' && taskFocus !== null) setTaskFocus(null);
  }, [activeView, taskFocus]);

  const handleJumpToSessions = useCallback(() => {
    setActiveView('sessions');
  }, []);

  // Global keyboard shortcuts: 1-7 view tabs, / search focus, Escape close drawer.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === 'Escape' && inspectorDrawerOpen) {
        e.preventDefault();
        handleCloseInspectorDrawer();
        return;
      }
      if (isTypingTarget(e.target)) return;

      if (e.key >= '1' && e.key <= String(VIEW_ORDER.length)) {
        const idx = Number(e.key) - 1;
        const nextView = VIEW_ORDER[idx];
        if (nextView) {
          e.preventDefault();
          setActiveView(nextView);
          tabRefs.current.get(nextView)?.focus();
        }
        return;
      }

      if (e.key === '/' && activeView === 'overview') {
        e.preventDefault();
        if (eventSearchRef.current && eventSearchRef.current.offsetParent !== null) {
          eventSearchRef.current.focus();
          eventSearchRef.current.select();
        } else if (runSearchRef.current) {
          runSearchRef.current.focus();
          runSearchRef.current.select();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeView, handleCloseInspectorDrawer, inspectorDrawerOpen]);

  const handlePrimaryTabKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const idx = VIEW_ORDER.indexOf(activeView);
    let nextIdx = -1;
    if (e.key === 'ArrowRight') nextIdx = (idx + 1) % VIEW_ORDER.length;
    else if (e.key === 'ArrowLeft') nextIdx = (idx - 1 + VIEW_ORDER.length) % VIEW_ORDER.length;
    else if (e.key === 'Home') nextIdx = 0;
    else if (e.key === 'End') nextIdx = VIEW_ORDER.length - 1;
    if (nextIdx >= 0) {
      e.preventDefault();
      const nextView = VIEW_ORDER[nextIdx];
      setActiveView(nextView);
      tabRefs.current.get(nextView)?.focus();
    }
  };

  const runningCount = useMemo(
    () => projectRuns.filter((r) => r.state === 'running').length,
    [projectRuns],
  );
  const graphCount = useMemo(
    () => projectRuns.filter((r) => r.graph !== null).length,
    [projectRuns],
  );
  const sessionCount = snapshot?.sessions.length ?? 0;
  // Efficiency tab badge: runs carrying at least one advisory alert (never a mutating counter).
  const efficiencyAlertCount = useMemo(() => {
    const eff = snapshot?.efficiency;
    if (!eff) return 0;
    let count = 0;
    for (const r of eff.runs) {
      if (projectFilter !== 'all' && r.project !== projectFilter) continue;
      if (r.budgetExceeded || r.stall.status === 'confirmed-stall' || r.anomalies.length > 0) count++;
    }
    return count;
  }, [snapshot?.efficiency, projectFilter]);
  const totalTasksCount = useMemo(() => {
    const tp = snapshot?.taskProjects;
    if (!tp || !tp.configured) return 0;
    return tp.projects.reduce((sum, p) => sum + p.stats.tasksLoaded, 0);
  }, [snapshot]);

  const navItems: ReadonlyArray<{ id: ViewId; label: string; badge: number | null }> = [
    { id: 'overview', label: 'Overview', badge: runningCount > 0 ? runningCount : null },
    { id: 'dependencies', label: 'Dependencies', badge: graphCount > 0 ? graphCount : null },
    { id: 'tasks', label: 'Project DAG', badge: totalTasksCount > 0 ? totalTasksCount : null },
    { id: 'sessions', label: 'Sessions', badge: sessionCount > 0 ? sessionCount : null },
    { id: 'usage', label: 'Usage', badge: null },
    {
      id: 'efficiency',
      label: 'Efficiency',
      badge: efficiencyAlertCount > 0 ? efficiencyAlertCount : null,
    },
    { id: 'settings', label: 'Settings', badge: null },
  ];

  const scanLimited = Boolean(
    snapshot?.diagnostics.limited || snapshot?.index.limited || snapshot?.taskProjects?.limited,
  );

  const renderMainBody = () => {
    if (loading && !snapshot) {
      return <LoadingDashboardSkeleton />;
    }
    if (initialError && !snapshot) {
      return <FatalErrorView error={initialError} onRetry={retryNow} />;
    }
    if (!snapshot) {
      return null;
    }
    return (
      <section
        id={`panel-${activeView}`}
        role="tabpanel"
        aria-labelledby={`tab-${activeView}`}
      >
        {activeView === 'overview' ? (
          <OverviewView
            snapshot={snapshot}
            projectRuns={projectRuns}
            filteredRuns={filteredRuns}
            runsById={runsById}
            selectedRun={selectedRun}
            searchQuery={searchQuery}
            stateFilter={stateFilter}
            staleOnly={staleOnly}
            onSearchChange={setSearchQuery}
            onStateFilterChange={setStateFilter}
            onStaleOnlyToggle={() => setStaleOnly((v) => !v)}
            onResetFilters={handleResetFilters}
            onSelectRun={setSelectedRunId}
            onExpandDependencies={handleExpandDependencies}
            inspectorDrawerOpen={inspectorDrawerOpen}
            onOpenInspectorDrawer={handleOpenInspectorDrawer}
            onCloseInspectorDrawer={handleCloseInspectorDrawer}
            runSearchRef={runSearchRef}
            eventSearchRef={eventSearchRef}
            inspectorTab={inspectorTab}
          />
        ) : null}

        {activeView === 'dependencies' ? (
          <DependenciesView
            runs={projectRuns}
            runsById={runsById}
            preferredRunId={preferredDagRunId}
            onInspectRunInOverview={handleInspectRunInOverview}
          />
        ) : null}

        {activeView === 'tasks' ? (
          <ProjectDagView
            snapshot={snapshot}
            onJumpToSessions={handleJumpToSessions}
            taskFocus={taskFocus}
            onTaskFocusConsumed={() => setTaskFocus(null)}
          />
        ) : null}

        {activeView === 'sessions' ? (
          <SessionsView
            snapshot={snapshot}
            history={history}
            projectFilter={projectFilter}
            onInspectRunInOverview={handleInspectRunInOverview}
          />
        ) : null}

        {activeView === 'usage' ? (
          <UsageView
            snapshot={snapshot}
            runs={projectRuns}
            onInspectRunInOverview={handleInspectRunInOverview}
            onOpenEfficiencyView={handleOpenEfficiencyView}
          />
        ) : null}

        {activeView === 'efficiency' ? (
          <EfficiencyView
            snapshot={snapshot}
            projectFilter={projectFilter}
            onInspectRun={handleInspectRunEfficiency}
            onJumpToTask={handleJumpToTask}
          />
        ) : null}

        {activeView === 'settings' ? (
          <SettingsView
            snapshot={snapshot}
            history={history}
            transportState={transportState}
          />
        ) : null}
      </section>
    );
  };

  return (
    <div className="app-shell">
      <a href="#main-content" className="skip-link">
        Skip to main content
      </a>

      <header className="topbar">
        <div className="topbar-inner">
          <div className="brand-group">
            <span className="brand-mark" aria-hidden="true">
              π
            </span>
            <div className="brand-titles">
              <span className="brand-title">Pi Control Center</span>
              <span className="brand-subtitle">Local observability</span>
            </div>
            {snapshot ? <ModeBadge mode={snapshot.mode} /> : null}
          </div>

          <div className="topbar-controls">
            <div>
              <label htmlFor="project-filter" className="sr-only">
                Filter by project
              </label>
              <select
                id="project-filter"
                className="control-select"
                value={projectFilter}
                onChange={(e) => setProjectFilter(e.target.value)}
                disabled={projects.length === 0}
              >
                <option value="all">All projects</option>
                {projects.map((proj) => (
                  <option key={proj} value={proj}>
                    {proj}
                  </option>
                ))}
              </select>
            </div>

            <div className={`sse-pill sse-pill-${transportState}`} data-testid="sse-status-pill">
              <span className="sse-dot" aria-hidden="true" />
              <span role="status" aria-live="polite" aria-atomic="true">
                {transportLabel(transportState)}
              </span>
              {lastSnapshotAt ? (
                <time className="sse-time" dateTime={lastSnapshotAt} title={lastSnapshotAt}>
                  {formatClock(lastSnapshotAt)}
                </time>
              ) : null}
            </div>

            <button
              type="button"
              className="btn"
              data-testid="theme-toggle"
              aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
              aria-pressed={theme === 'light'}
              onClick={toggleTheme}
            >
              {theme === 'dark' ? (
                <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
                  <path d="M13.3 9.7A5.5 5.5 0 1 1 6.3 2.7a4.3 4.3 0 0 0 7 7Z" />
                </svg>
              ) : (
                <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
                  <circle cx="8" cy="8" r="3" />
                  <path d="M8 1.5v1.6M8 12.9v1.6M1.5 8h1.6M12.9 8h1.6M3.4 3.4l1.1 1.1M11.5 11.5l1.1 1.1M12.6 3.4l-1.1 1.1M4.5 11.5l-1.1 1.1" strokeLinecap="round" />
                </svg>
              )}
              <span className="theme-label-text">{theme === 'dark' ? 'Dark' : 'Light'}</span>
            </button>
          </div>
        </div>
      </header>

      {snapshot?.mode === 'demo' ? (
        <div className="demo-strip" data-testid="demo-context-strip">
          <div className="demo-strip-inner">
            <span>
              Demo mode — displaying synthetic contractVersion 2 fixtures. Not connected to local Pi processes or local history.
            </span>
          </div>
        </div>
      ) : null}

      <nav className="primary-nav" aria-label="Dashboard views">
        <div className="primary-nav-inner">
          <div
            className="nav-tablist"
            role="tablist"
            aria-orientation="horizontal"
            onKeyDown={handlePrimaryTabKeyDown}
          >
            {navItems.map((item) => {
              const selected = activeView === item.id;
              return (
                <button
                  key={item.id}
                  ref={(el) => {
                    if (el) tabRefs.current.set(item.id, el);
                    else tabRefs.current.delete(item.id);
                  }}
                  id={`tab-${item.id}`}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  aria-controls={`panel-${item.id}`}
                  tabIndex={selected ? 0 : -1}
                  className="nav-tab"
                  data-testid={`nav-tab-${item.id}`}
                  onClick={() => setActiveView(item.id)}
                >
                  <span>{item.label}</span>
                  {item.badge === null ? null : <span className="nav-badge">{item.badge}</span>}
                </button>
              );
            })}
          </div>
        </div>
      </nav>

      {connectionNotice && !initialError ? (
        <div
          className={`connection-banner connection-banner-${transportState}`}
          role="alert"
          data-testid="connection-alert"
        >
          <div className="connection-banner-inner">
            <span className="connection-banner-msg">{connectionNotice}</span>
            <button type="button" className="btn btn-sm" onClick={retryNow}>
              Retry now
            </button>
          </div>
        </div>
      ) : null}

      <main id="main-content" className="main-content" tabIndex={-1}>
        {renderMainBody()}
      </main>

      <footer className="app-footer">
        <div className="app-footer-inner">
          <span>Loopback only (127.0.0.1) · Read-only</span>
          <div className="footer-right">
            <span className="pill pill-sm mono">
              Contract v{snapshot?.contractVersion ?? '—'}
            </span>
            <span className="num" title={lastSnapshotAt ?? undefined}>
              Snapshot {formatClock(lastSnapshotAt)}
            </span>
            {scanLimited ? (
              <span className="pill pill-sm status-stale">Scan limited</span>
            ) : null}
          </div>
        </div>
      </footer>
    </div>
  );
}
