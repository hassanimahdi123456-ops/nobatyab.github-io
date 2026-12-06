import {
  CheckCircle2,
  Clock,
  ExternalLink,
  Link2,
  MapPin,
  Plus,
  Search,
  Stethoscope,
} from 'lucide-react';
import { useState } from 'react';
import type { PazireshDoctorSummary } from '../types/bot';
import { parseApiJson } from '../utils/api';
import { formatFaNumber, formatToman, isSafeExternalUrl } from '../utils/format';

interface DoctorSearchViewProps {
  apiFetch: (input: string, init?: RequestInit) => Promise<Response>;
  onAddWatch: (params: {
    slug: string;
    centerId: string;
    intervalSeconds: number;
  }) => Promise<void>;
}

const CITY_OPTIONS = [
  { value: '', label: 'همه شهرها' },
  { value: 'tehran', label: 'تهران' },
  { value: 'mashhad', label: 'مشهد' },
  { value: 'isfahan', label: 'اصفهان' },
  { value: 'shiraz', label: 'شیراز' },
  { value: 'tabriz', label: 'تبریز' },
  { value: 'karaj', label: 'کرج' },
];

export default function DoctorSearchView({ apiFetch, onAddWatch }: DoctorSearchViewProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [city, setCity] = useState('');
  const [turnType, setTurnType] = useState<'all' | 'presence' | 'consult'>('all');
  const [urlInput, setUrlInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [results, setResults] = useState<PazireshDoctorSummary[]>([]);
  const [selectedDoctor, setSelectedDoctor] = useState<PazireshDoctorSummary | null>(null);
  const [loadingProfileSlug, setLoadingProfileSlug] = useState<string | null>(null);
  const [intervalSeconds, setIntervalSeconds] = useState(60);
  const [addingKey, setAddingKey] = useState<string | null>(null);
  const [addedFeedback, setAddedFeedback] = useState<string | null>(null);

  async function handleSearch(e: React.FormEvent) {
    e.preventDefault();
    if (!searchQuery.trim()) return;
    setLoading(true);
    setError(null);
    setSelectedDoctor(null);

    try {
      const params = new URLSearchParams({
        q: searchQuery.trim(),
        city,
        turnType,
      });
      const res = await apiFetch(`/api/paziresh/search?${params.toString()}`);
      const data = await parseApiJson<{ doctors?: PazireshDoctorSummary[]; error?: string }>(res);
      if (!res.ok) {
        throw new Error(data.error || 'خطا در جستجو');
      }
      setResults(data.doctors || []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در ارتباط با سرور');
    } finally {
      setLoading(false);
    }
  }

  async function handleLookupUrl(e: React.FormEvent) {
    e.preventDefault();
    if (!urlInput.trim()) return;
    setLoading(true);
    setError(null);
    setSelectedDoctor(null);

    try {
      const params = new URLSearchParams({ target: urlInput.trim() });
      const res = await apiFetch(`/api/paziresh/profile?${params.toString()}`);
      const data = await parseApiJson<{ doctor?: PazireshDoctorSummary; error?: string }>(res);
      if (!res.ok || !data.doctor) {
        throw new Error(data.error || 'پزشک یافت نشد');
      }
      setSelectedDoctor(data.doctor);
      setResults([data.doctor]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در دریافت صفحه پزشک');
    } finally {
      setLoading(false);
    }
  }

  async function handleInspectDoctor(slug: string) {
    setLoadingProfileSlug(slug);
    setError(null);
    try {
      const params = new URLSearchParams({ target: slug });
      const res = await apiFetch(`/api/paziresh/profile?${params.toString()}`);
      const data = await parseApiJson<{ doctor?: PazireshDoctorSummary; error?: string }>(res);
      if (!res.ok || !data.doctor) {
        throw new Error(data.error || 'خطا در دریافت مراکز پزشک');
      }
      setSelectedDoctor(data.doctor);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در بارگذاری جزئیات');
    } finally {
      setLoadingProfileSlug(null);
    }
  }

  async function handleSubscribeCenter(slug: string, centerId: string, centerName: string) {
    const key = `${slug}:${centerId}`;
    setAddingKey(key);
    setAddedFeedback(null);
    try {
      await onAddWatch({ slug, centerId, intervalSeconds });
      setAddedFeedback(`پایش برای «${centerName}» فعال شد و به لیست پایش اضافه گردید.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در افزودن پایش');
    } finally {
      setAddingKey(null);
    }
  }

  return (
    <div className="space-y-6">
      {/* Search & URL lookup panel */}
      <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
        <div>
          <h2 className="text-base font-semibold text-slate-900">
            جستجوی زنده پزشک در پذیرش۲۴
          </h2>
          <p className="mt-1 text-xs text-slate-500">
            نتایج مستقیماً از درگاه پذیرش۲۴ دریافت می‌شوند. پزشک و مطب مورد نظر را برای پایش خودکار
            انتخاب کنید.
          </p>
        </div>

        <form onSubmit={handleSearch} className="grid grid-cols-1 md:grid-cols-12 gap-3">
          <div className="md:col-span-5 relative">
            <Search className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="نام پزشک یا تخصص (مثلاً: قلب، ارتوپدی، دکتر رضایی)"
              className="w-full pr-9 pl-3 py-2.5 text-sm bg-slate-50 border border-slate-200 rounded-lg text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-teal-600 focus:bg-white transition-colors"
            />
          </div>

          <div className="md:col-span-2">
            <select
              aria-label="انتخاب شهر"
              value={city}
              onChange={(e) => setCity(e.target.value)}
              className="w-full px-3 py-2.5 text-sm bg-slate-50 border border-slate-200 rounded-lg text-slate-800 focus:outline-none focus:border-teal-600 focus:bg-white"
            >
              {CITY_OPTIONS.map((c) => (
                <option key={c.value} value={c.value}>
                  {c.label}
                </option>
              ))}
            </select>
          </div>

          <div className="md:col-span-3">
            <select
              aria-label="نوع نوبت"
              value={turnType}
              onChange={(e) => setTurnType(e.target.value as 'all' | 'presence' | 'consult')}
              className="w-full px-3 py-2.5 text-sm bg-slate-50 border border-slate-200 rounded-lg text-slate-800 focus:outline-none focus:border-teal-600 focus:bg-white"
            >
              <option value="all">نوبت اینترنتی و مراجعه حضوری</option>
              <option value="presence">فقط مراجعه حضوری</option>
              <option value="consult">فقط نوبت اینترنتی (ویزیت آنلاین)</option>
            </select>
          </div>

          <div className="md:col-span-2">
            <button
              type="submit"
              disabled={loading || !searchQuery.trim()}
              className="w-full py-2.5 px-4 text-sm font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-lg transition-colors disabled:opacity-60 whitespace-nowrap shrink-0"
            >
              {loading ? 'در حال جستجو...' : 'جستجو'}
            </button>
          </div>
        </form>

        <div className="pt-4 border-t border-slate-100">
          <form onSubmit={handleLookupUrl} className="flex flex-col sm:flex-row gap-3">
            <div className="flex-1 relative">
              <Link2 className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                dir="ltr"
                value={urlInput}
                onChange={(e) => setUrlInput(e.target.value)}
                placeholder="https://www.paziresh24.com/dr/دکتر-..."
                className="w-full pr-9 pl-3 py-2 text-xs font-mono-tabular bg-slate-50 border border-slate-200 rounded-lg text-slate-800 placeholder:text-slate-400 focus:outline-none focus:border-teal-600 focus:bg-white text-left"
              />
            </div>
            <button
              type="submit"
              disabled={loading || !urlInput.trim()}
              className="px-4 py-2 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors disabled:opacity-60 whitespace-nowrap shrink-0"
            >
              بارگذاری مستقیم از لینک پزشک
            </button>
          </form>
        </div>

        {error && (
          <div className="p-3 bg-red-50 border border-red-200 rounded-lg text-xs text-red-800">
            {error}
          </div>
        )}

        {addedFeedback && (
          <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-lg text-xs text-emerald-800 flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>{addedFeedback}</span>
          </div>
        )}
      </section>

      {/* Selected doctor center breakdown */}
      {selectedDoctor && (
        <section className="bg-white border border-teal-200 rounded-xl overflow-hidden">
          <div className="p-5 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-4 bg-teal-50/40">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-base font-semibold text-slate-900">{selectedDoctor.title}</h3>
                <span className="text-slate-300" aria-hidden="true">
                  ·
                </span>
                <span className="text-xs text-slate-600">{selectedDoctor.expertise}</span>
              </div>
              {selectedDoctor.address && (
                <p className="mt-1 text-xs text-slate-500">{selectedDoctor.address}</p>
              )}
            </div>

            <div className="flex items-center gap-3 shrink-0">
              <label className="text-xs text-slate-600 flex items-center gap-2">
                <span>بازه بررسی:</span>
                <select
                  value={intervalSeconds}
                  onChange={(e) => setIntervalSeconds(Number(e.target.value))}
                  className="px-2.5 py-1.5 text-xs bg-white border border-slate-200 rounded-lg text-slate-800 tabular-nums"
                >
                  <option value={30}>هر ۳۰ ثانیه</option>
                  <option value={60}>هر ۶۰ ثانیه</option>
                  <option value={180}>هر ۳ دقیقه</option>
                  <option value={300}>هر ۵ دقیقه</option>
                </select>
              </label>

              {isSafeExternalUrl(selectedDoctor.profileUrl) && (
                <a
                  href={selectedDoctor.profileUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg transition-colors whitespace-nowrap shrink-0"
                >
                  <span>صفحه پزشک</span>
                  <ExternalLink className="w-3.5 h-3.5" />
                </a>
              )}
            </div>
          </div>

          <div className="divide-y divide-slate-200">
            {selectedDoctor.centers.length === 0 ? (
              <div className="p-6 text-xs text-slate-500">
                مرکز فعالی برای این پزشک ثبت نشده است.
              </div>
            ) : (
              selectedDoctor.centers.map((center) => {
                const key = `${selectedDoctor.slug}:${center.id}`;
                const isAdding = addingKey === key;
                return (
                  <div
                    key={center.id}
                    className="p-5 flex flex-col md:flex-row md:items-center justify-between gap-4"
                  >
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2 text-sm font-medium text-slate-900">
                        <span>{center.name}</span>
                        <span className="text-slate-300" aria-hidden="true">
                          ·
                        </span>
                        <span className="text-xs font-normal text-slate-500">
                          {center.centerTypeName}
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500">
                        {center.address && <span>{center.address}</span>}
                        {center.freePriceToman && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="tabular-nums">
                              تعرفه ویزیت: {formatToman(center.freePriceToman)}
                            </span>
                          </>
                        )}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-3 shrink-0">
                      <div className="text-xs">
                        {center.freeturnText ? (
                          <span className="inline-flex items-center gap-1.5 font-medium text-emerald-700">
                            <CheckCircle2 className="w-4 h-4" />
                            <span>اولین نوبت: {center.freeturnText}</span>
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1.5 text-amber-700 font-medium">
                            <Clock className="w-4 h-4" />
                            <span>فعلاً نوبت خالی ندارد</span>
                          </span>
                        )}
                      </div>

                      <button
                        type="button"
                        onClick={() =>
                          handleSubscribeCenter(selectedDoctor.slug, center.id, center.name)
                        }
                        disabled={isAdding}
                        className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-lg transition-colors disabled:opacity-60 whitespace-nowrap shrink-0"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        <span>{isAdding ? 'در حال ثبت...' : 'افزودن به پایش ربات'}</span>
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </section>
      )}

      {/* Search results list */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="p-5 border-b border-slate-200 flex items-center justify-between">
          <h3 className="text-sm font-semibold text-slate-900">
            نتایج جستجو {results.length > 0 ? `(${formatFaNumber(results.length)} پزشک)` : ''}
          </h3>
          <Stethoscope className="w-4 h-4 text-slate-400" />
        </div>

        {loading ? (
          <div className="divide-y divide-slate-200">
            {[1, 2, 3].map((n) => (
              <div key={n} className="p-5 animate-pulse flex items-center justify-between gap-4">
                <div className="space-y-2 flex-1">
                  <div className="h-4 w-48 bg-slate-200 rounded" />
                  <div className="h-3 w-72 bg-slate-100 rounded" />
                </div>
                <div className="h-8 w-32 bg-slate-100 rounded-lg" />
              </div>
            ))}
          </div>
        ) : results.length === 0 ? (
          <div className="py-12 px-6 text-center text-xs text-slate-500">
            عبارتی مثل «قلب»، «پوست»، «ارتوپدی» یا نام پزشک را جستجو کنید تا نوبت‌های واقعی
            پذیرش۲۴ نمایش داده شود.
          </div>
        ) : (
          <div className="divide-y divide-slate-200">
            {results.map((doc) => {
              const isInspecting = loadingProfileSlug === doc.slug;
              return (
                <div
                  key={doc.id}
                  className="p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4 hover:bg-slate-50/70 transition-colors"
                >
                  <div className="space-y-1.5 min-w-0">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <h4 className="text-sm font-semibold text-slate-900">{doc.title}</h4>
                      <span className="text-slate-300" aria-hidden="true">
                        ·
                      </span>
                      <span className="text-xs text-slate-600">{doc.expertise}</span>
                      {doc.satisfaction !== null && (
                        <>
                          <span className="text-slate-300" aria-hidden="true">
                            ·
                          </span>
                          <span className="text-xs text-slate-500 tabular-nums">
                            رضایت {formatFaNumber(doc.satisfaction)}٪
                          </span>
                        </>
                      )}
                    </div>

                    {doc.address && (
                      <div className="flex items-center gap-1.5 text-xs text-slate-500 truncate">
                        <MapPin className="w-3.5 h-3.5 shrink-0 text-slate-400" />
                        <span className="truncate">{doc.address}</span>
                      </div>
                    )}

                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
                      {doc.presenceFreeturnText && (
                        <span className="text-emerald-700 font-medium">
                          نوبت مطب: {doc.presenceFreeturnText}
                        </span>
                      )}
                      {doc.consultFreeturnText && (
                        <span className="text-teal-700 font-medium">
                          ویزیت آنلاین: {doc.consultFreeturnText}
                        </span>
                      )}
                      {!doc.presenceFreeturnText && !doc.consultFreeturnText && (
                        <span className="text-slate-500">
                          برای مشاهده دقیق وضعیت مطب‌ها، مراکز پزشک را بررسی کنید
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => handleInspectDoctor(doc.slug)}
                      disabled={isInspecting}
                      className="px-4 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-lg transition-colors disabled:opacity-60 whitespace-nowrap shrink-0"
                    >
                      {isInspecting ? 'در حال دریافت...' : 'انتخاب مرکز و پایش'}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
