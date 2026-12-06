import {
  AlertCircle,
  CheckCircle2,
  Clock,
  ExternalLink,
  FileText,
  Info,
  Pause,
  Play,
  RefreshCw,
  Search,
  Trash2,
  UserPlus,
  Zap,
} from 'lucide-react';
import { useState } from 'react';
import type {
  AutoBookingOrder,
  PatientProfile,
  PazireshDoctorSummary,
  TelegramBotStatus,
  UserAccountSummary,
} from '../types/bot';
import { parseApiJson } from '../utils/api';
import { formatShamsiDateTime, isSafeExternalUrl } from '../utils/format';
import ReceiptModal from './ReceiptModal';

interface AutoBookingViewProps {
  status: TelegramBotStatus;
  user: UserAccountSummary;
  patients: PatientProfile[];
  orders: AutoBookingOrder[];
  apiFetch: (input: string, init?: RequestInit) => Promise<Response>;
  onRefreshState: () => Promise<void>;
}

export default function AutoBookingView({
  status,
  user,
  patients,
  orders,
  apiFetch,
  onRefreshState,
}: AutoBookingViewProps) {
  // Patient form state
  const [selectedPatientId, setSelectedPatientId] = useState<string>('new');
  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [nationalCode, setNationalCode] = useState('');
  const [cell, setCell] = useState('');
  const [gender, setGender] = useState<'male' | 'female'>('male');
  const [isForeigner, setIsForeigner] = useState(false);

  // Doctor lookup state
  const [bookingTypeFilter, setBookingTypeFilter] = useState<'all' | 'presence' | 'online'>('all');
  const [doctorQuery, setDoctorQuery] = useState('');
  const [searchingDoctors, setSearchingDoctors] = useState(false);
  const [doctorResults, setDoctorResults] = useState<PazireshDoctorSummary[]>([]);
  const [selectedDoctor, setSelectedDoctor] = useState<PazireshDoctorSummary | null>(null);
  const [selectedCenterId, setSelectedCenterId] = useState<string>('');
  const [loadingProfileSlug, setLoadingProfileSlug] = useState<string | null>(null);

  // Submission & action state
  const [submitting, setSubmitting] = useState(false);
  const [executingId, setExecutingId] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [formNotice, setFormNotice] = useState<string | null>(null);
  const [activeReceiptOrder, setActiveReceiptOrder] = useState<AutoBookingOrder | null>(null);

  function getFilteredCenters(doc: PazireshDoctorSummary, mode = bookingTypeFilter) {
    return doc.centers.filter((c) => {
      if (c.canBooking === false) return false;
      if (mode === 'online') return c.centerType === 3;
      if (mode === 'presence') return c.centerType !== 3;
      return true;
    });
  }

  function handleChangeBookingMode(nextMode: 'all' | 'presence' | 'online') {
    setBookingTypeFilter(nextMode);
    if (selectedDoctor) {
      const matching = getFilteredCenters(selectedDoctor, nextMode);
      setSelectedCenterId(matching[0]?.id || '');
    }
  }

  async function handleDoctorSearch(e: React.FormEvent) {
    e.preventDefault();
    const q = doctorQuery.trim();
    if (!q) return;
    setSearchingDoctors(true);
    setFormError(null);
    setSelectedDoctor(null);

    try {
      if (q.includes('paziresh24.com/dr/')) {
        const res = await apiFetch(`/api/paziresh/profile?${new URLSearchParams({ target: q })}`);
        const data = await parseApiJson<{ doctor?: PazireshDoctorSummary; error?: string }>(res);
        if (!res.ok || !data.doctor) {
          throw new Error(data.error || 'پزشک یافت نشد');
        }
        const matching = getFilteredCenters(data.doctor);
        setDoctorResults([data.doctor]);
        setSelectedDoctor(data.doctor);
        setSelectedCenterId(matching[0]?.id || '');
      } else {
        const turnType =
          bookingTypeFilter === 'online'
            ? 'consult'
            : bookingTypeFilter === 'presence'
              ? 'presence'
              : 'all';
        const res = await apiFetch(
          `/api/paziresh/search?${new URLSearchParams({ q, turnType })}`
        );
        const data = await parseApiJson<{ doctors?: PazireshDoctorSummary[]; error?: string }>(res);
        if (!res.ok) {
          throw new Error(data.error || 'خطا در جستجوی پزشک');
        }
        setDoctorResults(data.doctors || []);
      }
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'خطا در دریافت اطلاعات پزشک');
    } finally {
      setSearchingDoctors(false);
    }
  }

  async function handleSelectDoctor(slug: string) {
    setLoadingProfileSlug(slug);
    setFormError(null);
    try {
      const res = await apiFetch(`/api/paziresh/profile?${new URLSearchParams({ target: slug })}`);
      const data = await parseApiJson<{ doctor?: PazireshDoctorSummary; error?: string }>(res);
      if (!res.ok || !data.doctor) {
        throw new Error(data.error || 'خطا در بارگذاری مراکز پزشک');
      }
      const matching = getFilteredCenters(data.doctor);
      setSelectedDoctor(data.doctor);
      setSelectedCenterId(matching[0]?.id || '');
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'خطا در بارگذاری پروفایل پزشک');
    } finally {
      setLoadingProfileSlug(null);
    }
  }

  async function handleSubmitOrder(e: React.FormEvent) {
    e.preventDefault();
    setFormError(null);
    setFormNotice(null);

    if (!selectedDoctor) {
      setFormError('لطفاً ابتدا پزشک و مرکز درمانی مورد نظر را انتخاب کنید.');
      return;
    }

    const availableCenters = getFilteredCenters(selectedDoctor);
    if (availableCenters.length === 0 || !selectedCenterId) {
      setFormError(
        'برای این پزشک در نوع نوبت انتخاب‌شده (نوبت اینترنتی یا مراجعه حضوری)، مرکز فعالی وجود ندارد.'
      );
      return;
    }

    if (selectedPatientId === 'new') {
      if (!firstName.trim() || !lastName.trim() || !nationalCode.trim() || !cell.trim()) {
        setFormError('لطفاً تمام مشخصات بیمار (نام، نام خانوادگی، کد ملی و موبایل) را وارد کنید.');
        return;
      }
    }

    setSubmitting(true);
    try {
      const payload =
        selectedPatientId === 'new'
          ? {
              slug: selectedDoctor.slug,
              centerId: selectedCenterId || 'default',
              autoExecute: true,
              patient: {
                firstName: firstName.trim(),
                lastName: lastName.trim(),
                nationalCode: nationalCode.trim(),
                cell: cell.trim(),
                gender,
                isForeigner,
              },
            }
          : {
              slug: selectedDoctor.slug,
              centerId: selectedCenterId || 'default',
              autoExecute: true,
              patientId: selectedPatientId,
            };

      const res = await apiFetch('/api/booking-orders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await parseApiJson<{ order?: AutoBookingOrder; error?: string }>(res);
      if (!res.ok || !data.order) {
        throw new Error(data.error || 'خطا در ثبت سفارش رزرو');
      }

      if (selectedPatientId === 'new') {
        setFirstName('');
        setLastName('');
        setNationalCode('');
        setCell('');
      }
      setFormNotice(data.order.lastResultMessage || 'سفارش رزرو خودکار ثبت شد.');
      if (data.order.status === 'booked') {
        setActiveReceiptOrder(data.order);
      }
      await onRefreshState();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'خطا در ثبت سفارش');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleExecuteOrder(id: string) {
    setExecutingId(id);
    try {
      const res = await apiFetch(`/api/booking-orders/${encodeURIComponent(id)}/execute`, {
        method: 'POST',
      });
      if (res.ok) {
        const data = await parseApiJson<{ order?: AutoBookingOrder }>(res);
        if (data.order && data.order.status === 'booked') {
          setActiveReceiptOrder(data.order);
        }
      }
      await onRefreshState();
    } finally {
      setExecutingId(null);
    }
  }

  async function handleToggleOrder(id: string, autoExecute: boolean) {
    await apiFetch(`/api/booking-orders/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ autoExecute }),
    });
    await onRefreshState();
  }

  async function handleDeleteOrder(id: string) {
    await apiFetch(`/api/booking-orders/${encodeURIComponent(id)}`, { method: 'DELETE' });
    await onRefreshState();
  }

  async function handleDeletePatient(id: string) {
    await apiFetch(`/api/patients/${encodeURIComponent(id)}`, { method: 'DELETE' });
    if (selectedPatientId === id) {
      setSelectedPatientId('new');
    }
    await onRefreshState();
  }

  return (
    <div className="space-y-6">
      {/* Paziresh24 Auth Readiness Banner */}
      <section className="bg-white border border-slate-200 rounded-xl p-5 flex items-start gap-3">
        <Info className="w-4 h-4 text-teal-700 shrink-0 mt-0.5" />
        <div className="text-xs text-slate-700 leading-6 space-y-1">
          <p className="font-semibold text-slate-900">
            حساب شخصی پذیرش۲۴ ({user.displayName} · {user.cellMasked}):{' '}
            {user.pazireshConnected || status.pazireshAuthConfigured
              ? 'نشست شما متصل است و رزرو خودکار فعال است'
              : 'نشست پذیرش۲۴ نیازمند ورود مجدد است'}
          </p>
          <p className="text-slate-600">
            ربات این پنل فقط بخش‌های <strong>نوبت اینترنتی (ویزیت آنلاین)</strong> و{' '}
            <strong>مراجعه حضوری</strong> پذیرش۲۴ را از طریق حساب شما بررسی و به صورت خودکار رزرو
            می‌کند.
          </p>
        </div>
      </section>

      {/* Main 2-column Patient + Doctor Auto-Booking Builder */}
      <form
        onSubmit={handleSubmitOrder}
        className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch"
      >
        {/* Patient Info Panel */}
        <section className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-6 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-900">۱. اطلاعات بیمار</h2>
            <UserPlus className="w-4 h-4 text-slate-400" />
          </div>

          {patients.length > 0 && (
            <div className="space-y-1.5">
              <label className="block text-xs text-slate-600">انتخاب بیمار</label>
              <select
                value={selectedPatientId}
                onChange={(e) => setSelectedPatientId(e.target.value)}
                className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:border-teal-600 focus:bg-white"
              >
                <option value="new">+ ثبت اطلاعات بیمار جدید</option>
                {patients.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.firstName} {p.lastName} · کدملی {p.nationalCodeMasked}
                  </option>
                ))}
              </select>
            </div>
          )}

          {selectedPatientId === 'new' ? (
            <div className="space-y-3.5">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs text-slate-600 mb-1">نام</label>
                  <input
                    type="text"
                    value={firstName}
                    onChange={(e) => setFirstName(e.target.value)}
                    placeholder="مثلاً: علی"
                    className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:border-teal-600 focus:bg-white"
                  />
                </div>
                <div>
                  <label className="block text-xs text-slate-600 mb-1">نام خانوادگی</label>
                  <input
                    type="text"
                    value={lastName}
                    onChange={(e) => setLastName(e.target.value)}
                    placeholder="مثلاً: رضایی"
                    className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:border-teal-600 focus:bg-white"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs text-slate-600 mb-1">کد ملی (۱۰ رقمی)</label>
                <input
                  type="text"
                  dir="ltr"
                  value={nationalCode}
                  onChange={(e) => setNationalCode(e.target.value)}
                  placeholder="0012345678"
                  className="w-full px-3 py-2 text-xs font-mono-tabular bg-slate-50 border border-slate-200 rounded-lg text-slate-900 text-left focus:outline-none focus:border-teal-600 focus:bg-white"
                />
              </div>

              <div>
                <label className="block text-xs text-slate-600 mb-1">شماره موبایل بیمار</label>
                <input
                  type="tel"
                  dir="ltr"
                  value={cell}
                  onChange={(e) => setCell(e.target.value)}
                  placeholder="09123456789"
                  className="w-full px-3 py-2 text-xs font-mono-tabular bg-slate-50 border border-slate-200 rounded-lg text-slate-900 text-left focus:outline-none focus:border-teal-600 focus:bg-white"
                />
              </div>

              <div className="flex items-center justify-between pt-1">
                <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
                  <button
                    type="button"
                    onClick={() => setGender('male')}
                    className={`px-3 py-1 text-xs font-medium rounded-md transition-colors ${
                      gender === 'male'
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    آقا
                  </button>
                  <button
                    type="button"
                    onClick={() => setGender('female')}
                    className={`px-3 py-1 text-xs font-medium rounded-md transition-colors ${
                      gender === 'female'
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    خانم
                  </button>
                </div>

                <label className="flex items-center gap-2 text-xs text-slate-600 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={isForeigner}
                    onChange={(e) => setIsForeigner(e.target.checked)}
                    className="rounded border-slate-300 text-teal-700 focus:ring-teal-600"
                  />
                  <span>اتباع غیرایرانی</span>
                </label>
              </div>
            </div>
          ) : (
            <div className="p-4 bg-slate-50 border border-slate-200 rounded-lg text-xs text-slate-600 leading-6">
              بیمار انتخاب‌شده با اطلاعات ذخیره‌شده روی سرور برای رزرو خودکار استفاده می‌شود.
            </div>
          )}
        </section>

        {/* Doctor & Center Selection Panel */}
        <section className="lg:col-span-7 bg-white border border-slate-200 rounded-xl p-6 flex flex-col justify-between space-y-4">
          <div className="space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <h2 className="text-sm font-semibold text-slate-900">
                ۲. انتخاب نوع نوبت و پزشک
              </h2>
              <div className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-lg self-start">
                <button
                  type="button"
                  onClick={() => handleChangeBookingMode('all')}
                  className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                    bookingTypeFilter === 'all'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  اینترنتی و حضوری
                </button>
                <button
                  type="button"
                  onClick={() => handleChangeBookingMode('presence')}
                  className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                    bookingTypeFilter === 'presence'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  فقط مراجعه حضوری
                </button>
                <button
                  type="button"
                  onClick={() => handleChangeBookingMode('online')}
                  className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                    bookingTypeFilter === 'online'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  فقط نوبت اینترنتی
                </button>
              </div>
            </div>

            <div className="flex gap-2">
              <div className="relative flex-1">
                <Search className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={doctorQuery}
                  onChange={(e) => setDoctorQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      void handleDoctorSearch(e);
                    }
                  }}
                  placeholder="نام پزشک، تخصص یا لینک صفحه پذیرش۲۴ پزشک..."
                  className="w-full pr-9 pl-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:border-teal-600 focus:bg-white"
                />
              </div>
              <button
                type="button"
                onClick={(e) => void handleDoctorSearch(e)}
                disabled={searchingDoctors || !doctorQuery.trim()}
                className="px-4 py-2 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors disabled:opacity-60 whitespace-nowrap shrink-0"
              >
                {searchingDoctors ? 'در حال جستجو...' : 'یافتن پزشک'}
              </button>
            </div>

            {doctorResults.length > 0 && !selectedDoctor && (
              <div className="border border-slate-200 rounded-lg divide-y divide-slate-200 max-h-56 overflow-y-auto">
                {doctorResults.slice(0, 6).map((doc) => (
                  <button
                    key={doc.id}
                    type="button"
                    onClick={() => void handleSelectDoctor(doc.slug)}
                    disabled={loadingProfileSlug === doc.slug}
                    className="w-full px-4 py-3 text-right hover:bg-slate-50 transition-colors flex items-center justify-between gap-3"
                  >
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-slate-900 truncate">{doc.title}</p>
                      <p className="text-xs text-slate-500 truncate">{doc.expertise}</p>
                    </div>
                    <span className="text-xs font-medium text-teal-700 shrink-0">
                      {loadingProfileSlug === doc.slug ? 'بارگذاری...' : 'انتخاب'}
                    </span>
                  </button>
                ))}
              </div>
            )}

            {selectedDoctor && (
              <div className="border border-teal-200 bg-teal-50/30 rounded-lg p-4 space-y-3">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <p className="text-sm font-semibold text-slate-900">{selectedDoctor.title}</p>
                    <p className="text-xs text-slate-600">{selectedDoctor.expertise}</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setSelectedDoctor(null)}
                    className="text-xs text-slate-500 hover:text-slate-900"
                  >
                    تغییر پزشک
                  </button>
                </div>

                {(() => {
                  const matchingCenters = getFilteredCenters(selectedDoctor);
                  if (matchingCenters.length === 0) {
                    return (
                      <div className="p-3 bg-amber-50 border border-amber-200 rounded-lg text-xs text-amber-800">
                        این پزشک در حالت انتخاب‌شده (
                        {bookingTypeFilter === 'online'
                          ? 'نوبت اینترنتی'
                          : bookingTypeFilter === 'presence'
                            ? 'مراجعه حضوری'
                            : 'اینترنتی و حضوری'}
                        ) مرکز فعالی برای رزرو ندارد. فیلتر نوع نوبت را تغییر دهید یا پزشک دیگری
                        انتخاب کنید.
                      </div>
                    );
                  }
                  return (
                    <div className="space-y-1.5">
                      <label className="block text-xs text-slate-600">
                        انتخاب بخش (فقط نوبت اینترنتی و مراجعه حضوری فعال)
                      </label>
                      <select
                        value={selectedCenterId}
                        onChange={(e) => setSelectedCenterId(e.target.value)}
                        className="w-full px-3 py-2 text-xs bg-white border border-slate-200 rounded-lg text-slate-900"
                      >
                        {matchingCenters.map((c) => (
                          <option key={c.id} value={c.id}>
                            [{c.centerType === 3 ? 'نوبت اینترنتی' : 'مراجعه حضوری'}] {c.name} ·{' '}
                            {c.freeturnText ? `اولین نوبت: ${c.freeturnText}` : 'فعلاً نوبت ندارد'}
                          </option>
                        ))}
                      </select>
                    </div>
                  );
                })()}
              </div>
            )}

            {formError && (
              <div className="p-3 bg-red-50 border border-red-200 rounded-lg text-xs text-red-800">
                {formError}
              </div>
            )}

            {formNotice && (
              <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-lg text-xs text-emerald-800">
                {formNotice}
              </div>
            )}
          </div>

          <div className="pt-3 border-t border-slate-100 flex items-center justify-between gap-4">
            <span className="text-xs text-slate-500">
              ربات بلافاصله وضعیت نوبت را بررسی و در صورت باز بودن اقدام به رزرو می‌کند
            </span>
            <button
              type="submit"
              disabled={submitting || !selectedDoctor || !selectedCenterId}
              className="inline-flex items-center gap-2 px-5 py-2.5 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-lg transition-colors disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <Zap className="w-3.5 h-3.5" />
              <span>{submitting ? 'در حال ثبت و بررسی...' : 'ثبت و اجرای رزرو خودکار'}</span>
            </button>
          </div>
        </section>
      </form>

      {/* Auto-Booking Orders Queue */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="p-5 border-b border-slate-200 flex items-center justify-between">
          <div>
            <h2 className="text-base font-semibold text-slate-900">صف سفارش‌های رزرو خودکار</h2>
            <p className="mt-0.5 text-xs text-slate-500">
              سفارش‌های فعال هر ۴۵ ثانیه بررسی می‌شوند تا به محض باز شدن نوبت رزرو شوند
            </p>
          </div>
        </div>

        {orders.length === 0 ? (
          <div className="py-12 px-6 text-center text-xs text-slate-500">
            هنوز سفارشی ثبت نشده است. از فرم بالا اطلاعات بیمار و پزشک را وارد کنید یا در تلگرام
            دستور <code dir="ltr" className="font-mono-tabular">/book</code> را بفرستید.
          </div>
        ) : (
          <div className="divide-y divide-slate-200">
            {orders.map((order) => {
              const isBusy = executingId === order.id;
              return (
                <div
                  key={order.id}
                  className="p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4"
                >
                  <div className="space-y-1.5 min-w-0">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <span className="text-sm font-semibold text-slate-900">
                        {order.patientFullName}
                      </span>
                      <span className="text-xs text-slate-500 font-mono-tabular">
                        ({order.patientNationalCodeMasked})
                      </span>
                      <span className="text-slate-300" aria-hidden="true">
                        ←
                      </span>
                      <span className="text-sm font-medium text-teal-800">{order.doctorName}</span>
                    </div>

                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500">
                      <span className="font-medium text-teal-800">
                        {order.bookingType === 'online'
                          ? 'نوبت اینترنتی (ویزیت آنلاین)'
                          : 'مراجعه حضوری'}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>{order.centerName}</span>
                      <span aria-hidden="true">·</span>
                      <span className="tabular-nums">
                        آخرین تلاش: {formatShamsiDateTime(order.lastAttemptAt)}
                      </span>
                      {order.bookedSlotText && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="text-slate-700 font-medium">
                            نوبت: {order.bookedSlotText}
                          </span>
                        </>
                      )}
                      {order.trackingCode && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="text-emerald-700 font-mono-tabular font-semibold">
                            کد رهگیری: {order.trackingCode}
                          </span>
                        </>
                      )}
                    </div>

                    {order.lastResultMessage && (
                      <p className="text-xs text-slate-500">{order.lastResultMessage}</p>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-3 shrink-0">
                    <div className="min-w-[165px]">
                      {order.status === 'booked' ? (
                        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700">
                          <CheckCircle2 className="w-4 h-4" />
                          <span>رزرو با موفقیت انجام شد</span>
                        </span>
                      ) : order.status === 'queued' ? (
                        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-700">
                          <Clock className="w-4 h-4" />
                          <span>در صف شکار و رزرو</span>
                        </span>
                      ) : order.status === 'auth_required' ? (
                        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-sky-700">
                          <AlertCircle className="w-4 h-4" />
                          <span>نوبت باز · نیازمند نشست</span>
                        </span>
                      ) : order.status === 'paused' ? (
                        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-500">
                          <Pause className="w-4 h-4" />
                          <span>متوقف شده</span>
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-red-700">
                          <AlertCircle className="w-4 h-4" />
                          <span>خطا در تلاش رزرو</span>
                        </span>
                      )}
                    </div>

                    {order.status === 'booked' ? (
                      <button
                        type="button"
                        onClick={() => setActiveReceiptOrder(order)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-emerald-700 hover:bg-emerald-800 rounded-lg transition-colors whitespace-nowrap shrink-0"
                      >
                        <FileText className="w-3.5 h-3.5" />
                        <span>مشاهده رسید نوبت</span>
                      </button>
                    ) : (
                      <>
                        <button
                          type="button"
                          onClick={() => void handleExecuteOrder(order.id)}
                          disabled={isBusy}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-lg transition-colors disabled:opacity-60 whitespace-nowrap shrink-0"
                        >
                          <RefreshCw className={`w-3.5 h-3.5 ${isBusy ? 'animate-spin' : ''}`} />
                          <span>تلاش رزرو</span>
                        </button>

                        <button
                          type="button"
                          onClick={() => void handleToggleOrder(order.id, !order.autoExecute)}
                          title={order.autoExecute ? 'توقف خودکار' : 'فعال‌سازی خودکار'}
                          className="p-2 text-slate-600 hover:text-slate-900 hover:bg-slate-100 rounded-lg transition-colors"
                        >
                          {order.autoExecute ? (
                            <Pause className="w-4 h-4" />
                          ) : (
                            <Play className="w-4 h-4" />
                          )}
                        </button>
                      </>
                    )}

                    {isSafeExternalUrl(order.bookingUrl) && (
                      <a
                        href={order.bookingUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-teal-800 bg-teal-50 hover:bg-teal-100 border border-teal-200 rounded-lg transition-colors whitespace-nowrap shrink-0"
                      >
                        <span>صفحه نوبت</span>
                        <ExternalLink className="w-3.5 h-3.5" />
                      </a>
                    )}

                    <button
                      type="button"
                      onClick={() => void handleDeleteOrder(order.id)}
                      title="حذف سفارش"
                      className="p-2 text-slate-400 hover:text-red-700 hover:bg-red-50 rounded-lg transition-colors"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Saved Patients Strip */}
      {patients.length > 0 && (
        <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="p-5 border-b border-slate-200">
            <h3 className="text-sm font-semibold text-slate-900">بیماران ذخیره‌شده</h3>
          </div>
          <div className="divide-y divide-slate-200">
            {patients.map((pat) => (
              <div
                key={pat.id}
                className="px-6 py-3.5 flex items-center justify-between gap-4 text-xs"
              >
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <span className="font-semibold text-slate-900">
                    {pat.firstName} {pat.lastName}
                  </span>
                  <span className="text-slate-300" aria-hidden="true">
                    ·
                  </span>
                  <span className="font-mono-tabular text-slate-600">
                    کدملی: {pat.nationalCodeMasked}
                  </span>
                  <span className="text-slate-300" aria-hidden="true">
                    ·
                  </span>
                  <span className="font-mono-tabular text-slate-600">
                    موبایل: {pat.cellMasked}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => void handleDeletePatient(pat.id)}
                  className="text-slate-400 hover:text-red-700 p-1.5 rounded-lg hover:bg-red-50 transition-colors"
                  title="حذف پرونده بیمار"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            ))}
          </div>
        </section>
      )}

      {activeReceiptOrder && (
        <ReceiptModal
          key={activeReceiptOrder.id}
          order={activeReceiptOrder}
          apiFetch={apiFetch}
          onClose={() => setActiveReceiptOrder(null)}
        />
      )}
    </div>
  );
}
