import crypto from 'crypto';
import type { PazireshCenterInfo, PazireshDoctorSummary } from '../src/types/bot.ts';

const PAZIRESH_APIGW = 'https://apigw.paziresh24.com';
const PAZIRESH_WEB = 'https://www.paziresh24.com';
const ALLOWED_WEB_HOSTS = new Set(['paziresh24.com', 'www.paziresh24.com']);

export function isSupportedAppointmentCenterType(centerType: number): boolean {
  return centerType === 1 || centerType === 2 || centerType === 3;
}

export function getCenterBookingCategory(centerType: number): 'online' | 'presence' {
  return centerType === 3 ? 'online' : 'presence';
}

export function getCenterBookingTypeLabel(centerType: number): string {
  return centerType === 3 ? 'نوبت اینترنتی (ویزیت آنلاین)' : 'مراجعه حضوری';
}

export function normalizeDigits(raw: string): string {
  const persian = '۰۱۲۳۴۵۶۷۸۹';
  const arabic = '٠١٢٣٤٥٦٧٨٩';
  return raw
    .replace(/[۰-۹]/g, (d) => String(persian.indexOf(d)))
    .replace(/[٠-٩]/g, (d) => String(arabic.indexOf(d)));
}

function extractPazireshErrorMessage(
  body: Record<string, unknown> | null | undefined,
  fallback: string
): string {
  if (!body || typeof body !== 'object') return fallback;
  const detailsObj =
    body.details && typeof body.details === 'object'
      ? (body.details as Record<string, unknown>)
      : null;
  if (detailsObj) {
    const detailValues = Object.values(detailsObj)
      .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
      .map((v) => v.trim());
    if (detailValues.length > 0) {
      return detailValues.join(' · ');
    }
  }
  if (typeof body.message === 'string' && body.message.trim()) {
    return body.message.trim();
  }
  return fallback;
}

export function isValidIranianNationalCode(rawInput: string): boolean {
  const code = normalizeDigits(rawInput).replace(/\D/g, '');
  if (!/^\d{10}$/.test(code)) return false;
  if (/^(\d)\1{9}$/.test(code)) return false;

  const check = Number(code[9]);
  let sum = 0;
  for (let i = 0; i < 9; i += 1) {
    sum += Number(code[i]) * (10 - i);
  }
  const rem = sum % 11;
  return (rem < 2 && check === rem) || (rem >= 2 && check === 11 - rem);
}

export function normalizeIranianMobile(rawInput: string): string | null {
  let digits = normalizeDigits(rawInput).replace(/[^\d+]/g, '');
  if (digits.startsWith('+98')) {
    digits = `0${digits.slice(3)}`;
  } else if (digits.startsWith('0098')) {
    digits = `0${digits.slice(4)}`;
  } else if (digits.startsWith('98') && digits.length === 12) {
    digits = `0${digits.slice(2)}`;
  } else if (digits.startsWith('9') && digits.length === 10) {
    digits = `0${digits}`;
  }
  return /^09\d{9}$/.test(digits) ? digits : null;
}

export function maskNationalCode(code: string): string {
  const clean = normalizeDigits(code).trim();
  if (clean.length < 6) return '***';
  return `${clean.slice(0, 3)}****${clean.slice(-3)}`;
}

export function maskPhone(cell: string): string {
  const clean = normalizeDigits(cell).trim();
  if (clean.length < 7) return '***';
  return `${clean.slice(0, 4)}***${clean.slice(-4)}`;
}

export function stripHtmlTags(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
}

export function formatUnixToShamsi(unixSeconds: number | null | undefined): string | null {
  if (!unixSeconds || !Number.isFinite(unixSeconds) || unixSeconds <= 0) {
    return null;
  }
  try {
    const date = new Date(unixSeconds * 1000);
    return new Intl.DateTimeFormat('fa-IR-u-ca-persian', {
      month: 'long',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      timeZone: 'Asia/Tehran',
    }).format(date);
  } catch {
    return null;
  }
}

