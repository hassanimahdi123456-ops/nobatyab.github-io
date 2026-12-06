import {
  Activity,
  Bot,
  CalendarCheck,
  Code2,
  LogOut,
  Menu,
  RefreshCw,
  Search,
  UserCheck,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import AutoBookingView from './components/AutoBookingView';
import DoctorSearchView from './components/DoctorSearchView';
import LoginScreen from './components/LoginScreen';
import MonitorView from './components/MonitorView';
import SetupCodeView from './components/SetupCodeView';
import TelegramSimulatorView from './components/TelegramSimulatorView';
import type {
  AlertLogItem,
  AutoBookingOrder,
  PatientProfile,
  TelegramBotStatus,
  UserAccountSummary,
  WatchItem,
} from './types/bot';
import { parseApiJson, resolveApiUrl } from './utils/api';

type ActiveTab = 'monitor' | 'autobooking' | 'search' | 'simulator' | 'setup';

const INITIAL_STATUS: TelegramBotStatus = {
  telegramConfigured: false,
  pazireshAuthConfigured: false,
  pollingRunning: false,
  botMode: 'offline',
  webhookUrl: null,
  pendingUpdateCount: 0,
  publicAppUrl: null,
  uptimeSeconds: 0,
  botUsername: null,
  botFirstName: null,
  subscriberCount: 0,
  lastPollingError: null,
  monitorRunning: true,
  totalChecks: 0,
  lastMonitorCycleAt: null,
  activeBookingOrders: 0,
};

const NAV_ITEMS: Array<{ key: ActiveTab; label: string; icon: typeof Activity }> = [
  { key: 'monitor', label: 'پایش و نوبت‌ها', icon: Activity },
  { key: 'autobooking', label: 'رزرو خودکار نوبت', icon: CalendarCheck },
  { key: 'search', label: 'جستجوی پزشک', icon: Search },
  { key: 'simulator', label: 'شبیه‌ساز تلگرام', icon: Bot },
  { key: 'setup', label: 'کد و راه‌اندازی', icon: Code2 },
];

export default function App() {
  const [authToken, setAuthToken] = useState<string | null>(null);
  const [currentUser, setCurrentUser] = useState<UserAccountSummary | null>(null);

  const [activeTab, setActiveTab] = useState<ActiveTab>('autobooking');
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [watches, setWatches] = useState<WatchItem[]>([]);
  const [alerts, setAlerts] = useState<AlertLogItem[]>([]);
  const [patients, setPatients] = useState<PatientProfile[]>([]);
  const [bookingOrders, setBookingOrders] = useState<AutoBookingOrder[]>([]);
  const [status, setStatus] = useState<TelegramBotStatus>(INITIAL_STATUS);
  const [checkingIds, setCheckingIds] = useState<Record<string, boolean>>({});
  const [runningAll, setRunningAll] = useState(false);

  const clearSessionState = useCallback(() => {
    setAuthToken(null);
    setCurrentUser(null);
    setWatches([]);
    setAlerts([]);
    setPatients([]);
    setBookingOrders([]);
    setStatus(INITIAL_STATUS);
  }, []);

  const apiFetch = useCallback(
    async (input: string, init?: RequestInit): Promise<Response> => {
      const headers = new Headers(init?.headers || undefined);
      if (authToken) {
        headers.set('Authorization', `Bearer ${authToken}`);
      }
      const res = await fetch(resolveApiUrl(input), { ...init, headers });
      if (res.status === 401) {
        clearSessionState();
      }
      return res;
    },
    [authToken, clearSessionState]
  );

  const fetchState = useCallback(async () => {
    if (!authToken) return;
    try {
      const res = await apiFetch('/api/state');
      if (!res.ok) return;
      const data = await parseApiJson<{
        user?: UserAccountSummary;
        status: TelegramBotStatus;
        watches: WatchItem[];
        alerts: AlertLogItem[];
        patients: PatientProfile[];
        bookingOrders: AutoBookingOrder[];
      }>(res);
      if (data.user) setCurrentUser(data.user);
      setStatus(data.status);
      setWatches(data.watches || []);
      setAlerts(data.alerts || []);
      setPatients(data.patients || []);
      setBookingOrders(data.bookingOrders || []);
    } catch {
      // Ignore transient polling failures
    }
  }, [authToken, apiFetch]);

  useEffect(() => {
    if (!authToken) return;
    void fetchState();
    const id = setInterval(() => {
      void fetchState();
    }, 10000);
    return () => clearInterval(id);
  }, [authToken, fetchState]);

  function handleLoginSuccess(token: string, user: UserAccountSummary) {
    setAuthToken(token);
    setCurrentUser(user);
    setActiveTab('autobooking');
  }

  async function handleLogout() {
    try {
      if (authToken) {
        await apiFetch('/api/auth/logout', { method: 'POST' });
      }
    } catch {
      // Clear local session regardless
    } finally {
      clearSessionState();
    }
  }

  if (!authToken || !currentUser) {
    return <LoginScreen onLoginSuccess={handleLoginSuccess} />;
  }

  async function handleAddWatch(params: {
    slug: string;
    centerId: string;
    intervalSeconds: number;
  }) {
    const res = await apiFetch('/api/watches', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    });
    const data = await parseApiJson<{ error?: string }>(res);
    if (!res.ok) {
      throw new Error(data.error || 'خطا در افزودن پزشک');
    }
    await fetchState();
  }

  async function handleCheckWatch(id: string) {
    setCheckingIds((prev) => ({ ...prev, [id]: true }));
    try {
      await apiFetch(`/api/watches/${encodeURIComponent(id)}/check`, { method: 'POST' });
      await fetchState();
    } finally {
      setCheckingIds((prev) => ({ ...prev, [id]: false }));
    }
  }

  async function handleToggleWatch(id: string, active: boolean) {
    await apiFetch(`/api/watches/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ active }),
    });
    await fetchState();
  }

  async function handleChangeInterval(id: string, intervalSeconds: number) {
    await apiFetch(`/api/watches/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ intervalSeconds }),
    });
    await fetchState();
  }

  async function handleDeleteWatch(id: string) {
    await apiFetch(`/api/watches/${encodeURIComponent(id)}`, { method: 'DELETE' });
    await fetchState();
  }

  async function handleRunAllChecks() {
    setRunningAll(true);
    try {
      const res = await apiFetch('/api/monitor/run', { method: 'POST' });
      if (res.ok) {
        const data = await parseApiJson<{
          user?: UserAccountSummary;
          status: TelegramBotStatus;
          watches: WatchItem[];
          alerts: AlertLogItem[];
          patients: PatientProfile[];
          bookingOrders: AutoBookingOrder[];
        }>(res);
        if (data.user) setCurrentUser(data.user);
        setStatus(data.status);
        setWatches(data.watches || []);
        setAlerts(data.alerts || []);
        setPatients(data.patients || []);
        setBookingOrders(data.bookingOrders || []);
      }
    } finally {
      setRunningAll(false);
    }
  }

  async function handleTogglePolling(enable: boolean) {
    await apiFetch('/api/polling/toggle', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enable }),
    });
    await fetchState();
  }

  const activeNavLabel = NAV_ITEMS.find((n) => n.key === activeTab)?.label || 'رزرو خودکار نوبت';

  return (
    <div className="min-h-screen flex bg-slate-50 text-slate-900">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex lg:w-64 lg:flex-col lg:shrink-0 bg-white border-l border-slate-200 justify-between">
        <div>
          <div className="h-16 px-5 border-b border-slate-200 flex items-center">
            <span className="text-base font-bold tracking-tight text-slate-900 whitespace-nowrap">
              نوبت‌یاب پذیرش۲۴
            </span>
          </div>

          <nav aria-label="ناوبری اصلی" className="p-3 space-y-1">
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const isActive = activeTab === item.key;
              return (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => setActiveTab(item.key)}
                  className={`w-full flex items-center gap-3 px-3.5 py-2.5 text-sm font-medium rounded-lg transition-colors whitespace-nowrap ${
                    isActive
                      ? 'bg-teal-50 text-teal-800'
                      : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
                  }`}
                >
                  <Icon className="w-4 h-4 shrink-0" />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </nav>
        </div>

        <div className="p-4 border-t border-slate-200 text-xs space-y-3">
          <div className="space-y-1">
            <div className="flex items-center gap-1.5 font-semibold text-slate-900">
              <UserCheck className="w-3.5 h-3.5 text-teal-700 shrink-0" />
              <span className="truncate">{currentUser.displayName}</span>
            </div>
            <p dir="ltr" className="text-right font-mono-tabular text-slate-500">
              {currentUser.cellMasked}
            </p>
          </div>

          <div className="space-y-1 pt-2 border-t border-slate-100">
            <p className="text-slate-500">
              {status.telegramConfigured
                ? status.botMode === 'webhook'
                  ? `تلگرام (Webhook · ${status.botUsername ? `@${status.botUsername}` : 'فعال'})`
                  : status.pollingRunning
                    ? `تلگرام متصل (${status.botUsername ? `@${status.botUsername}` : 'فعال'})`
                    : 'توکن تلگرام متوقف'
                : 'تلگرام: حالت شبیه‌ساز'}
            </p>
            <p className="text-slate-500">
              {currentUser.pazireshConnected
                ? 'حساب پذیرش۲۴: متصل'
                : 'حساب پذیرش۲۴: نیازمند ورود مجدد'}
            </p>
          </div>

          <button
            type="button"
            onClick={() => void handleLogout()}
            className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-red-50 hover:text-red-700 rounded-lg transition-colors"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>خروج از حساب</span>
          </button>
        </div>
      </aside>

      {/* Mobile Drawer */}
      {mobileNavOpen && (
        <div className="fixed inset-0 z-40 lg:hidden flex">
          <div
            className="fixed inset-0 bg-slate-900/40"
            onClick={() => setMobileNavOpen(false)}
          />
          <aside className="relative w-64 max-w-[80vw] bg-white h-full border-l border-slate-200 flex flex-col justify-between z-50">
            <div>
              <div className="h-16 px-5 border-b border-slate-200 flex items-center justify-between">
                <span className="text-base font-bold text-slate-900">نوبت‌یاب پذیرش۲۴</span>
                <button
                  type="button"
                  onClick={() => setMobileNavOpen(false)}
                  className="p-1.5 text-slate-500 hover:text-slate-900"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
              <nav className="p-3 space-y-1">
                {NAV_ITEMS.map((item) => {
                  const Icon = item.icon;
                  const isActive = activeTab === item.key;
                  return (
                    <button
                      key={item.key}
                      type="button"
                      onClick={() => {
                        setActiveTab(item.key);
                        setMobileNavOpen(false);
                      }}
                      className={`w-full flex items-center gap-3 px-3.5 py-2.5 text-sm font-medium rounded-lg transition-colors ${
                        isActive
                          ? 'bg-teal-50 text-teal-800'
                          : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
                      }`}
                    >
                      <Icon className="w-4 h-4 shrink-0" />
                      <span>{item.label}</span>
                    </button>
                  );
                })}
              </nav>
            </div>

            <div className="p-4 border-t border-slate-200 text-xs space-y-2.5">
              <div>
                <p className="font-semibold text-slate-900 truncate">{currentUser.displayName}</p>
                <p dir="ltr" className="text-right font-mono-tabular text-slate-500">
                  {currentUser.cellMasked}
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setMobileNavOpen(false);
                  void handleLogout();
                }}
                className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-red-50 hover:text-red-700 rounded-lg transition-colors"
              >
                <LogOut className="w-3.5 h-3.5" />
                <span>خروج از حساب</span>
              </button>
            </div>
          </aside>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex-1 min-w-0 flex flex-col">
        <header className="h-16 bg-white border-b border-slate-200 px-4 sm:px-6 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileNavOpen(true)}
              aria-label="باز کردن منو"
              className="lg:hidden p-2 text-slate-600 hover:text-slate-900 hover:bg-slate-100 rounded-lg"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="flex items-center gap-2 text-sm min-w-0">
              <span className="text-slate-400 hidden sm:inline whitespace-nowrap">
                ربات نوبت‌گیر
              </span>
              <span className="text-slate-300 hidden sm:inline" aria-hidden="true">
                /
              </span>
              <h1 className="font-semibold text-slate-900 truncate whitespace-nowrap">
                {activeNavLabel}
              </h1>
            </div>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={handleRunAllChecks}
              disabled={runningAll || (watches.length === 0 && bookingOrders.length === 0)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${runningAll ? 'animate-spin' : ''}`} />
              <span>بررسی فوری همه</span>
            </button>

            <button
              type="button"
              onClick={() => setActiveTab('autobooking')}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              <CalendarCheck className="w-3.5 h-3.5" />
              <span>ثبت رزرو خودکار</span>
            </button>
          </div>
        </header>

        <main className="flex-1 w-full max-w-[1200px] mx-auto p-4 sm:p-6">
          {activeTab === 'monitor' && (
            <MonitorView
              watches={watches}
              alerts={alerts}
              status={status}
              checkingIds={checkingIds}
              onCheckWatch={handleCheckWatch}
              onToggleWatch={handleToggleWatch}
              onChangeInterval={handleChangeInterval}
              onDeleteWatch={handleDeleteWatch}
              onGoToSearch={() => setActiveTab('search')}
              onGoToSimulator={() => setActiveTab('simulator')}
            />
          )}

          {activeTab === 'autobooking' && (
            <AutoBookingView
              status={status}
              user={currentUser}
              patients={patients}
              orders={bookingOrders}
              apiFetch={apiFetch}
              onRefreshState={fetchState}
            />
          )}

          {activeTab === 'search' && (
            <DoctorSearchView apiFetch={apiFetch} onAddWatch={handleAddWatch} />
          )}

          {activeTab === 'simulator' && (
            <TelegramSimulatorView
              status={status}
              apiFetch={apiFetch}
              onSyncWatchlist={fetchState}
            />
          )}

          {activeTab === 'setup' && (
            <SetupCodeView
              status={status}
              apiFetch={apiFetch}
              onTogglePolling={handleTogglePolling}
              onRefreshState={fetchState}
            />
          )}
        </main>
      </div>
    </div>
  );
}