export function extractDoctorSlug(rawInput: string): string | null {
  const trimmed = rawInput.trim();
  if (!trimmed || trimmed.length > 300) return null;

  if (/^https?:\/\//i.test(trimmed) || trimmed.includes('paziresh24.com')) {
    const normalized = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    try {
      const parsed = new URL(normalized);
      if (!ALLOWED_WEB_HOSTS.has(parsed.hostname.toLowerCase())) {
        return null;
      }
      const decodedPath = decodeURIComponent(parsed.pathname);
      const match = decodedPath.match(/\/dr\/([^/?#]+)/i);
      if (!match || !match[1]) return null;
      return match[1].replace(/\/+$/, '').trim();
    } catch {
      return null;
    }
  }

  const cleaned = trimmed.replace(/^\/?dr\//i, '').replace(/\/+$/, '').trim();
  if (!cleaned || /[/?#\\]/.test(cleaned)) return null;
  return cleaned;
}

function buildProfileUrl(slug: string): string {
  return `${PAZIRESH_WEB}/dr/${encodeURIComponent(slug)}/`;
}

export async function createPazireshTerminal(): Promise<string> {
  const candidate = crypto.randomUUID();
  try {
    const res = await fetch(`${PAZIRESH_WEB}/api/setTerminal`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'User-Agent': 'Paziresh24-Appointment-Bot/1.0',
      },
      body: new URLSearchParams({
        terminal_id: candidate,
        details: 'Paziresh24-Appointment-Bot/1.0',
        ip: '0.0.0.0',
        type: 'web',
        version: '1',
      }),
      signal: AbortSignal.timeout(12000),
    });
    if (res.ok) {
      const data = (await res.json()) as { id?: string };
      if (typeof data.id === 'string' && data.id.trim()) {
        return data.id.trim();
      }
    }
  } catch {
    // Fallback to generated UUID if terminal endpoint is transiently slow
  }
  return candidate;
}

export interface PazireshOtpRequestResult {
  terminalId: string;
  hasStaticPassword: boolean;
  message: string;
}

export async function requestPazireshOtp(params: {
  cell: string;
  terminalId?: string;
  retryCount?: number;
}): Promise<PazireshOtpRequestResult> {
  const normalizedCell = normalizeIranianMobile(params.cell);
  if (!normalizedCell) {
    throw new Error('شماره موبایل معتبر نیست (مثال: 09123456789).');
  }

  const numericCellStr = String(Number(normalizedCell));
  const terminalId =
    params.terminalId && params.terminalId.trim()
      ? params.terminalId.trim()
      : await createPazireshTerminal();

  if (!params.retryCount || params.retryCount <= 1) {
    const regForm = new FormData();
    regForm.append('cell', numericCellStr);
    regForm.append('terminal_id', terminalId);

    const regRes = await fetch(`${PAZIRESH_APIGW}/gozargah/register`, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        Cookie: `terminal_id=${terminalId}`,
        'User-Agent': 'Paziresh24-Appointment-Bot/1.0',
      },
      body: regForm,
      signal: AbortSignal.timeout(15000),
    });

    const regBody = (await regRes.json().catch(() => ({}))) as Record<string, unknown>;

    if (!regRes.ok || regBody.status === 0) {
      throw new Error(
        extractPazireshErrorMessage(regBody, 'خطا در ثبت شماره موبایل در پذیرش۲۴')
      );
    }
  }

  const resetForm = new FormData();
  resetForm.append('cell', numericCellStr);
  resetForm.append('terminal_id', terminalId);
  if (params.retryCount && params.retryCount > 1) {
    resetForm.append('number_reset_password', String(params.retryCount));
  }

  const resetRes = await fetch(`${PAZIRESH_APIGW}/gozargah/resetpassword`, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      Cookie: `terminal_id=${terminalId}`,
      'User-Agent': 'Paziresh24-Appointment-Bot/1.0',
    },
    body: resetForm,
    signal: AbortSignal.timeout(15000),
  });

  const resetBody = (await resetRes.json().catch(() => ({}))) as Record<string, unknown>;

  if (!resetRes.ok || (resetBody.status !== 1 && resetBody.status !== 39)) {
    throw new Error(
      extractPazireshErrorMessage(resetBody, 'خطا در ارسال کد تایید پیامکی پذیرش۲۴')
    );
  }

  const resetResult =
    resetBody.result && typeof resetBody.result === 'object'
      ? (resetBody.result as Record<string, unknown>)
      : null;
  const hasStaticPassword = Boolean(resetResult?.has_static_password);
  return {
    terminalId,
    hasStaticPassword,
    message:
      typeof resetBody.message === 'string' && resetBody.message
        ? resetBody.message
        : hasStaticPassword
          ? 'لطفاً رمز عبور ثابت یا کد پیامکی پذیرش۲۴ را وارد کنید.'
          : `کد تایید ۴ رقمی به شماره ${normalizedCell} از طرف پذیرش۲۴ ارسال شد.`,
  };
}

export interface PazireshLoginResult {
  token: string | null;
  cookiesHeader: string;
  terminalId: string;
  pazireshUserId: string | null;
  displayName: string;
  firstName: string | null;
  lastName: string | null;
  nationalCode: string | null;
}

export async function verifyPazireshLogin(params: {
  cell: string;
  password: string;
  terminalId: string;
}): Promise<PazireshLoginResult> {
  const normalizedCell = normalizeIranianMobile(params.cell);
  if (!normalizedCell) {
    throw new Error('شماره موبایل معتبر نیست.');
  }

  const cleanCode = normalizeDigits(params.password).trim();
  if (!cleanCode) {
    throw new Error('کد تایید یا رمز عبور را وارد کنید.');
  }

  const loginForm = new FormData();
  loginForm.append('username', String(Number(normalizedCell)));
  loginForm.append('password', cleanCode);
  loginForm.append('terminal_id', params.terminalId);

  const loginRes = await fetch(`${PAZIRESH_APIGW}/gozargah/v1/login`, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      Cookie: `terminal_id=${params.terminalId}`,
      'User-Agent': 'Paziresh24-Appointment-Bot/1.0',
    },
    body: loginForm,
    signal: AbortSignal.timeout(15000),
  });

  const loginBody = (await loginRes.json().catch(() => ({}))) as Record<string, unknown>;

  if (!loginRes.ok || loginBody.status !== 1) {
    throw new Error(
      extractPazireshErrorMessage(loginBody, 'کد تایید یا رمز عبور پذیرش۲۴ نادرست است.')
    );
  }

  const rawSetCookies =
    typeof loginRes.headers.getSetCookie === 'function' ? loginRes.headers.getSetCookie() : [];
  const cookiePairs: string[] = [`terminal_id=${params.terminalId}`];
  let cookieToken: string | null = null;

  for (const rawCookie of rawSetCookies) {
    const pair = rawCookie.split(';')[0]?.trim();
    if (!pair) continue;
    cookiePairs.push(pair);
    if (pair.startsWith('token=')) {
      cookieToken = pair.slice('token='.length);
    }
  }

  const bodyToken =
    typeof loginBody.token === 'string' && loginBody.token
      ? loginBody.token
      : typeof loginBody.access_token === 'string' && loginBody.access_token
        ? loginBody.access_token
        : cookieToken;

  if (bodyToken && !cookiePairs.some((p) => p.startsWith('token='))) {
    cookiePairs.push(`token=${bodyToken}`);
  }

  const cookiesHeader = cookiePairs.join('; ');

  let pazireshUserId: string | null = null;
  let firstName: string | null = null;
  let lastName: string | null = null;
  let nationalCode: string | null = null;

  try {
    const meHeaders: Record<string, string> = {
      Accept: 'application/json',
      Cookie: cookiesHeader,
      'accept-timezone': 'Asia/Tehran',
      'User-Agent': 'Paziresh24-Appointment-Bot/1.0',
    };
    if (bodyToken) {
      meHeaders.Authorization = `Bearer ${bodyToken}`;
    }

    const meRes = await fetch(`${PAZIRESH_APIGW}/v1/auth/me`, {
      headers: meHeaders,
      signal: AbortSignal.timeout(12000),
    });

    if (meRes.ok) {
      const meData = (await meRes.json()) as {
        users?: Array<Record<string, unknown>>;
      };
      const u = meData?.users?.[0];
      if (u) {
        if (u.id !== undefined && u.id !== null && String(u.id).trim()) {
          pazireshUserId = String(u.id).trim();
        }
        firstName = typeof u.name === 'string' && u.name.trim() ? u.name.trim() : null;
        lastName = typeof u.family === 'string' && u.family.trim() ? u.family.trim() : null;
        nationalCode =
          typeof u.national_code === 'string' && u.national_code.trim()
            ? normalizeDigits(u.national_code.trim())
            : null;
      }
    }
  } catch {
    // Non-fatal if profile enrichment fails after successful login
  }

  const fullName = [firstName, lastName].filter(Boolean).join(' ').trim();
  const displayName = fullName || maskPhone(normalizedCell);

  return {
    token: bodyToken || null,
    cookiesHeader,
    terminalId: params.terminalId,
    pazireshUserId,
    displayName,
    firstName,
    lastName,
    nationalCode,
  };
}

export async function searchPazireshDoctors(
  query: string,
  options?: { city?: string; turnType?: 'all' | 'consult' | 'presence' }
): Promise<PazireshDoctorSummary[]> {
  const text = query.trim();
  if (!text) return [];

  const params = new URLSearchParams();
  params.set('text', text);
  params.set('page', '1');
  if (options?.city && options.city.trim()) {
    params.set('city', options.city.trim());
  }
  if (options?.turnType === 'consult') {
    params.set('turn_type', 'consult');
  } else if (options?.turnType === 'presence') {
    params.set('turn_type', 'presence');
  }

  const url = `${PAZIRESH_APIGW}/v1/search?${params.toString()}`;
  const response = await fetch(url, {
    headers: {
      Accept: 'application/json',
      'User-Agent': 'Paziresh24-Appointment-Bot/1.0',
    },
    signal: AbortSignal.timeout(20000),
  });

  if (!response.ok) {
    throw new Error(`خطای سرویس پذیرش۲۴ (کد ${response.status})`);
  }

  const payload = (await response.json()) as {
    search?: {
      result?: Array<Record<string, unknown>>;
    };
  };

  const results = payload?.search?.result;
  if (!Array.isArray(results)) return [];

  const doctors: PazireshDoctorSummary[] = [];

  for (const item of results.slice(0, 12)) {
    const rawUrl = typeof item.url === 'string' ? item.url : '';
    const slugFromUrl = extractDoctorSlug(rawUrl);
    const slug = slugFromUrl || (typeof item.slug === 'string' ? item.slug : '');
    if (!slug) continue;

    const actions = Array.isArray(item.actions)
      ? (item.actions as Array<Record<string, unknown>>)
      : [];

    let presenceText: string | null = null;
    let consultText: string | null = null;
    for (const action of actions) {
      const actionTitle = typeof action.title === 'string' ? action.title : '';
      const topTitle = stripHtmlTags(action.top_title);
      if (actionTitle.includes('ویزیت آنلاین') && topTitle) {
        consultText = topTitle.replace(/^پاسخ:\s*/, '');
      } else if (topTitle) {
        presenceText = topTitle.replace(/^اولین نوبت:\s*/, '');
      }
    }

    const rawCenters = Array.isArray(item.centers)
      ? (item.centers as Array<Record<string, unknown>>)
      : [];

    const freeturnsInfo = Array.isArray(item.freeturns_info)
      ? (item.freeturns_info as Array<Record<string, unknown>>)
      : [];

    const freeturnMap = new Map<string, { freeturn: number | null; availableTime: number | null }>();
    for (const info of freeturnsInfo) {
      const cId = typeof info.center_id === 'string' ? info.center_id : '';
      if (!cId) continue;
      const ft = Number(info.freeturn);
      const av = Number(info.available_time);
      freeturnMap.set(cId, {
        freeturn: Number.isFinite(ft) && ft > 0 ? ft : null,
        availableTime: Number.isFinite(av) && av > 0 ? av : null,
      });
    }

    const centers: PazireshCenterInfo[] = rawCenters
      .map<PazireshCenterInfo | null>((c) => {
        const cId = typeof c.id === 'string' ? c.id : String(c.id || '');
        const centerType = typeof c.center_type === 'number' ? c.center_type : 1;
        if (!isSupportedAppointmentCenterType(centerType)) {
          return null;
        }
        const isActive = c.is_active === undefined ? true : Boolean(c.is_active);
        const ftEntry = freeturnMap.get(cId);
        const freeturn = ftEntry?.freeturn ?? null;
        return {
          id: cId,
          name: typeof c.name === 'string' ? c.name : 'مرکز درمانی',
          centerType,
          centerTypeName: getCenterBookingTypeLabel(centerType),
          bookingCategory: getCenterBookingCategory(centerType),
          canBooking: isActive,
          address: typeof c.address === 'string' ? c.address : '',
          phone: typeof c.display_number === 'string' ? c.display_number : '',
          freeturn,
          freeturnText: freeturn ? formatUnixToShamsi(freeturn) : null,
          availableTime: ftEntry?.availableTime ?? null,
          freePriceToman: null,
          serviceId: null,
          userCenterId: typeof c.user_center_id === 'string' ? c.user_center_id : null,
          serverId: typeof c.server_id === 'number' ? c.server_id : 1,
          bookingUrl: buildProfileUrl(slug),
        };
      })
      .filter((c): c is PazireshCenterInfo => c !== null);

    const waitingInfo =
      item.waiting_time_info && typeof item.waiting_time_info === 'object'
        ? (item.waiting_time_info as Record<string, unknown>)
        : null;

    const prefix = typeof item.prefix === 'string' && item.prefix ? `${item.prefix} ` : '';
    const title = typeof item.title === 'string' ? `${prefix}${item.title}`.trim() : slug;

    doctors.push({
      id: typeof item.id === 'string' ? item.id : slug,
      slug,
      title: title.startsWith('دکتر') ? title : `دکتر ${title}`,
      expertise: typeof item.display_expertise === 'string' ? item.display_expertise : 'پزشک',
      address: typeof item.display_address === 'string' ? item.display_address : '',
      image: typeof item.image === 'string' ? item.image : null,
      satisfaction: typeof item.satisfaction === 'number' ? item.satisfaction : null,
      ratesCount: typeof item.rates_count === 'number' ? item.rates_count : null,
      waitingTimeTitle:
        waitingInfo && typeof waitingInfo.waiting_time_title === 'string'
          ? waitingInfo.waiting_time_title
          : null,
      presenceFreeturnText: presenceText,
      consultFreeturnText: consultText,
      profileUrl: buildProfileUrl(slug),
      centers,
    });
  }

  return doctors;
}

export async function fetchDoctorFullProfile(slugInput: string): Promise<PazireshDoctorSummary> {
  const slug = extractDoctorSlug(slugInput);
  if (!slug) {
    throw new Error('شناسه یا لینک پزشک پذیرش۲۴ معتبر نیست.');
  }

  const url = `${PAZIRESH_APIGW}/v1/full-profile/${encodeURIComponent(slug)}`;
  const response = await fetch(url, {
    headers: {
      Accept: 'application/json',
      'User-Agent': 'Paziresh24-Appointment-Bot/1.0',
    },
    signal: AbortSignal.timeout(20000),
  });

  if (!response.ok) {
    if (response.status === 404) {
      throw new Error('پزشکی با این آدرس در پذیرش۲۴ یافت نشد.');
    }
    throw new Error(`خطا در دریافت اطلاعات پزشک (کد ${response.status})`);
  }

  const raw = (await response.json()) as Record<string, unknown>;
  const root =
    raw.data && typeof raw.data === 'object' ? (raw.data as Record<string, unknown>) : raw;

  const fullName =
    typeof root.display_name === 'string' && root.display_name
      ? root.display_name
      : `${typeof root.name === 'string' ? root.name : ''} ${typeof root.family === 'string' ? root.family : ''}`.trim() ||
        slug;

  const expertises = Array.isArray(root.expertises)
    ? (root.expertises as Array<Record<string, unknown>>)
    : [];
  const expertiseText =
    expertises
      .map((e) =>
        typeof e.alias_title === 'string'
          ? e.alias_title
          : typeof e.degree_name === 'string'
            ? e.degree_name
            : ''
      )
      .filter(Boolean)
      .join(' · ') || 'پزشک';

  const rawCenters = Array.isArray(root.centers)
    ? (root.centers as Array<Record<string, unknown>>)
    : [];

  let presenceFreeturnText: string | null = null;
  let consultFreeturnText: string | null = null;

  const centers: PazireshCenterInfo[] = rawCenters
    .map<PazireshCenterInfo | null>((c) => {
      const cId = typeof c.id === 'string' ? c.id : String(c.id || '');
      const centerType = typeof c.center_type === 'number' ? c.center_type : 1;
      if (!isSupportedAppointmentCenterType(centerType)) {
        return null;
      }

      const freeturnNum = typeof c.freeturn === 'number' && c.freeturn > 0 ? c.freeturn : null;
      const rawFreeturnText =
        typeof c.freeturn_text === 'string' && c.freeturn_text.trim()
          ? c.freeturn_text.trim()
          : formatUnixToShamsi(freeturnNum);

      const ftInfos = Array.isArray(c.freeturns_info)
        ? (c.freeturns_info as Array<Record<string, unknown>>)
        : [];
      const firstInfo = ftInfos[0];
      const availableTime =
        firstInfo && Number(firstInfo.available_time) > 0
          ? Number(firstInfo.available_time)
          : null;

      const services = Array.isArray(c.services)
        ? (c.services as Array<Record<string, unknown>>)
        : [];
      const primaryService =
        services.find((s) => Number(s.can_booking) === 1) || services[0];
      const hasBookableService =
        services.length === 0 ? true : services.some((s) => Number(s.can_booking) === 1);
      const isActiveCenter = c.is_active === undefined ? true : Boolean(c.is_active);
      const canBooking = isActiveCenter && hasBookableService;

      const serviceId =
        primaryService && typeof primaryService.id === 'string' ? primaryService.id : null;
      const freePriceRaw =
        primaryService && typeof primaryService.free_price === 'number'
          ? primaryService.free_price
          : null;
      const freePriceToman = freePriceRaw && freePriceRaw > 0 ? Math.round(freePriceRaw / 10) : null;
      const userCenterId =
        typeof c.user_center_id === 'string'
          ? c.user_center_id
          : primaryService && typeof primaryService.user_center_id === 'string'
            ? primaryService.user_center_id
            : null;
      const serverId = typeof c.server_id === 'number' ? c.server_id : 1;

      if (canBooking) {
        if (centerType === 3 && rawFreeturnText && !consultFreeturnText) {
          consultFreeturnText = rawFreeturnText;
        } else if (centerType !== 3 && rawFreeturnText && !presenceFreeturnText) {
          presenceFreeturnText = rawFreeturnText;
        }
      }

      const bookingUrl =
        centerType === 3 && serviceId
          ? `${PAZIRESH_WEB}/factor/v2/${encodeURIComponent(slug)}/${encodeURIComponent(serviceId)}`
          : buildProfileUrl(slug);

      return {
        id: cId,
        name: typeof c.name === 'string' ? c.name : 'مرکز درمانی',
        centerType,
        centerTypeName: getCenterBookingTypeLabel(centerType),
        bookingCategory: getCenterBookingCategory(centerType),
        canBooking,
        address: typeof c.address === 'string' ? c.address : '',
        phone: typeof c.display_number === 'string' ? c.display_number : '',
        freeturn: freeturnNum,
        freeturnText: rawFreeturnText,
        availableTime,
        freePriceToman,
        serviceId,
        userCenterId,
        serverId,
        bookingUrl,
      };
    })
    .filter((c): c is PazireshCenterInfo => c !== null);

  const primaryAddress = centers.find((c) => c.address)?.address || '';

  return {
    id: typeof root.id === 'string' ? root.id : slug,
    slug: typeof root.slug === 'string' && root.slug ? root.slug : slug,
    title: fullName,
    expertise: expertiseText,
    address: primaryAddress,
    image: typeof root.image === 'string' ? root.image : null,
    satisfaction: null,
    ratesCount: null,
    waitingTimeTitle: null,
    presenceFreeturnText,
    consultFreeturnText,
    profileUrl: buildProfileUrl(slug),
    centers,
  };
}

export interface BookingAttemptResult {
  outcome: 'no_slot' | 'auth_required' | 'booked' | 'failed';
  freeturn: number | null;
  slotText: string | null;
  bookingUrl: string;
  trackingCode: string | null;
  centerAddress?: string | null;
  centerPhone?: string | null;
  resolvedPazireshUserId?: string | null;
  message: string;
}

export function isPazireshSessionConfigured(): boolean {
  return Boolean((process.env.PAZIRESH_SESSION_TOKEN || '').trim());
}

async function resolveHolderPazireshUserId(
  authHeaders: Record<string, string>
): Promise<{ userId: string | null; unauthorized: boolean }> {
  try {
    const meRes = await fetch(`${PAZIRESH_APIGW}/v1/auth/me`, {
      headers: authHeaders,
      signal: AbortSignal.timeout(10000),
    });
    if (meRes.status === 401 || meRes.status === 403) {
      return { userId: null, unauthorized: true };
    }
    if (!meRes.ok) {
      return { userId: null, unauthorized: false };
    }
    const meData = (await meRes.json().catch(() => ({}))) as {
      users?: Array<Record<string, unknown>>;
    };
    const u = meData?.users?.[0];
    const idVal = u && u.id !== undefined && u.id !== null ? String(u.id).trim() : '';
    return { userId: idVal || null, unauthorized: false };
  } catch {
    return { userId: null, unauthorized: false };
  }
}

async function resolveSelectedBookingUserId(params: {
  authHeaders: Record<string, string>;
  terminalId: string;
  nationalCode: string;
  holderUserId: string | null;
}): Promise<string | null> {
  try {
    const subRes = await fetch(`${PAZIRESH_APIGW}/booking/v2/listSubUser`, {
      method: 'POST',
      headers: {
        ...params.authHeaders,
        terminal_id: params.terminalId,
      },
      signal: AbortSignal.timeout(10000),
    });
    if (subRes.ok) {
      const subData = (await subRes.json().catch(() => ({}))) as {
        status?: number;
        result?: Array<Record<string, unknown>>;
      };
      const list = Array.isArray(subData.result) ? subData.result : [];
      const matched = list.find((item) => {
        const nc =
          typeof item.national_code === 'string'
            ? normalizeDigits(item.national_code).replace(/\D/g, '')
            : '';
        return Boolean(nc && nc === params.nationalCode);
      });
      if (matched && matched.id !== undefined && matched.id !== null) {
        const matchedId = String(matched.id).trim();
        if (matchedId) return matchedId;
      }
    }
  } catch {
    // Fallback to account holder ID
  }
  return params.holderUserId;
}

async function fetchDefaultOnlineChannel(slug: string): Promise<string> {
  try {
    const res = await fetch(`${PAZIRESH_APIGW}/v1/full-profile/${encodeURIComponent(slug)}`, {
      headers: {
        Accept: 'application/json',
        'User-Agent': 'Paziresh24-Appointment-Bot/1.0',
      },
      signal: AbortSignal.timeout(10000),
    });
    if (res.ok) {
      const raw = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      const root =
        raw.data && typeof raw.data === 'object' ? (raw.data as Record<string, unknown>) : raw;
      const channels = Array.isArray(root.online_visit_channel_types)
        ? root.online_visit_channel_types.filter((c): c is string => typeof c === 'string')
        : [];
      if (channels.includes('whatsapp')) return 'hami';
      if (channels.includes('eitaa') || channels.includes('eitaa_number')) return 'eitaa';
      if (channels[0]) return channels[0];
    }
  } catch {
    // Fallback to eitaa
  }
  return 'eitaa';
}

export async function attemptPazireshAutoBooking(params: {
  slug: string;
  centerId: string;
  userAuth?: {
    token: string | null;
    cookiesHeader: string | null;
    terminalId: string | null;
    pazireshUserId?: string | null;
  };
  patient: {
    firstName: string;
    lastName: string;
    nationalCode: string;
    cell: string;
    gender: 'male' | 'female';
    isForeigner: boolean;
  };
}): Promise<BookingAttemptResult> {
  const profile = await fetchDoctorFullProfile(params.slug);
  const center =
    profile.centers.find((c) => c.id === params.centerId) ||
    profile.centers.find((c) => c.canBooking !== false) ||
    profile.centers[0] ||
    null;

  if (!center) {
    return {
      outcome: 'failed',
      freeturn: null,
      slotText: null,
      bookingUrl: profile.profileUrl,
      trackingCode: null,
      message: 'مرکز درمانی انتخاب‌شده برای این پزشک یافت نشد.',
    };
  }

  if (!isSupportedAppointmentCenterType(center.centerType) || center.canBooking === false) {
    return {
      outcome: 'failed',
      freeturn: null,
      slotText: null,
      bookingUrl: center.bookingUrl,
      trackingCode: null,
      message:
        'این ربات فقط نوبت‌دهی اینترنتی (ویزیت آنلاین) و مراجعه حضوری فعال را به صورت خودکار انجام می‌دهد.',
    };
  }

  let slotText = center.freeturnText || formatUnixToShamsi(center.freeturn);

  if (!center.freeturn && !slotText) {
    return {
      outcome: 'no_slot',
      freeturn: null,
      slotText: null,
      bookingUrl: center.bookingUrl,
      trackingCode: null,
      message: 'هنوز نوبت خالی باز نشده است؛ سفارش در صف بررسی خودکار باقی می‌ماند.',
    };
  }

  const sessionToken =
    (params.userAuth?.token || '').trim() || (process.env.PAZIRESH_SESSION_TOKEN || '').trim();
  let terminalId =
    (params.userAuth?.terminalId || '').trim() ||
    (process.env.PAZIRESH_TERMINAL_ID || '').trim();

  if (!sessionToken && !params.userAuth?.cookiesHeader) {
    return {
      outcome: 'auth_required',
      freeturn: center.freeturn,
      slotText: slotText || 'نوبت باز موجود است',
      bookingUrl: center.bookingUrl,
      trackingCode: null,
      message:
        'نوبت باز پیدا شد، اما نشست پذیرش۲۴ این حساب منقضی یا متصل نشده است. لطفاً دوباره با شماره خود وارد شوید.',
    };
  }

  if (!terminalId) {
    terminalId = await createPazireshTerminal();
  }

  const cookiesHeader =
    (params.userAuth?.cookiesHeader || '').trim() ||
    `token=${sessionToken}; terminal_id=${terminalId}`;

  const authHeaders: Record<string, string> = {
    Accept: 'application/json',
    Cookie: cookiesHeader,
    'accept-timezone': 'Asia/Tehran',
    'User-Agent': 'Paziresh24-Appointment-Bot/1.0',
  };
  if (sessionToken) {
    authHeaders.Authorization = `Bearer ${sessionToken}`;
  }

  let holderUserId = (params.userAuth?.pazireshUserId || '').trim() || null;
  if (!holderUserId) {
    const meResult = await resolveHolderPazireshUserId(authHeaders);
    if (meResult.unauthorized) {
      return {
        outcome: 'auth_required',
        freeturn: center.freeturn,
        slotText: slotText || 'نوبت باز موجود است',
        bookingUrl: center.bookingUrl,
        trackingCode: null,
        message: 'نشست پذیرش۲۴ این کاربر معتبر نیست یا منقضی شده است (401).',
      };
    }
    holderUserId = meResult.userId;
  }

  const cleanNationalCode = normalizeDigits(params.patient.nationalCode).replace(/\D/g, '');
  const cleanCell =
    normalizeIranianMobile(params.patient.cell) ||
    normalizeDigits(params.patient.cell).replace(/\D/g, '');

  const selectedUserId = await resolveSelectedBookingUserId({
    authHeaders,
    terminalId,
    nationalCode: cleanNationalCode,
    holderUserId,
  });

  const serverIdStr = String(center.serverId || 1);
  const clinicCenterHeaders: Record<string, string> = {
    ...authHeaders,
    center_id: center.id,
    server_id: serverIdStr,
    terminal_id: terminalId,
    ...(selectedUserId ? { user_id: selectedUserId } : {}),
  };

  let fromTs = center.freeturn ?? Math.floor(Date.now() / 1000);
  let toTs = fromTs + 900;
  let requestCode: string | undefined;
  let holdStatusCode: number | undefined;
  let holdErrorMessage: string | null = null;

  // Step 1: Official getFreeTurn endpoint (holds first available turn and returns request_code)
  if (center.userCenterId && center.serviceId) {
    try {
      const freeTurnForm = new FormData();
      freeTurnForm.append('center_id', center.id);
      freeTurnForm.append('user_center_id', center.userCenterId);
      freeTurnForm.append('service_id', center.serviceId);
      freeTurnForm.append('server_id', serverIdStr);
      freeTurnForm.append('type', 'web');
      freeTurnForm.append('terminal_id', terminalId);

      const freeTurnRes = await fetch(`${PAZIRESH_APIGW}/booking/v2/getFreeTurn`, {
        method: 'POST',
        headers: clinicCenterHeaders,
        body: freeTurnForm,
        signal: AbortSignal.timeout(12000),
      });

      if (freeTurnRes.status === 401 || freeTurnRes.status === 403) {
        return {
          outcome: 'auth_required',
          freeturn: center.freeturn,
          slotText: slotText || 'نوبت باز موجود است',
          bookingUrl: center.bookingUrl,
          trackingCode: null,
          resolvedPazireshUserId: holderUserId,
          message: 'نشست پذیرش۲۴ این کاربر معتبر نیست یا منقضی شده است.',
        };
      }

      const freeTurnData = (await freeTurnRes.json().catch(() => ({}))) as Record<
        string,
        unknown
      >;
      if (typeof freeTurnData.status === 'number') {
        holdStatusCode = freeTurnData.status;
      }

      const ftResult =
        freeTurnData.result && typeof freeTurnData.result === 'object'
          ? (freeTurnData.result as Record<string, unknown>)
          : null;

      if (freeTurnRes.ok && freeTurnData.status === 1 && ftResult) {
        if (typeof ftResult.request_code === 'string' && ftResult.request_code.trim()) {
          requestCode = ftResult.request_code.trim();
        }
        if (Number(ftResult.from) > 0) {
          fromTs = Number(ftResult.from);
        }
        if (Number(ftResult.to) > 0) {
          toTs = Number(ftResult.to);
        }
        if (typeof ftResult.full_date === 'string' && ftResult.full_date.trim()) {
          slotText = ftResult.full_date.trim();
        }
      } else if (freeTurnData.status !== 1) {
        holdErrorMessage = extractPazireshErrorMessage(freeTurnData, '');
      }
    } catch {
      // Fallback to getFreeTurns + suspend
    }
  }

  // Step 2 Fallback: getFreeTurns + suspend when getFreeTurn didn't yield request_code
  if (!requestCode && center.userCenterId && center.serviceId && center.freeturn) {
    try {
      const turnsForm = new FormData();
      turnsForm.append('center_id', center.id);
      turnsForm.append('user_center_id', center.userCenterId);
      turnsForm.append('service_id', center.serviceId);
      turnsForm.append('server_id', serverIdStr);
      turnsForm.append('date', String(center.freeturn));
      turnsForm.append('terminal_id', terminalId);

      const turnsRes = await fetch(`${PAZIRESH_APIGW}/booking/v2/getFreeTurns`, {
        method: 'POST',
        headers: clinicCenterHeaders,
        body: turnsForm,
        signal: AbortSignal.timeout(12000),
      });

      if (turnsRes.ok) {
        const turnsData = (await turnsRes.json().catch(() => ({}))) as {
          status?: number;
          message?: string;
          result?: Array<{ from?: number; to?: number }>;
        };
        if (typeof turnsData.status === 'number') {
          holdStatusCode = turnsData.status;
        }
        const firstTurn = Array.isArray(turnsData.result) ? turnsData.result[0] : undefined;
        if (firstTurn && Number(firstTurn.from) > 0 && Number(firstTurn.to) > 0) {
          fromTs = Number(firstTurn.from);
          toTs = Number(firstTurn.to);
        }
      }

      const suspendForm = new FormData();
      suspendForm.append('center_id', center.id);
      suspendForm.append('user_center_id', center.userCenterId);
      suspendForm.append('service_id', center.serviceId);
      suspendForm.append('server_id', serverIdStr);
      suspendForm.append('from', String(fromTs));
      suspendForm.append('to', String(toTs));
      suspendForm.append('terminal_id', terminalId);

      const suspendRes = await fetch(`${PAZIRESH_APIGW}/booking/v2/suspend`, {
        method: 'POST',
        headers: clinicCenterHeaders,
        body: suspendForm,
        signal: AbortSignal.timeout(12000),
      });

      if (suspendRes.status === 401 || suspendRes.status === 403) {
        return {
          outcome: 'auth_required',
          freeturn: center.freeturn,
          slotText: slotText || 'نوبت باز موجود است',
          bookingUrl: center.bookingUrl,
          trackingCode: null,
          resolvedPazireshUserId: holderUserId,
          message: 'نشست پذیرش۲۴ این کاربر معتبر نیست یا منقضی شده است.',
        };
      }

      const suspendData = (await suspendRes.json().catch(() => ({}))) as Record<string, unknown>;
      if (typeof suspendData.status === 'number') {
        holdStatusCode = suspendData.status;
      }
      if (typeof suspendData.request_code === 'string' && suspendData.request_code.trim()) {
        requestCode = suspendData.request_code.trim();
      } else if (
        suspendData.result &&
        typeof suspendData.result === 'object' &&
        typeof (suspendData.result as Record<string, unknown>).request_code === 'string'
      ) {
        requestCode = String((suspendData.result as Record<string, unknown>).request_code).trim();
      } else if (!holdErrorMessage) {
        holdErrorMessage = extractPazireshErrorMessage(suspendData, '');
      }
    } catch {
      // Handled below if requestCode remains unset
    }
  }

  if (!requestCode) {
    if (holdStatusCode === 32 || holdStatusCode === 300) {
      return {
        outcome: 'no_slot',
        freeturn: null,
        slotText: null,
        bookingUrl: center.bookingUrl,
        trackingCode: null,
        resolvedPazireshUserId: holderUserId,
        message:
          holdErrorMessage ||
          'ظرفیت این نوبت تکمیل شده است؛ سفارش در صف بررسی خودکار باقی می‌ماند.',
      };
    }
    return {
      outcome: 'failed',
      freeturn: center.freeturn,
      slotText: slotText || null,
      bookingUrl: center.bookingUrl,
      trackingCode: null,
      resolvedPazireshUserId: holderUserId,
      message:
        holdErrorMessage ||
        'کد موقت نگهداشت زمان نوبت (request_code) از پذیرش۲۴ دریافت نشد؛ لطفاً چند لحظه دیگر دوباره تلاش کنید.',
    };
  }

  // Step 3: Official /booking/v2/book payload & headers (matches paziresh24/patient book.ts & booking.ts)
  const bookForm = new FormData();
  bookForm.append('request_code', requestCode);
  bookForm.append('center_id', center.id);
  bookForm.append('server_id', serverIdStr);
  bookForm.append('is_webview', '0');
  bookForm.append('first_name', params.patient.firstName.trim());
  bookForm.append('last_name', params.patient.lastName.trim());
  bookForm.append('gender', params.patient.gender === 'female' ? 'female' : 'male');
  bookForm.append('cell', cleanCell);
  if (selectedUserId) {
    bookForm.append('selected_user_id', selectedUserId);
  }
  if (params.patient.isForeigner) {
    bookForm.append('is_foreigner', '1');
  }
  if (cleanNationalCode) {
    bookForm.append('national_code', cleanNationalCode);
  }
  if (center.centerType === 3 || center.id === '5532') {
    const onlineChannel = await fetchDefaultOnlineChannel(profile.slug);
    bookForm.append('online_channel', onlineChannel);
  }

  const bookHeaders: Record<string, string> = {
    ...authHeaders,
    center_id: center.id,
    server_id: serverIdStr,
    terminal_id: terminalId,
    ...(center.userCenterId ? { user_center_id: center.userCenterId } : {}),
    ...(selectedUserId ? { user_id: selectedUserId } : {}),
  };

  const bookRes = await fetch(`${PAZIRESH_APIGW}/booking/v2/book`, {
    method: 'POST',
    headers: bookHeaders,
    body: bookForm,
    signal: AbortSignal.timeout(15000),
  });

  const bookBody = (await bookRes.json().catch(() => ({}))) as Record<string, unknown>;

  if (bookRes.status === 401 || bookRes.status === 403) {
    return {
      outcome: 'auth_required',
      freeturn: center.freeturn,
      slotText: slotText || 'نوبت باز موجود است',
      bookingUrl: center.bookingUrl,
      trackingCode: null,
      resolvedPazireshUserId: holderUserId,
      message: extractPazireshErrorMessage(
        bookBody,
        'نشست پذیرش۲۴ این کاربر معتبر نیست یا منقضی شده است (401).'
      ),
    };
  }

  if (bookBody.status === 32 || bookBody.status === 300) {
    return {
      outcome: 'no_slot',
      freeturn: null,
      slotText: null,
      bookingUrl: center.bookingUrl,
      trackingCode: null,
      resolvedPazireshUserId: holderUserId,
      message: extractPazireshErrorMessage(
        bookBody,
        'ظرفیت نوبت تکمیل شده است؛ سفارش در صف بررسی خودکار باقی می‌ماند.'
      ),
    };
  }

  const nestedResult =
    bookBody.result && typeof bookBody.result === 'object'
      ? (bookBody.result as Record<string, unknown>)
      : null;
  const bookInfo =
    bookBody.book_info && typeof bookBody.book_info === 'object'
      ? (bookBody.book_info as Record<string, unknown>)
      : null;

  const refCode: string | null =
    (typeof bookBody.ref_id === 'string' && bookBody.ref_id) ||
    (typeof bookBody.reference_id === 'string' && bookBody.reference_id) ||
    (typeof bookBody.tracking_code === 'string' && bookBody.tracking_code) ||
    (typeof bookBody.book_id === 'string' && bookBody.book_id) ||
    (bookInfo && typeof bookInfo.ref_id === 'string' && bookInfo.ref_id) ||
    (bookInfo && typeof bookInfo.tracking_code === 'string' && bookInfo.tracking_code) ||
    (bookInfo && typeof bookInfo.id === 'string' && bookInfo.id) ||
    (bookInfo && typeof bookInfo.id === 'number' && String(bookInfo.id)) ||
    (nestedResult && typeof nestedResult.ref_id === 'string' && nestedResult.ref_id) ||
    null;

  if (bookRes.ok && (bookBody.status === 1 || bookBody.status === 'SUCCESS' || refCode)) {
    const bookIdForUrl =
      (bookInfo && (typeof bookInfo.id === 'string' || typeof bookInfo.id === 'number')
        ? String(bookInfo.id)
        : null) || null;
    const receiptBookingUrl = bookIdForUrl
      ? `${PAZIRESH_WEB}/receipt/${encodeURIComponent(center.id)}/${encodeURIComponent(bookIdForUrl)}/`
      : center.bookingUrl;

    return {
      outcome: 'booked',
      freeturn: fromTs,
      slotText: slotText || formatUnixToShamsi(fromTs) || 'ثبت شده',
      bookingUrl: receiptBookingUrl,
      trackingCode: refCode || 'ثبت شد',
      centerAddress: center.address || profile.address || null,
      centerPhone: center.phone || null,
      resolvedPazireshUserId: holderUserId,
      message:
        typeof bookBody.message === 'string' && bookBody.message
          ? bookBody.message
          : 'نوبت با موفقیت در پذیرش۲۴ ثبت شد.',
    };
  }

  return {
    outcome: 'failed',
    freeturn: center.freeturn,
    slotText: slotText || null,
    bookingUrl: center.bookingUrl,
    trackingCode: null,
    resolvedPazireshUserId: holderUserId,
    message: extractPazireshErrorMessage(
      bookBody,
      `خطای درگاه نوبت‌دهی پذیرش۲۴ (کد ${bookRes.status})`
    ),
  };
}
