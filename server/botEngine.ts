import crypto from 'crypto';
import type {
  AlertLogItem,
  AutoBookingOrder,
  PazireshDoctorSummary,
  SimulatorInlineButton,
  TelegramBotStatus,
  WatchItem,
} from '../src/types/bot.ts';
import {
  attemptPazireshAutoBooking,
  extractDoctorSlug,
  fetchDoctorFullProfile,
  formatUnixToShamsi,
  getCenterBookingCategory,
  isPazireshSessionConfigured,
  isSupportedAppointmentCenterType,
  isValidIranianNationalCode,
  maskNationalCode,
  maskPhone,
  normalizeDigits,
  normalizeIranianMobile,
  requestPazireshOtp,
  searchPazireshDoctors,
  verifyPazireshLogin,
  type PazireshLoginResult,
} from './paziresh.ts';
import {
  loadState,
  saveState,
  type StoredPatientRecord,
  type StoredUserAccount,
} from './store.ts';

interface TelegramUser {
  id: number;
  first_name?: string;
  username?: string;
}

interface TelegramInlineButton {
  text: string;
  callback_data?: string;
  url?: string;
}

interface BotReplyPayload {
  text: string;
  inlineKeyboard?: SimulatorInlineButton[][];
}

type ChatWizardState =
  | {
      step: 'auth_awaiting_phone';
    }
  | {
      step: 'auth_awaiting_otp';
      cell: string;
      terminalId: string;
      hasStaticPassword: boolean;
    }
  | {
      step: 'awaiting_name' | 'awaiting_national_code' | 'awaiting_cell' | 'awaiting_doctor';
      firstName?: string;
      lastName?: string;
      nationalCode?: string;
      patientId?: string;
    };

const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

// Temporary per-chat caches (cleared on restart)
const chatSearchCache = new Map<string, PazireshDoctorSummary[]>();
const chatBookDoctorCache = new Map<string, PazireshDoctorSummary[]>();
const chatWizardMap = new Map<string, ChatWizardState>();

let pollingTimer: ReturnType<typeof setTimeout> | null = null;
let pollingActive = false;
let pollingUserStopped = false;
let consecutivePollErrors = 0;
let monitorTimer: ReturnType<typeof setInterval> | null = null;
let monitorActive = false;
const serverStartedAt = Date.now();
let botIdentity: { username: string | null; firstName: string | null } = {
  username: null,
  firstName: null,
};
let webhookState: { url: string | null; pendingUpdateCount: number } = {
  url: null,
  pendingUpdateCount: 0,
};
let lastPollingError: string | null = null;

interface TelegramUpdatePayload {
  update_id: number;
  message?: { chat?: { id?: number }; text?: string };
  callback_query?: {
    id: string;
    data?: string;
    message?: { chat?: { id?: number } };
  };
}

interface TelegramWebhookInfo {
  url?: string;
  has_custom_certificate?: boolean;
  pending_update_count?: number;
  last_error_message?: string;
}

function isPrivateOrLocalHostname(hostname: string): boolean {
  const host = hostname.toLowerCase();
  if (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '0.0.0.0' ||
    host === '::1' ||
    host.endsWith('.local')
  ) {
    return true;
  }
  const ipv4Match = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4Match) {
    const a = Number(ipv4Match[1]);
    const b = Number(ipv4Match[2]);
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 192 && b === 168) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 169 && b === 254) return true;
  }
  return false;
}

export function getPublicAppUrl(): string | null {
  const raw = (process.env.APP_URL || '').trim();
  if (!raw || raw === 'MY_APP_URL') return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:' || isPrivateOrLocalHostname(parsed.hostname)) {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

function getWebhookSecretToken(): string {
  const custom = (process.env.TELEGRAM_WEBHOOK_SECRET || '').trim();
  if (custom && /^[A-Za-z0-9_-]{8,128}$/.test(custom)) {
    return custom;
  }
  const botToken = getTelegramToken();
  if (!botToken) return '';
  return crypto
    .createHmac('sha256', botToken)
    .update('paziresh24-tg-webhook-v1')
    .digest('hex')
    .slice(0, 48);
}

export function verifyTelegramWebhookSecret(headerValue: string | undefined): boolean {
  const expected = getWebhookSecretToken();
  if (!expected || !headerValue) return false;
  const a = Buffer.from(headerValue.trim(), 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function hashSessionToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function isRealTelegramChat(chatId: string): boolean {
  return Boolean(chatId && chatId !== 'web-simulator' && !chatId.startsWith('sim:'));
}

export function createWebSessionForUser(userId: string): string {
  const state = loadState();
  const now = Date.now();
  const plainToken = crypto.randomBytes(32).toString('hex');
  const tokenHash = hashSessionToken(plainToken);

  state.webSessions = state.webSessions.filter((s) => s.expiresAt > now);
  state.webSessions.push({
    tokenHash,
    userId,
    expiresAt: now + SESSION_TTL_MS,
  });
  saveState(state);
  return plainToken;
}

export function resolveWebSessionUser(bearerToken: string): StoredUserAccount | null {
  const cleanToken = bearerToken.trim();
  if (!cleanToken) return null;
  const state = loadState();
  const now = Date.now();
  const tokenHash = hashSessionToken(cleanToken);
  const sess = state.webSessions.find((s) => s.tokenHash === tokenHash && s.expiresAt > now);
  if (!sess) return null;
  return state.users.find((u) => u.id === sess.userId) || null;
}

export function revokeWebSession(bearerToken: string): void {
  const cleanToken = bearerToken.trim();
  if (!cleanToken) return;
  const state = loadState();
  const tokenHash = hashSessionToken(cleanToken);
  const prevLen = state.webSessions.length;
  state.webSessions = state.webSessions.filter((s) => s.tokenHash !== tokenHash);
  if (state.webSessions.length !== prevLen) {
    saveState(state);
  }
}

export function findUserByTelegramChatId(chatId: string): StoredUserAccount | null {
  if (!isRealTelegramChat(chatId)) return null;
  const state = loadState();
  return state.users.find((u) => u.telegramChatIds.includes(chatId)) || null;
}

export function unlinkTelegramChatId(chatId: string): boolean {
  if (!isRealTelegramChat(chatId)) return false;
  const state = loadState();
  let changed = false;
  for (const user of state.users) {
    if (user.telegramChatIds.includes(chatId)) {
      user.telegramChatIds = user.telegramChatIds.filter((id) => id !== chatId);
      changed = true;
    }
  }
  if (changed) {
    saveState(state);
  }
  return changed;
}

export function upsertUserAfterPazireshLogin(params: {
  cell: string;
  loginResult: PazireshLoginResult;
  telegramChatId?: string;
}): StoredUserAccount {
  const cleanCell = normalizeIranianMobile(params.cell);
  if (!cleanCell) {
    throw new Error('شماره موبایل معتبر نیست.');
  }

  const state = loadState();
  const nowIso = new Date().toISOString();

  if (params.telegramChatId && isRealTelegramChat(params.telegramChatId)) {
    for (const u of state.users) {
      u.telegramChatIds = u.telegramChatIds.filter((id) => id !== params.telegramChatId);
    }
  }

  let user = state.users.find((u) => u.cell === cleanCell);
  const fullNameFromMe = [params.loginResult.firstName, params.loginResult.lastName]
    .filter(Boolean)
    .join(' ')
    .trim();

  if (user) {
    if (fullNameFromMe) {
      user.displayName = fullNameFromMe;
    } else if (!user.displayName) {
      user.displayName = params.loginResult.displayName;
    }
    user.terminalId = params.loginResult.terminalId;
    if (params.loginResult.pazireshUserId) {
      user.pazireshUserId = params.loginResult.pazireshUserId;
    }
    user.pazireshToken = params.loginResult.token;
    user.pazireshCookies = params.loginResult.cookiesHeader;
    user.lastLoginAt = nowIso;
    if (
      params.telegramChatId &&
      isRealTelegramChat(params.telegramChatId) &&
      !user.telegramChatIds.includes(params.telegramChatId)
    ) {
      user.telegramChatIds.push(params.telegramChatId);
    }
  } else {
    user = {
      id: crypto.randomUUID().slice(0, 12),
      cell: cleanCell,
      displayName: fullNameFromMe || params.loginResult.displayName || maskPhone(cleanCell),
      terminalId: params.loginResult.terminalId,
      pazireshUserId: params.loginResult.pazireshUserId,
      pazireshToken: params.loginResult.token,
      pazireshCookies: params.loginResult.cookiesHeader,
      telegramChatIds:
        params.telegramChatId && isRealTelegramChat(params.telegramChatId)
          ? [params.telegramChatId]
          : [],
      createdAt: nowIso,
      lastLoginAt: nowIso,
    };
    state.users.unshift(user);
  }

  saveState(state);

  if (
    params.loginResult.firstName &&
    params.loginResult.lastName &&
    params.loginResult.nationalCode &&
    isValidIranianNationalCode(params.loginResult.nationalCode)
  ) {
    try {
      createOrUpdatePatient({
        ownerUserId: user.id,
        firstName: params.loginResult.firstName,
        lastName: params.loginResult.lastName,
        nationalCode: params.loginResult.nationalCode,
        cell: cleanCell,
      });
    } catch {
      // Non-fatal if Paziresh24 /me profile is incomplete
    }
  }

  return user;
}

function getTelegramToken(): string {
  return (process.env.TELEGRAM_BOT_TOKEN || '').trim();
}

export async function callTelegramApi<T>(
  method: string,
  body?: Record<string, unknown>
): Promise<T> {
  const token = getTelegramToken();
  if (!token) {
    throw new Error('TELEGRAM_BOT_TOKEN تنظیم نشده است.');
  }
  const url = `https://api.telegram.org/bot${token}/${method}`;
  const response = await fetch(url, {
    method: body ? 'POST' : 'GET',
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(25000),
  });
  const data = (await response.json()) as {
    ok?: boolean;
    result?: T;
    description?: string;
  };
  if (!response.ok || !data.ok) {
    throw new Error(data.description || `Telegram API error (${response.status})`);
  }
  return data.result as T;
}

function toTelegramKeyboard(
  rows?: SimulatorInlineButton[][]
): { inline_keyboard: TelegramInlineButton[][] } | undefined {
  if (!rows || rows.length === 0) return undefined;
  return {
    inline_keyboard: rows.map((row) =>
      row.map((btn) =>
        btn.url
          ? { text: btn.text, url: btn.url }
          : { text: btn.text, callback_data: btn.callbackData || 'noop' }
      )
    ),
  };
}

export async function sendTelegramMessage(
  chatId: string,
  payload: BotReplyPayload
): Promise<boolean> {
  if (!getTelegramToken() || !isRealTelegramChat(chatId)) {
    return false;
  }
  try {
    await callTelegramApi('sendMessage', {
      chat_id: chatId,
      text: payload.text,
      disable_web_page_preview: true,
      reply_markup: toTelegramKeyboard(payload.inlineKeyboard),
    });
    return true;
  } catch (err) {
    lastPollingError = err instanceof Error ? err.message : 'خطا در ارسال پیام تلگرام';
    return false;
  }
}

export function createOrUpdatePatient(input: {
  ownerUserId: string;
  firstName: string;
  lastName: string;
  nationalCode: string;
  cell: string;
  gender?: 'male' | 'female';
  isForeigner?: boolean;
}): StoredPatientRecord {
  const firstName = input.firstName.trim();
  const lastName = input.lastName.trim();
  const cleanCode = normalizeDigits(input.nationalCode).replace(/\D/g, '');
  const cleanCell = normalizeIranianMobile(input.cell);

  if (!firstName || firstName.length > 60) {
    throw new Error('نام بیمار را به درستی وارد کنید.');
  }
  if (!lastName || lastName.length > 60) {
    throw new Error('نام خانوادگی بیمار را به درستی وارد کنید.');
  }
  if (!input.isForeigner && !isValidIranianNationalCode(cleanCode)) {
    throw new Error('کد ملی ۱۰ رقمی معتبر نیست.');
  }
  if (!cleanCell) {
    throw new Error('شماره موبایل معتبر نیست (مثال: 09123456789).');
  }

  const state = loadState();
  const existing = state.patients.find(
    (p) => p.ownerUserId === input.ownerUserId && p.nationalCode === cleanCode
  );
  if (existing) {
    existing.firstName = firstName;
    existing.lastName = lastName;
    existing.cell = cleanCell;
    existing.gender = input.gender === 'female' ? 'female' : 'male';
    existing.isForeigner = Boolean(input.isForeigner);
    saveState(state);
    return existing;
  }

  const record: StoredPatientRecord = {
    id: crypto.randomUUID().slice(0, 8),
    ownerUserId: input.ownerUserId,
    firstName,
    lastName,
    nationalCode: cleanCode,
    cell: cleanCell,
    gender: input.gender === 'female' ? 'female' : 'male',
    isForeigner: Boolean(input.isForeigner),
    createdAt: new Date().toISOString(),
  };

  state.patients.unshift(record);
  saveState(state);
  return record;
}

function formatBookedAtShamsi(iso: string | null | undefined): string {
  if (!iso) return 'هم‌اکنون';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'هم‌اکنون';
  try {
    return new Intl.DateTimeFormat('fa-IR-u-ca-persian', {
      dateStyle: 'medium',
      timeStyle: 'short',
      timeZone: 'Asia/Tehran',
    }).format(d);
  } catch {
    return d.toLocaleString('fa-IR');
  }
}

export function buildOrderReceiptText(order: AutoBookingOrder): string {
  const receiptNo = order.receiptNumber || `P24-${order.id.toUpperCase()}`;
  const bookingTypeLabel =
    order.bookingType === 'online' ? 'نوبت اینترنتی (ویزیت آنلاین)' : 'مراجعه حضوری';
  const lines = [
    '🧾 رسید رسمی ثبت نوبت پذیرش۲۴',
    '────────────────────',
    `شماره رسید: ${receiptNo}`,
    'وضعیت: ✅ ثبت قطعی نوبت',
    `نوع نوبت: ${bookingTypeLabel}`,
    `بیمار: ${order.patientFullName} (کد ملی: ${order.patientNationalCodeMasked} · موبایل: ${order.patientCellMasked})`,
    `پزشک: ${order.doctorName} (${order.expertise})`,
    `مرکز درمانی: ${order.centerName}`,
  ];
  if (order.centerAddress) {
    lines.push(`نشانی: ${order.centerAddress}`);
  }
  if (order.centerPhone) {
    lines.push(`تلفن مرکز: ${order.centerPhone}`);
  }
  lines.push(
    `زمان نوبت: ${order.bookedSlotText || 'ثبت شده'}`,
    `کد رهگیری پذیرش۲۴: ${order.trackingCode || 'ثبت شد'}`,
    `تاریخ صدور رسید: ${formatBookedAtShamsi(order.bookedAt || order.lastAttemptAt)}`,
    '────────────────────',
    `لینک پیگیری: ${order.bookingUrl}`
  );
  return lines.join('\n');
}

export function createAutoBookingOrder(params: {
  ownerUserId: string;
  patient: StoredPatientRecord;
  doctor: PazireshDoctorSummary;
  centerId: string;
  autoExecute?: boolean;
  chatId?: string;
}): AutoBookingOrder {
  const state = loadState();
  const bookableCenters = params.doctor.centers.filter((c) => c.canBooking !== false);
  const center =
    params.doctor.centers.find((c) => c.id === params.centerId) ||
    bookableCenters[0] ||
    params.doctor.centers[0];

  if (center && (!isSupportedAppointmentCenterType(center.centerType) || center.canBooking === false)) {
    throw new Error(
      'این ربات فقط نوبت‌دهی اینترنتی (ویزیت آنلاین) و مراجعه حضوری فعال را پشتیبانی می‌کند.'
    );
  }

  const order: AutoBookingOrder = {
    id: crypto.randomUUID().slice(0, 8),
    ownerUserId: params.ownerUserId,
    patientId: params.patient.id,
    patientFullName: `${params.patient.firstName} ${params.patient.lastName}`,
    patientNationalCodeMasked: maskNationalCode(params.patient.nationalCode),
    patientCellMasked: maskPhone(params.patient.cell),
    slug: params.doctor.slug,
    doctorName: params.doctor.title,
    expertise: params.doctor.expertise,
    centerId: center ? center.id : 'default',
    centerName: center ? center.name : 'مطب / ویزیت آنلاین',
    bookingType: center ? getCenterBookingCategory(center.centerType) : 'presence',
    centerAddress: center?.address || params.doctor.address || null,
    centerPhone: center?.phone || null,
    userCenterId: center ? center.userCenterId : null,
    serviceId: center ? center.serviceId : null,
    serverId: center ? center.serverId : 1,
    bookingUrl: center ? center.bookingUrl : params.doctor.profileUrl,
    autoExecute: params.autoExecute !== false,
    status: 'queued',
    lastAttemptAt: null,
    lastFreeturnChecked: null,
    lastResultMessage: 'سفارش ثبت شد و آماده بررسی و رزرو است.',
    trackingCode: null,
    receiptNumber: null,
    bookedSlotText: null,
    bookedAt: null,
    chatIds: params.chatId ? [params.chatId] : ['web-simulator'],
    createdAt: new Date().toISOString(),
  };

  state.bookingOrders.unshift(order);
  saveState(state);
  return order;
}

export async function executeBookingOrder(orderId: string): Promise<AutoBookingOrder | null> {
  const state = loadState();
  const order = state.bookingOrders.find((o) => o.id === orderId);
  if (!order) return null;

  const patient = state.patients.find(
    (p) => p.id === order.patientId && p.ownerUserId === order.ownerUserId
  );
  if (!patient) {
    order.status = 'failed';
    order.lastAttemptAt = new Date().toISOString();
    order.lastResultMessage = 'پرونده بیمار یافت نشد.';
    saveState(state);
    return order;
  }

  const ownerUser = state.users.find((u) => u.id === order.ownerUserId) || null;
  const prevFreeturnChecked = order.lastFreeturnChecked;

  const targetChats = Array.from(
    new Set([
      ...order.chatIds.filter(isRealTelegramChat),
      ...(ownerUser?.telegramChatIds.filter(isRealTelegramChat) || []),
    ])
  );

  try {
    const result = await attemptPazireshAutoBooking({
      slug: order.slug,
      centerId: order.centerId,
      userAuth: ownerUser
        ? {
            token: ownerUser.pazireshToken,
            cookiesHeader: ownerUser.pazireshCookies,
            terminalId: ownerUser.terminalId,
            pazireshUserId: ownerUser.pazireshUserId ?? null,
          }
        : undefined,
      patient: {
        firstName: patient.firstName,
        lastName: patient.lastName,
        nationalCode: patient.nationalCode,
        cell: patient.cell,
        gender: patient.gender,
        isForeigner: patient.isForeigner,
      },
    });

    if (ownerUser && result.resolvedPazireshUserId && !ownerUser.pazireshUserId) {
      ownerUser.pazireshUserId = result.resolvedPazireshUserId;
    }

    order.lastAttemptAt = new Date().toISOString();
    order.bookingUrl = result.bookingUrl;
    order.lastResultMessage = result.message;

    if (result.outcome === 'booked') {
      order.status = 'booked';
      order.autoExecute = false;
      order.trackingCode = result.trackingCode;
      order.bookedSlotText = result.slotText;
      order.lastFreeturnChecked = result.freeturn;
      order.bookedAt = order.bookedAt || order.lastAttemptAt;
      order.receiptNumber = order.receiptNumber || `P24-${order.id.toUpperCase()}`;
      order.centerAddress = result.centerAddress ?? order.centerAddress ?? null;
      order.centerPhone = result.centerPhone ?? order.centerPhone ?? null;

      const receiptText = buildOrderReceiptText(order);
      for (const chatId of targetChats) {
        await sendTelegramMessage(chatId, {
          text: receiptText,
          inlineKeyboard: [
            [
              { text: '🧾 دریافت مجدد رسید', callbackData: `receipt:${order.id}` },
              { text: '🔗 صفحه پزشک', url: order.bookingUrl },
            ],
          ],
        });
      }
    } else if (result.outcome === 'auth_required') {
      order.status = 'auth_required';
      order.bookedSlotText = result.slotText;
      const slotChanged = Boolean(result.freeturn && result.freeturn !== prevFreeturnChecked);
      order.lastFreeturnChecked = result.freeturn;

      if (slotChanged) {
        for (const chatId of targetChats) {
          await sendTelegramMessage(chatId, {
            text:
              `🔔 نوبت خالی برای سفارش رزرو پیدا شد!\n\n` +
              `👤 بیمار: ${order.patientFullName} (${order.patientNationalCodeMasked})\n` +
              `👨‍⚕️ پزشک: ${order.doctorName}\n` +
              `🏥 مرکز: ${order.centerName}\n` +
              `🗓 اولین نوبت: ${result.slotText || 'موجود'}\n` +
              `\nنشست پذیرش۲۴ این حساب نیاز به ورود مجدد دارد یا می‌توانید مستقیماً در سایت نوبت را ثبت کنید:`,
            inlineKeyboard: [
              [{ text: '🗓 تکمیل فوری رزرو', url: order.bookingUrl }],
              [{ text: '🔐 ورود مجدد به پذیرش۲۴', callbackData: 'auth:login' }],
            ],
          });
        }
      }
    } else if (result.outcome === 'no_slot') {
      order.status = 'queued';
      order.lastFreeturnChecked = null;
    } else {
      order.status = 'failed';
      order.lastFreeturnChecked = result.freeturn;
    }

    state.totalChecks += 1;
    saveState(state);
    return order;
  } catch (err) {
    order.lastAttemptAt = new Date().toISOString();
    order.status = 'failed';
    order.lastResultMessage =
      err instanceof Error ? err.message : 'خطا در اجرای رزرو خودکار پذیرش۲۴';
    state.totalChecks += 1;
    saveState(state);
    return order;
  }
}

export function addOrUpdateWatch(params: {
  ownerUserId: string;
  doctor: PazireshDoctorSummary;
  centerId: string;
  intervalSeconds: number;
  chatId?: string;
}): { watch: WatchItem; created: boolean } {
  const state = loadState();
  const center =
    params.doctor.centers.find((c) => c.id === params.centerId) || params.doctor.centers[0];

  const centerId = center ? center.id : 'default';
  const centerName = center ? center.name : 'مطب / ویزیت آنلاین';
  const centerType = center ? center.centerType : 1;
  const bookingUrl = center ? center.bookingUrl : params.doctor.profileUrl;
  const freeturn = center ? center.freeturn : null;
  const freeturnText = center ? center.freeturnText : null;
  const availableTime = center ? center.availableTime : null;

  const existing = state.watches.find(
    (w) =>
      w.ownerUserId === params.ownerUserId &&
      w.slug === params.doctor.slug &&
      w.centerId === centerId
  );

  if (existing) {
    if (params.chatId && !existing.chatIds.includes(params.chatId)) {
      existing.chatIds.push(params.chatId);
    }
    existing.active = true;
    existing.intervalSeconds = params.intervalSeconds;
    existing.lastFreeturn = freeturn;
    existing.lastFreeturnText = freeturnText;
    existing.lastAvailableTime = availableTime;
    existing.lastCheckedAt = new Date().toISOString();
    existing.status = freeturn || freeturnText ? 'available' : 'waiting';
    saveState(state);
    return { watch: existing, created: false };
  }

  const newWatch: WatchItem = {
    id: crypto.randomUUID().slice(0, 8),
    ownerUserId: params.ownerUserId,
    slug: params.doctor.slug,
    doctorName: params.doctor.title,
    expertise: params.doctor.expertise,
    centerId,
    centerName,
    centerType,
    bookingUrl,
    intervalSeconds: Math.min(3600, Math.max(15, params.intervalSeconds)),
    active: true,
    chatIds: params.chatId ? [params.chatId] : ['web-simulator'],
    lastCheckedAt: new Date().toISOString(),
    lastFreeturn: freeturn,
    lastFreeturnText: freeturnText,
    lastAvailableTime: availableTime,
    status: freeturn || freeturnText ? 'available' : 'waiting',
    errorMessage: null,
    alertsSent: 0,
    createdAt: new Date().toISOString(),
  };

  state.watches.unshift(newWatch);
  saveState(state);
  return { watch: newWatch, created: true };
}

export async function checkSingleWatch(watchId: string): Promise<WatchItem | null> {
  const state = loadState();
  const watch = state.watches.find((w) => w.id === watchId);
  if (!watch) return null;

  const ownerUser = state.users.find((u) => u.id === watch.ownerUserId) || null;

  try {
    const profile = await fetchDoctorFullProfile(watch.slug);
    const center =
      profile.centers.find((c) => c.id === watch.centerId) || profile.centers[0] || null;

    const prevFreeturn = watch.lastFreeturn;
    const prevText = watch.lastFreeturnText;
    const nextFreeturn = center?.freeturn ?? null;
    const nextText = center?.freeturnText ?? null;
    const nextAvailableTime = center?.availableTime ?? null;

    watch.lastCheckedAt = new Date().toISOString();
    watch.errorMessage = null;
    watch.lastFreeturn = nextFreeturn;
    watch.lastFreeturnText = nextText;
    watch.lastAvailableTime = nextAvailableTime;
    if (center?.bookingUrl) {
      watch.bookingUrl = center.bookingUrl;
    }

    const hasOpenSlot = Boolean(nextFreeturn || nextText);
    watch.status = watch.active ? (hasOpenSlot ? 'available' : 'waiting') : 'paused';

    const becameAvailable = !prevFreeturn && Boolean(nextFreeturn);
    const movedEarlier =
      Boolean(prevFreeturn) && Boolean(nextFreeturn) && nextFreeturn! < prevFreeturn!;
    const textChangedToOpen = !prevText && Boolean(nextText);

    if (watch.active && (becameAvailable || movedEarlier || textChangedToOpen)) {
      const displayTime = nextText || formatUnixToShamsi(nextFreeturn) || 'نوبت جدید باز شد';
      const telegramRecipients = Array.from(
        new Set([
          ...watch.chatIds.filter(isRealTelegramChat),
          ...(ownerUser?.telegramChatIds.filter(isRealTelegramChat) || []),
        ])
      );
      let deliveredCount = 0;

      for (const chatId of telegramRecipients) {
        const sent = await sendTelegramMessage(chatId, {
          text:
            `🔔 نوبت جدید در پذیرش۲۴ باز شد!\n\n` +
            `👨‍⚕️ ${watch.doctorName}\n` +
            `🏥 ${watch.centerName}\n` +
            `🗓 زمان نوبت: ${displayTime}\n\n` +
            `برای تکمیل سریع نوبت روی دکمه زیر بزنید:`,
          inlineKeyboard: [[{ text: '🗓 رزرو فوری در پذیرش۲۴', url: watch.bookingUrl }]],
        });
        if (sent) deliveredCount += 1;
      }

      watch.alertsSent += 1;
      const alertLog: AlertLogItem = {
        id: crypto.randomUUID().slice(0, 8),
        ownerUserId: watch.ownerUserId,
        watchId: watch.id,
        doctorName: watch.doctorName,
        centerName: watch.centerName,
        freeturnText: displayTime,
        bookingUrl: watch.bookingUrl,
        deliveredToTelegram: deliveredCount > 0,
        recipientCount: telegramRecipients.length,
        createdAt: new Date().toISOString(),
      };
      state.alerts = [alertLog, ...state.alerts].slice(0, 100);
    }

    state.totalChecks += 1;
    saveState(state);
    return watch;
  } catch (err) {
    watch.lastCheckedAt = new Date().toISOString();
    watch.status = 'error';
    watch.errorMessage = err instanceof Error ? err.message : 'خطا در بررسی پذیرش۲۴';
    state.totalChecks += 1;
    saveState(state);
    return watch;
  }
}

export async function runMonitorCycle(
  forceAll = false,
  onlyOwnerUserId?: string
): Promise<void> {
  const state = loadState();
  const nowMs = Date.now();
  const activeWatches = state.watches.filter(
    (w) => w.active && (!onlyOwnerUserId || w.ownerUserId === onlyOwnerUserId)
  );

  for (const watch of activeWatches) {
    const lastMs = watch.lastCheckedAt ? new Date(watch.lastCheckedAt).getTime() : 0;
    const due = forceAll || nowMs - lastMs >= watch.intervalSeconds * 1000;
    if (due) {
      await checkSingleWatch(watch.id);
    }
  }

  const activeOrders = state.bookingOrders.filter(
    (o) =>
      o.autoExecute &&
      o.status !== 'booked' &&
      o.status !== 'paused' &&
      (!onlyOwnerUserId || o.ownerUserId === onlyOwnerUserId)
  );

  for (const order of activeOrders) {
    const lastMs = order.lastAttemptAt ? new Date(order.lastAttemptAt).getTime() : 0;
    const due = forceAll || nowMs - lastMs >= 45000;
    if (due) {
      await executeBookingOrder(order.id);
    }
  }

  const freshState = loadState();
  freshState.lastMonitorCycleAt = new Date().toISOString();
  saveState(freshState);
}

export function startMonitorLoop(): void {
  if (monitorTimer) return;
  monitorActive = true;
  monitorTimer = setInterval(() => {
    void runMonitorCycle(false);
    void ensureTelegramConnectionAlive();
  }, 15000);
}

export function stopMonitorLoop(): void {
  if (monitorTimer) {
    clearInterval(monitorTimer);
    monitorTimer = null;
  }
  monitorActive = false;
}

async function resolveDoctorForBookingWizard(
  chatId: string,
  queryOrUrl: string
): Promise<BotReplyPayload> {
  const slug = extractDoctorSlug(queryOrUrl);
  let docs: PazireshDoctorSummary[] = [];

  if (slug && queryOrUrl.includes('paziresh24.com')) {
    const prof = await fetchDoctorFullProfile(slug);
    docs = [prof];
  } else {
    docs = (await searchPazireshDoctors(queryOrUrl)).slice(0, 5);
  }

  if (docs.length === 0) {
    return {
      text: 'پزشکی با این مشخصات پیدا نشد. لطفاً نام پزشک یا لینک صفحه پذیرش۲۴ را دوباره بفرستید (یا /cancel بزنید):',
    };
  }

  chatBookDoctorCache.set(chatId, docs);
  chatWizardMap.delete(chatId);

  const lines = ['👨‍⚕️ پزشک مورد نظر را برای رزرو خودکار انتخاب کنید:\n'];
  const keyboard: SimulatorInlineButton[][] = [];

  docs.forEach((d, idx) => {
    lines.push(`${idx + 1}. ${d.title} (${d.expertise})`);
    keyboard.push([
      {
        text: `🩺 انتخاب ${d.title.slice(0, 26)}`,
        callbackData: `bookdoc:${idx}`,
      },
    ]);
  });

  return { text: lines.join('\n'), inlineKeyboard: keyboard };
}

function buildLoginRequiredReply(): BotReplyPayload {
  return {
    text:
      '🔐 برای حفظ امنیت و اتصال شخصی شما به پذیرش۲۴، ابتدا باید با شماره موبایل خودتان وارد شوید.\n\n' +
      'با ورود پیامکی، هم حساب پذیرش۲۴ شما به ربات متصل می‌شود و هم تمام سفارش‌ها و اطلاعات بیماران فقط در حساب شخصی خودتان نگهداری می‌شوند.',
    inlineKeyboard: [[{ text: '🔐 ورود با شماره موبایل پذیرش۲۴', callbackData: 'auth:login' }]],
  };
}

function buildAuthenticatedMenuReply(user: StoredUserAccount, isTelegram: boolean): BotReplyPayload {
  const keyboard: SimulatorInlineButton[][] = [
    [
      { text: '📝 رزرو خودکار نوبت (/book)', callbackData: 'menu:book' },
      { text: '📦 سفارش‌های رزرو', callbackData: 'menu:orders' },
    ],
    [
      { text: '📋 لیست پایش من', callbackData: 'menu:list' },
      { text: '⚡ بررسی فوری', callbackData: 'menu:check' },
    ],
  ];
  if (isTelegram) {
    keyboard.push([{ text: '🚪 خروج از حساب', callbackData: 'auth:logout' }]);
  }

  return {
    text:
      `🏥 خوش آمدید ${user.displayName} (${maskPhone(user.cell)})\n` +
      `ربات خودکار نوبت اینترنتی (ویزیت آنلاین) و مراجعه حضوری پذیرش۲۴ آماده خدمت‌رسانی است.\n\n` +
      'دستورات ربات:\n' +
      '• /book ثبت اطلاعات بیمار + انتخاب پزشک برای رزرو خودکار\n' +
      '• /orders لیست سفارش‌های رزرو خودکار شما\n' +
      '• /patients لیست بیماران ذخیره‌شده شما\n' +
      '• /search نام پزشک یا تخصص (مثال: /search ارتوپدی)\n' +
      '• /watch لینک پذیرش۲۴ پزشک برای پایش\n' +
      '• /list مشاهده لیست پایش شما\n' +
      '• /check بررسی فوری نوبت‌ها' +
      (isTelegram ? '\n• /logout خروج از حساب و قطع اتصال تلگرام' : ''),
    inlineKeyboard: keyboard,
  };
}

export async function handleBotCommandOrCallback(params: {
  chatId: string;
  text?: string;
  callbackData?: string;
  authenticatedUserId?: string;
}): Promise<BotReplyPayload> {
  try {
    return await handleBotCommandOrCallbackInner(params);
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'خطای ارتباط با پذیرش۲۴';
    const friendly =
      msg.toLowerCase().includes('timeout') || msg.toLowerCase().includes('abort')
        ? 'پاسخ‌دهی سرور پذیرش۲۴ کمی طول کشید. لطفاً چند ثانیه دیگر دوباره تلاش کنید.'
        : msg;
    return {
      text: `⚠️ ${friendly}`,
      inlineKeyboard: [[{ text: '🏠 بازگشت به منوی اصلی', callbackData: 'menu:home' }]],
    };
  }
}

async function handleBotCommandOrCallbackInner(params: {
  chatId: string;
  text?: string;
  callbackData?: string;
  authenticatedUserId?: string;
}): Promise<BotReplyPayload> {
  const state = loadState();
  const isTelegram = isRealTelegramChat(params.chatId);

  if (isTelegram && !state.subscribers.includes(params.chatId)) {
    state.subscribers.push(params.chatId);
    saveState(state);
  }

  const rawText = (params.text || '').trim();
  const cb = params.callbackData;

  if (rawText === '/cancel') {
    chatWizardMap.delete(params.chatId);
    return { text: 'عملیات جاری لغو شد. برای بازگشت /start بزنید.' };
  }

  if (isTelegram && (rawText === '/logout' || cb === 'auth:logout')) {
    chatWizardMap.delete(params.chatId);
    chatSearchCache.delete(params.chatId);
    chatBookDoctorCache.delete(params.chatId);
    unlinkTelegramChatId(params.chatId);
    return {
      text: '✅ از حساب پذیرش۲۴ و ربات خارج شدید. اطلاعات شما در سرور محفوظ ماند و برای استفاده مجدد می‌توانید وارد شوید.',
      inlineKeyboard: [[{ text: '🔐 ورود مجدد با شماره موبایل', callbackData: 'auth:login' }]],
    };
  }

  // Handle login trigger / auth wizard steps BEFORE requiring actorUser
  if (isTelegram && (cb === 'auth:login' || rawText.startsWith('/login'))) {
    chatWizardMap.set(params.chatId, { step: 'auth_awaiting_phone' });
    return {
      text:
        '📱 برای ورود همزمان به سایت پذیرش۲۴ و ربات، **شماره موبایل** خود را وارد کنید (مثال: 09123456789):\n' +
        'برای لغو /cancel را بفرستید.',
    };
  }

  if (isTelegram && cb === 'auth:resend') {
    const activeAuth = chatWizardMap.get(params.chatId);
    if (!activeAuth || activeAuth.step !== 'auth_awaiting_otp') {
      chatWizardMap.set(params.chatId, { step: 'auth_awaiting_phone' });
      return { text: 'لطفاً شماره موبایل خود را دوباره ارسال کنید (مثال: 09123456789):' };
    }
    const otpRes = await requestPazireshOtp({
      cell: activeAuth.cell,
      terminalId: activeAuth.terminalId,
      retryCount: 2,
    });
    return {
      text: `🔄 ${otpRes.message}\n\nکد ۴ رقمی پیامک‌شده را وارد کنید:`,
      inlineKeyboard: [[{ text: '🔄 ارسال مجدد کد', callbackData: 'auth:resend' }]],
    };
  }

  const pendingWizard = chatWizardMap.get(params.chatId);
  if (
    isTelegram &&
    pendingWizard &&
    (pendingWizard.step === 'auth_awaiting_phone' || pendingWizard.step === 'auth_awaiting_otp') &&
    rawText &&
    !rawText.startsWith('/') &&
    !cb
  ) {
    if (pendingWizard.step === 'auth_awaiting_phone') {
      const mobile = normalizeIranianMobile(rawText);
      if (!mobile) {
        return {
          text: 'شماره موبایل معتبر نیست. لطفاً شماره ۱۱ رقمی با 09 وارد کنید (مثال: 09123456789):',
        };
      }
      const otpRes = await requestPazireshOtp({ cell: mobile });
      chatWizardMap.set(params.chatId, {
        step: 'auth_awaiting_otp',
        cell: mobile,
        terminalId: otpRes.terminalId,
        hasStaticPassword: otpRes.hasStaticPassword,
      });
      return {
        text:
          `📩 ${otpRes.message}\n\n` +
          (otpRes.hasStaticPassword
            ? 'لطفاً رمز عبور یا کد تایید پیامکی پذیرش۲۴ را ارسال کنید:'
            : 'لطفاً **کد تایید ۴ رقمی** پیامک‌شده را ارسال کنید:'),
        inlineKeyboard: [[{ text: '🔄 ارسال مجدد کد', callbackData: 'auth:resend' }]],
      };
    }

    if (pendingWizard.step === 'auth_awaiting_otp') {
      const loginResult = await verifyPazireshLogin({
        cell: pendingWizard.cell,
        password: rawText,
        terminalId: pendingWizard.terminalId,
      });
      const loggedUser = upsertUserAfterPazireshLogin({
        cell: pendingWizard.cell,
        loginResult,
        telegramChatId: params.chatId,
      });
      chatWizardMap.delete(params.chatId);
      return buildAuthenticatedMenuReply(loggedUser, true);
    }
  }

  // Enforce per-user authentication for ALL commands/callbacks
  const actorUser = params.authenticatedUserId
    ? state.users.find((u) => u.id === params.authenticatedUserId) || null
    : findUserByTelegramChatId(params.chatId);

  if (!actorUser) {
    return buildLoginRequiredReply();
  }

  if (cb) {
    if (cb === 'menu:home') {
      chatWizardMap.delete(params.chatId);
      return buildAuthenticatedMenuReply(actorUser, isTelegram);
    }

    if (cb === 'menu:book') {
      return handleBotCommandOrCallback({
        chatId: params.chatId,
        text: '/book',
        authenticatedUserId: actorUser.id,
      });
    }

    if (cb === 'menu:orders') {
      return handleBotCommandOrCallback({
        chatId: params.chatId,
        text: '/orders',
        authenticatedUserId: actorUser.id,
      });
    }

    if (cb === 'book:newpatient') {
      chatWizardMap.set(params.chatId, { step: 'awaiting_name' });
      return {
        text: 'لطفاً **نام و نام خانوادگی بیمار** را بنویسید (مثال: علی رضایی):\nبرای لغو /cancel بفرستید.',
      };
    }

    if (cb.startsWith('bookpat:')) {
      const patId = cb.slice('bookpat:'.length);
      const pat = state.patients.find(
        (p) => p.id === patId && p.ownerUserId === actorUser.id
      );
      if (!pat) {
        return { text: 'پرونده بیمار یافت نشد. با /book دوباره شروع کنید.' };
      }
      chatWizardMap.set(params.chatId, {
        step: 'awaiting_doctor',
        patientId: pat.id,
      });
      return {
        text:
          `✅ بیمار انتخاب شد: ${pat.firstName} ${pat.lastName} (${maskNationalCode(pat.nationalCode)})\n\n` +
          `حالا **نام پزشک، تخصص یا لینک صفحه پزشک در پذیرش۲۴** را ارسال کنید:`,
      };
    }

    if (cb.startsWith('bookdoc:')) {
      const idx = Number(cb.slice('bookdoc:'.length));
      const docs = chatBookDoctorCache.get(params.chatId) || [];
      const doc = docs[idx];
      if (!doc) {
        return { text: 'نتیجه جستجو منقضی شده است. لطفاً /book را دوباره ارسال کنید.' };
      }
      const fullDoc = await fetchDoctorFullProfile(doc.slug);
      const bookableCenters = fullDoc.centers.filter((c) => c.canBooking !== false);
      docs[idx] = { ...fullDoc, centers: bookableCenters };
      chatBookDoctorCache.set(params.chatId, docs);

      if (bookableCenters.length === 0) {
        return {
          text: `⚠️ پزشک «${fullDoc.title}» در حال حاضر مرکز فعالی برای نوبت اینترنتی یا مراجعه حضوری ندارد.`,
          inlineKeyboard: [[{ text: '📝 انتخاب پزشک دیگر', callbackData: 'menu:book' }]],
        };
      }

      const lines = [
        `👨‍⚕️ ${fullDoc.title}`,
        `🩺 ${fullDoc.expertise}`,
        '',
        'بخش نوبت اینترنتی یا مراجعه حضوری را برای رزرو خودکار انتخاب کنید:',
      ];
      const keyboard: SimulatorInlineButton[][] = [];
      bookableCenters.slice(0, 4).forEach((c, cIdx) => {
        const icon = c.centerType === 3 ? '🌐' : '🏥';
        const catLabel = c.centerType === 3 ? 'نوبت اینترنتی' : 'مراجعه حضوری';
        lines.push(`${icon} ${catLabel} — ${c.name}: ${c.freeturnText || 'در انتظار باز شدن نوبت'}`);
        keyboard.push([
          {
            text: `${icon} ${catLabel}: ${c.name.slice(0, 20)}`,
            callbackData: `bookcenter:${idx}:${cIdx}`,
          },
        ]);
      });

      return { text: lines.join('\n'), inlineKeyboard: keyboard };
    }

    if (cb.startsWith('bookcenter:')) {
      const [, docIdxStr, centerIdxStr] = cb.split(':');
      const docIdx = Number(docIdxStr);
      const centerIdx = Number(centerIdxStr);
      const docs = chatBookDoctorCache.get(params.chatId) || [];
      const doc = docs[docIdx];
      const wizardState = chatWizardMap.get(params.chatId);
      const wizardPatientId =
        wizardState && 'patientId' in wizardState ? wizardState.patientId : undefined;
      const myPatients = state.patients.filter((p) => p.ownerUserId === actorUser.id);
      const latestPatient =
        (wizardPatientId && myPatients.find((p) => p.id === wizardPatientId)) || myPatients[0];

      if (!doc || !latestPatient) {
        return { text: 'اطلاعات پزشک یا بیمار کامل نیست. لطفاً /book را دوباره اجرا کنید.' };
      }

      const center = doc.centers[centerIdx] || doc.centers[0];
      const order = createAutoBookingOrder({
        ownerUserId: actorUser.id,
        patient: latestPatient,
        doctor: doc,
        centerId: center?.id || 'default',
        autoExecute: true,
        chatId: params.chatId,
      });

      const executed = await executeBookingOrder(order.id);
      const finalOrder = executed || order;

      const statusLabel =
        finalOrder.status === 'booked'
          ? `✅ رزرو انجام شد! کد رهگیری: ${finalOrder.trackingCode || 'ثبت شد'} (شماره رسید: ${finalOrder.receiptNumber || `P24-${finalOrder.id.toUpperCase()}`})`
          : finalOrder.status === 'auth_required'
            ? '🔔 نوبت باز موجود است (نشست پذیرش۲۴ نیازمند بررسی/تمدید است)'
            : finalOrder.status === 'queued'
              ? '⏳ در صف شکار و رزرو خودکار قرار گرفت'
              : `⚠️ ${finalOrder.lastResultMessage || 'خطا در رزرو'}`;

      const keyboard: SimulatorInlineButton[][] =
        finalOrder.status === 'booked'
          ? [
              [
                { text: '🧾 مشاهده رسید ثبت نوبت', callbackData: `receipt:${finalOrder.id}` },
                { text: '🔗 ورود به پذیرش۲۴', url: finalOrder.bookingUrl },
              ],
              [{ text: '📦 مشاهده سفارش‌ها', callbackData: 'menu:orders' }],
            ]
          : [
              [
                { text: '⚡ تلاش مجدد رزرو', callbackData: `tryorder:${finalOrder.id}` },
                { text: '🔗 ورود به پذیرش۲۴', url: finalOrder.bookingUrl },
              ],
              [{ text: '📦 مشاهده سفارش‌ها', callbackData: 'menu:orders' }],
            ];

      return {
        text:
          `📝 سفارش رزرو خودکار ثبت شد:\n\n` +
          `👤 بیمار: ${finalOrder.patientFullName} (${finalOrder.patientNationalCodeMasked})\n` +
          `👨‍⚕️ پزشک: ${finalOrder.doctorName}\n` +
          `🏥 مرکز: ${finalOrder.centerName}\n` +
          `📌 وضعیت: ${statusLabel}\n` +
          (finalOrder.bookedSlotText ? `🗓 زمان نوبت: ${finalOrder.bookedSlotText}\n` : '') +
          `\n${finalOrder.lastResultMessage || ''}`,
        inlineKeyboard: keyboard,
      };
    }

    if (cb.startsWith('receipt:')) {
      const orderId = cb.slice('receipt:'.length);
      const targetOrder = state.bookingOrders.find(
        (o) => o.id === orderId && o.ownerUserId === actorUser.id
      );
      if (!targetOrder) {
        return { text: 'این سفارش در حساب شما یافت نشد.' };
      }
      if (targetOrder.status !== 'booked') {
        return {
          text: 'این سفارش هنوز به مرحله ثبت قطعی نوبت نرسیده است و رسید صادر نشده است.',
          inlineKeyboard: [
            [
              { text: '⚡ تلاش رزرو', callbackData: `tryorder:${targetOrder.id}` },
              { text: '📦 سفارش‌های من', callbackData: 'menu:orders' },
            ],
          ],
        };
      }
      return {
        text: buildOrderReceiptText(targetOrder),
        inlineKeyboard: [
          [
            { text: '🔗 مشاهده در پذیرش۲۴', url: targetOrder.bookingUrl },
            { text: '📦 سفارش‌های من', callbackData: 'menu:orders' },
          ],
        ],
      };
    }

    if (cb.startsWith('tryorder:')) {
      const orderId = cb.slice('tryorder:'.length);
      const targetOrder = state.bookingOrders.find(
        (o) => o.id === orderId && o.ownerUserId === actorUser.id
      );
      if (!targetOrder) {
        return { text: 'این سفارش در حساب شما یافت نشد.' };
      }
      const updated = await executeBookingOrder(targetOrder.id);
      if (!updated) {
        return { text: 'این سفارش یافت نشد.' };
      }
      const tryKeyboard: SimulatorInlineButton[][] =
        updated.status === 'booked'
          ? [
              [
                { text: '🧾 مشاهده رسید ثبت نوبت', callbackData: `receipt:${updated.id}` },
                { text: '🔗 صفحه نوبت در پذیرش۲۴', url: updated.bookingUrl },
              ],
            ]
          : [[{ text: '🔗 صفحه نوبت در پذیرش۲۴', url: updated.bookingUrl }]];

      return {
        text:
          `⚡ نتیجه تلاش رزرو:\n\n` +
          `👤 ${updated.patientFullName} · 👨‍⚕️ ${updated.doctorName}\n` +
          `📌 وضعیت: ${updated.status === 'booked' ? 'رزرو موفق' : updated.status}\n` +
          (updated.receiptNumber ? `🧾 شماره رسید: ${updated.receiptNumber}\n` : '') +
          (updated.trackingCode ? `🔖 کد رهگیری: ${updated.trackingCode}\n` : '') +
          `${updated.lastResultMessage || ''}`,
        inlineKeyboard: tryKeyboard,
      };
    }

    if (cb.startsWith('delorder:')) {
      const orderId = cb.slice('delorder:'.length);
      const current = loadState();
      const target = current.bookingOrders.find(
        (o) => o.id === orderId && o.ownerUserId === actorUser.id
      );
      if (!target) {
        return { text: 'این سفارش در حساب شما یافت نشد.' };
      }
      current.bookingOrders = current.bookingOrders.filter(
        (o) => !(o.id === orderId && o.ownerUserId === actorUser.id)
      );
      saveState(current);
      return {
        text: '🗑 سفارش رزرو حذف شد.',
        inlineKeyboard: [[{ text: '📦 بازگشت به سفارش‌ها', callbackData: 'menu:orders' }]],
      };
    }

    if (cb === 'sample:heart') {
      return handleBotCommandOrCallback({
        chatId: params.chatId,
        text: '/search قلب',
        authenticatedUserId: actorUser.id,
      });
    }

    if (cb === 'menu:list') {
      return handleBotCommandOrCallback({
        chatId: params.chatId,
        text: '/list',
        authenticatedUserId: actorUser.id,
      });
    }

    if (cb === 'menu:check') {
      return handleBotCommandOrCallback({
        chatId: params.chatId,
        text: '/check',
        authenticatedUserId: actorUser.id,
      });
    }

    if (cb.startsWith('pick:')) {
      const idx = Number(cb.slice(5));
      const cached = chatSearchCache.get(params.chatId) || [];
      const doc = cached[idx];
      if (!doc) {
        return { text: 'نتیجه جستجو منقضی شده است. لطفاً دوباره با /search جستجو کنید.' };
      }
      const fullDoc = await fetchDoctorFullProfile(doc.slug);
      const activeCenters = fullDoc.centers.filter((c) => c.canBooking !== false);
      const lines = [
        `👨‍⚕️ ${fullDoc.title}`,
        `🩺 ${fullDoc.expertise}`,
        fullDoc.address ? `📍 ${fullDoc.address}` : '',
        '',
        'بخش‌های فعال نوبت اینترنتی و مراجعه حضوری:',
      ].filter(Boolean);

      const keyboard: SimulatorInlineButton[][] = [];
      activeCenters.slice(0, 4).forEach((c, cIdx) => {
        const slotText = c.freeturnText || 'فعلاً نوبت خالی ندارد';
        const icon = c.centerType === 3 ? '🌐 نوبت اینترنتی' : '🏥 مراجعه حضوری';
        lines.push(`• ${icon} (${c.name}): ${slotText}`);
        keyboard.push([
          {
            text: `🔔 پایش ${c.centerType === 3 ? 'اینترنتی' : 'حضوری'}: ${c.name.slice(0, 18)}`,
            callbackData: `watchidx:${idx}:${cIdx}`,
          },
        ]);
      });

      keyboard.push([{ text: '🔗 صفحه پزشک در پذیرش۲۴', url: fullDoc.profileUrl }]);

      cached[idx] = { ...fullDoc, centers: activeCenters };
      chatSearchCache.set(params.chatId, cached);

      return { text: lines.join('\n'), inlineKeyboard: keyboard };
    }

    if (cb.startsWith('watchidx:')) {
      const [, docIdxStr, centerIdxStr] = cb.split(':');
      const docIdx = Number(docIdxStr);
      const centerIdx = Number(centerIdxStr);
      const cached = chatSearchCache.get(params.chatId) || [];
      const doc = cached[docIdx];
      if (!doc) {
        return { text: 'لطفاً ابتدا پزشک را با /search جستجو کنید.' };
      }
      const fullDoc =
        doc.centers.length > 0 && doc.centers[0].serviceId !== null
          ? doc
          : await fetchDoctorFullProfile(doc.slug);
      const center = fullDoc.centers[centerIdx] || fullDoc.centers[0];
      const { watch } = addOrUpdateWatch({
        ownerUserId: actorUser.id,
        doctor: fullDoc,
        centerId: center?.id || 'default',
        intervalSeconds: 60,
        chatId: params.chatId,
      });

      const slotMsg = watch.lastFreeturnText
        ? `اولین نوبت فعلی: ${watch.lastFreeturnText}`
        : 'در حال حاضر نوبت خالی ندارد؛ به محض باز شدن نوبت به شما پیام می‌دهم.';

      return {
        text:
          `✅ پزشک به لیست پایش شما اضافه شد!\n\n` +
          `👨‍⚕️ ${watch.doctorName}\n` +
          `🏥 ${watch.centerName}\n` +
          `⏱ بررسی خودکار: هر ${watch.intervalSeconds} ثانیه\n` +
          `🗓 ${slotMsg}`,
        inlineKeyboard: [
          [
            { text: '🔗 رزرو در پذیرش۲۴', url: watch.bookingUrl },
            { text: '📋 لیست پایش', callbackData: 'menu:list' },
          ],
        ],
      };
    }

    if (cb.startsWith('checkwatch:')) {
      const watchId = cb.slice('checkwatch:'.length);
      const existingWatch = state.watches.find(
        (w) => w.id === watchId && w.ownerUserId === actorUser.id
      );
      if (!existingWatch) {
        return { text: 'این مورد در لیست پایش حساب شما یافت نشد.' };
      }
      const updated = await checkSingleWatch(existingWatch.id);
      if (!updated) {
        return { text: 'این مورد در لیست پایش یافت نشد.' };
      }
      const slotText = updated.lastFreeturnText || 'فعلاً نوبت خالی ندارد';
      return {
        text:
          `🔄 نتیجه بررسی لحظه‌ای:\n\n` +
          `👨‍⚕️ ${updated.doctorName}\n` +
          `🏥 ${updated.centerName}\n` +
          `🗓 وضعیت نوبت: ${slotText}`,
        inlineKeyboard: [[{ text: '🔗 ورود به صفحه نوبت', url: updated.bookingUrl }]],
      };
    }

    if (cb.startsWith('delwatch:')) {
      const watchId = cb.slice('delwatch:'.length);
      const currentState = loadState();
      const target = currentState.watches.find(
        (w) => w.id === watchId && w.ownerUserId === actorUser.id
      );
      if (!target) {
        return { text: 'این مورد قبلاً حذف شده است.' };
      }
      currentState.watches = currentState.watches.filter(
        (w) => !(w.id === watchId && w.ownerUserId === actorUser.id)
      );
      saveState(currentState);
      return {
        text: `🗑 پایش «${target.doctorName}» متوقف و حذف شد.`,
        inlineKeyboard: [[{ text: '📋 بازگشت به لیست', callbackData: 'menu:list' }]],
      };
    }
  }

  // Handle active /book conversational wizard steps before treating plain text as search
  const activeWizard = chatWizardMap.get(params.chatId);
  if (
    activeWizard &&
    (activeWizard.step === 'awaiting_name' ||
      activeWizard.step === 'awaiting_national_code' ||
      activeWizard.step === 'awaiting_cell' ||
      activeWizard.step === 'awaiting_doctor') &&
    rawText &&
    !rawText.startsWith('/')
  ) {
    if (activeWizard.step === 'awaiting_name') {
      const parts = rawText.split(/\s+/).filter(Boolean);
      if (parts.length < 2) {
        return { text: 'لطفاً هم نام و هم نام خانوادگی را بنویسید (مثال: مریم محمدی):' };
      }
      activeWizard.firstName = parts[0];
      activeWizard.lastName = parts.slice(1).join(' ');
      activeWizard.step = 'awaiting_national_code';
      chatWizardMap.set(params.chatId, activeWizard);
      return { text: 'لطفاً **کد ملی ۱۰ رقمی** بیمار را ارسال کنید:' };
    }

    if (activeWizard.step === 'awaiting_national_code') {
      const code = normalizeDigits(rawText).replace(/\D/g, '');
      if (!isValidIranianNationalCode(code)) {
        return { text: 'کد ملی واردشده معتبر نیست. لطفاً کد ملی ۱۰ رقمی صحیح را وارد کنید:' };
      }
      activeWizard.nationalCode = code;
      activeWizard.step = 'awaiting_cell';
      chatWizardMap.set(params.chatId, activeWizard);
      return { text: 'حالا **شماره موبایل** بیمار را وارد کنید (مثال: 09123456789):' };
    }

    if (activeWizard.step === 'awaiting_cell') {
      const mobile = normalizeIranianMobile(rawText);
      if (!mobile) {
        return { text: 'شماره موبایل معتبر نیست. لطفاً شماره ۱۱ رقمی با 09 وارد کنید:' };
      }
      const patient = createOrUpdatePatient({
        ownerUserId: actorUser.id,
        firstName: activeWizard.firstName || 'بیمار',
        lastName: activeWizard.lastName || 'پذیرش۲۴',
        nationalCode: activeWizard.nationalCode || '',
        cell: mobile,
      });
      activeWizard.patientId = patient.id;
      activeWizard.step = 'awaiting_doctor';
      chatWizardMap.set(params.chatId, activeWizard);
      return {
        text:
          `✅ اطلاعات بیمار در حساب شما ذخیره شد: ${patient.firstName} ${patient.lastName}\n\n` +
          `حالا **نام پزشک، تخصص یا لینک صفحه پزشک در پذیرش۲۴** را ارسال کنید:`,
      };
    }

    if (activeWizard.step === 'awaiting_doctor') {
      const pid = activeWizard.patientId;
      const reply = await resolveDoctorForBookingWizard(params.chatId, rawText);
      if (pid) {
        chatWizardMap.set(params.chatId, { step: 'awaiting_doctor', patientId: pid });
      }
      return reply;
    }
  }

  if (!rawText || rawText === '/start' || rawText === '/help') {
    chatWizardMap.delete(params.chatId);
    return buildAuthenticatedMenuReply(actorUser, isTelegram);
  }

  if (rawText.startsWith('/book')) {
    const myPatients = state.patients.filter((p) => p.ownerUserId === actorUser.id);
    if (myPatients.length > 0) {
      const keyboard: SimulatorInlineButton[][] = myPatients.slice(0, 4).map((p) => [
        {
          text: `👤 ${p.firstName} ${p.lastName} (${maskNationalCode(p.nationalCode)})`,
          callbackData: `bookpat:${p.id}`,
        },
      ]);
      keyboard.push([{ text: '➕ ثبت اطلاعات بیمار جدید', callbackData: 'book:newpatient' }]);
      return {
        text: 'بیمار را از لیست حساب خود انتخاب کنید یا اطلاعات بیمار جدید را ثبت نمایید:',
        inlineKeyboard: keyboard,
      };
    }

    chatWizardMap.set(params.chatId, { step: 'awaiting_name' });
    return {
      text: 'برای ثبت سفارش رزرو خودکار، ابتدا **نام و نام خانوادگی بیمار** را بنویسید (مثال: علی رضایی):',
    };
  }

  if (rawText.startsWith('/orders')) {
    const orders = state.bookingOrders.filter((o) => o.ownerUserId === actorUser.id);
    if (orders.length === 0) {
      return {
        text: 'هنوز سفارش رزرو خودکاری در حساب شما ثبت نشده است. با /book اطلاعات بیمار و پزشک را ثبت کنید.',
        inlineKeyboard: [[{ text: '📝 ثبت سفارش رزرو (/book)', callbackData: 'menu:book' }]],
      };
    }
    const lines = [`📦 سفارش‌های رزرو خودکار شما (${orders.length} مورد):\n`];
    const keyboard: SimulatorInlineButton[][] = [];
    orders.slice(0, 5).forEach((o, i) => {
      const st =
        o.status === 'booked'
          ? `✅ رزرو شد (${o.trackingCode || ''})`
          : o.status === 'auth_required'
            ? '🔔 نوبت باز دارد (نیازمند تکمیل)'
            : o.status === 'queued'
              ? '⏳ در صف شکار و رزرو'
              : '⚠️ خطا';
      lines.push(`${i + 1}. ${o.patientFullName} → ${o.doctorName}\n   وضعیت: ${st}`);
      const row: SimulatorInlineButton[] =
        o.status === 'booked'
          ? [
              {
                text: `🧾 مشاهده رسید ${o.doctorName.slice(0, 14)}`,
                callbackData: `receipt:${o.id}`,
              },
              { text: '🗑 حذف', callbackData: `delorder:${o.id}` },
            ]
          : [
              {
                text: `⚡ تلاش رزرو ${o.doctorName.slice(0, 14)}`,
                callbackData: `tryorder:${o.id}`,
              },
              { text: '🗑 حذف', callbackData: `delorder:${o.id}` },
            ];
      keyboard.push(row);
    });
    return { text: lines.join('\n'), inlineKeyboard: keyboard };
  }

  if (rawText.startsWith('/patients')) {
    const myPatients = state.patients.filter((p) => p.ownerUserId === actorUser.id);
    if (myPatients.length === 0) {
      return {
        text: 'هنوز اطلاعات بیماری در حساب شما ثبت نشده است. با /book یک بیمار ثبت کنید.',
        inlineKeyboard: [[{ text: '📝 ثبت بیمار (/book)', callbackData: 'menu:book' }]],
      };
    }
    const lines = [`👥 بیماران ذخیره‌شده شما (${myPatients.length} نفر):\n`];
    myPatients.slice(0, 8).forEach((p, idx) => {
      lines.push(
        `${idx + 1}. ${p.firstName} ${p.lastName} · کدملی: ${maskNationalCode(p.nationalCode)} · موبایل: ${maskPhone(p.cell)}`
      );
    });
    return {
      text: lines.join('\n'),
      inlineKeyboard: [[{ text: '📝 ثبت رزرو برای بیمار', callbackData: 'menu:book' }]],
    };
  }

  if (rawText.startsWith('/search')) {
    const query = rawText.replace(/^\/search(@\S+)?/i, '').trim();
    if (!query) {
      return {
        text: 'لطفاً نام پزشک یا تخصص را بعد از دستور بنویسید.\nمثال: /search دکتر کریمی',
      };
    }
    const doctors = await searchPazireshDoctors(query);
    if (doctors.length === 0) {
      return { text: `نتیجه‌ای برای «${query}» در پذیرش۲۴ یافت نشد.` };
    }
    const top = doctors.slice(0, 5);
    chatSearchCache.set(params.chatId, top);

    const lines = [`🔍 نتایج زنده پذیرش۲۴ برای «${query}»:\n`];
    const keyboard: SimulatorInlineButton[][] = [];

    top.forEach((doc, idx) => {
      const slotHint = doc.presenceFreeturnText || doc.consultFreeturnText || 'بررسی مرکزها';
      lines.push(`${idx + 1}. ${doc.title} (${doc.expertise})\n   اولین نوبت: ${slotHint}`);
      keyboard.push([
        {
          text: `🔔 انتخاب ${doc.title.slice(0, 26)}`,
          callbackData: `pick:${idx}`,
        },
      ]);
    });

    return { text: lines.join('\n'), inlineKeyboard: keyboard };
  }

  if (rawText.startsWith('/watch')) {
    const targetInput = rawText.replace(/^\/watch(@\S+)?/i, '').trim();
    const slug = extractDoctorSlug(targetInput);
    if (!slug) {
      return {
        text:
          'لطفاً لینک کامل صفحه پزشک در پذیرش۲۴ یا اسلاگ پزشک را ارسال کنید.\n' +
          'مثال: /watch https://www.paziresh24.com/dr/دکتر-کوشان-حاجیونی/',
      };
    }
    const doc = await fetchDoctorFullProfile(slug);
    const primaryCenter = doc.centers[0];
    const { watch } = addOrUpdateWatch({
      ownerUserId: actorUser.id,
      doctor: doc,
      centerId: primaryCenter?.id || 'default',
      intervalSeconds: 60,
      chatId: params.chatId,
    });
    return {
      text:
        `✅ پایش نوبت در حساب شما فعال شد:\n\n` +
        `👨‍⚕️ ${watch.doctorName}\n` +
        `🏥 ${watch.centerName}\n` +
        `🗓 وضعیت فعلی: ${watch.lastFreeturnText || 'فعلاً نوبت خالی ندارد'}`,
      inlineKeyboard: [
        [
          { text: '🔄 بررسی مجدد', callbackData: `checkwatch:${watch.id}` },
          { text: '🔗 صفحه پزشک', url: watch.bookingUrl },
        ],
      ],
    };
  }

  if (rawText.startsWith('/list')) {
    const myWatches = state.watches.filter((w) => w.ownerUserId === actorUser.id);
    if (myWatches.length === 0) {
      return {
        text: 'لیست پایش شما خالی است. با دستور /search نام پزشک، یک پزشک اضافه کنید.',
        inlineKeyboard: [[{ text: '🔍 تست جستجو (قلب)', callbackData: 'sample:heart' }]],
      };
    }
    const lines = [`📋 لیست پایش فعال شما (${myWatches.length} مورد):\n`];
    const keyboard: SimulatorInlineButton[][] = [];
    myWatches.slice(0, 6).forEach((w, i) => {
      lines.push(
        `${i + 1}. ${w.doctorName} — ${w.centerName}\n   وضعیت: ${w.lastFreeturnText || 'در انتظار باز شدن نوبت'}`
      );
      keyboard.push([
        { text: `🔄 بررسی ${w.doctorName.slice(0, 14)}`, callbackData: `checkwatch:${w.id}` },
        { text: '🗑 حذف', callbackData: `delwatch:${w.id}` },
      ]);
    });
    return { text: lines.join('\n'), inlineKeyboard: keyboard };
  }

  if (rawText.startsWith('/check')) {
    const myWatches = state.watches.filter((w) => w.ownerUserId === actorUser.id);
    if (myWatches.length === 0) {
      return { text: 'هیچ پزشکی برای بررسی در لیست شما نیست. با /search پزشک اضافه کنید.' };
    }
    const results: string[] = ['⚡ نتیجه بررسی فوری:\n'];
    for (const w of myWatches.slice(0, 5)) {
      const updated = await checkSingleWatch(w.id);
      if (updated) {
        results.push(
          `• ${updated.doctorName}: ${updated.lastFreeturnText || 'نوبت خالی یافت نشد'}`
        );
      }
    }
    return {
      text: results.join('\n'),
      inlineKeyboard: [[{ text: '📋 مشاهده لیست کامل', callbackData: 'menu:list' }]],
    };
  }

  if (rawText.includes('paziresh24.com/dr/')) {
    return handleBotCommandOrCallback({
      chatId: params.chatId,
      text: `/watch ${rawText}`,
      authenticatedUserId: actorUser.id,
    });
  }

  return handleBotCommandOrCallback({
    chatId: params.chatId,
    text: `/search ${rawText}`,
    authenticatedUserId: actorUser.id,
  });
}

export async function processTelegramUpdate(upd: TelegramUpdatePayload): Promise<void> {
  if (!upd || typeof upd.update_id !== 'number') return;
  const state = loadState();
  state.telegramOffset = Math.max(state.telegramOffset, upd.update_id + 1);
  saveState(state);

  if (upd.message?.chat?.id && upd.message.text) {
    const chatId = String(upd.message.chat.id);
    const reply = await handleBotCommandOrCallback({
      chatId,
      text: upd.message.text,
    });
    await sendTelegramMessage(chatId, reply);
  } else if (upd.callback_query?.message?.chat?.id) {
    const chatId = String(upd.callback_query.message.chat.id);
    try {
      await callTelegramApi('answerCallbackQuery', {
        callback_query_id: upd.callback_query.id,
      });
    } catch {
      // Non-fatal
    }
    const reply = await handleBotCommandOrCallback({
      chatId,
      callbackData: upd.callback_query.data,
    });
    await sendTelegramMessage(chatId, reply);
  }
}

export async function refreshTelegramWebhookInfo(): Promise<void> {
  if (!getTelegramToken()) {
    webhookState = { url: null, pendingUpdateCount: 0 };
    return;
  }
  try {
    const info = await callTelegramApi<TelegramWebhookInfo>('getWebhookInfo');
    webhookState = {
      url: info.url && info.url.trim() ? info.url.trim() : null,
      pendingUpdateCount:
        typeof info.pending_update_count === 'number' ? info.pending_update_count : 0,
    };
    if (info.last_error_message && webhookState.url) {
      lastPollingError = info.last_error_message;
    }
  } catch {
    // Keep prior webhook state if transient lookup fails
  }
}

export async function enableTelegramWebhook(baseUrlInput?: string): Promise<void> {
  const token = getTelegramToken();
  if (!token) {
    throw new Error('TELEGRAM_BOT_TOKEN روی سرور تنظیم نشده است.');
  }

  const candidate = (baseUrlInput || '').trim() || getPublicAppUrl() || '';
  if (!candidate) {
    throw new Error('آدرس HTTPS عمومی سرور برای تنظیم Webhook وارد نشده است.');
  }

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new Error('فرمت آدرس وب‌سایت معتبر نیست (باید با https:// شروع شود).');
  }

  if (parsed.protocol !== 'https:' || isPrivateOrLocalHostname(parsed.hostname)) {
    throw new Error('تلگرام فقط آدرس‌های عمومی با پروتکل HTTPS را برای Webhook می‌پذیرد.');
  }

  const webhookEndpoint = `${parsed.origin}/api/telegram/webhook`;
  const secretToken = getWebhookSecretToken();

  stopTelegramPolling(false);

  const me = await callTelegramApi<TelegramUser>('getMe');
  botIdentity = {
    username: me.username || null,
    firstName: me.first_name || null,
  };

  await callTelegramApi<boolean>('setWebhook', {
    url: webhookEndpoint,
    secret_token: secretToken,
    allowed_updates: ['message', 'callback_query'],
    drop_pending_updates: false,
  });

  lastPollingError = null;
  await refreshTelegramWebhookInfo();
}

export async function disableTelegramWebhookAndStartPolling(): Promise<void> {
  const token = getTelegramToken();
  if (!token) {
    throw new Error('TELEGRAM_BOT_TOKEN روی سرور تنظیم نشده است.');
  }
  await callTelegramApi<boolean>('deleteWebhook', { drop_pending_updates: false });
  webhookState = { url: null, pendingUpdateCount: 0 };
  pollingUserStopped = false;
  await startTelegramPolling(true);
}

async function pollTelegramOnce(): Promise<void> {
  if (!pollingActive || !getTelegramToken()) return;
  let nextDelayMs = 1000;

  try {
    const state = loadState();
    const updates = await callTelegramApi<TelegramUpdatePayload[]>('getUpdates', {
      offset: state.telegramOffset,
      timeout: 20,
      allowed_updates: ['message', 'callback_query'],
    });

    lastPollingError = null;
    consecutivePollErrors = 0;

    for (const upd of updates) {
      await processTelegramUpdate(upd);
    }
  } catch (err) {
    consecutivePollErrors += 1;
    const msg = err instanceof Error ? err.message : 'خطا در ارتباط با تلگرام';
    lastPollingError = msg;

    if (msg.includes('409') || msg.toLowerCase().includes('webhook')) {
      await refreshTelegramWebhookInfo();
      if (webhookState.url) {
        pollingActive = false;
        return;
      }
    }

    nextDelayMs = Math.min(15000, 1500 * Math.pow(2, Math.min(4, consecutivePollErrors - 1)));
  } finally {
    if (pollingActive) {
      pollingTimer = setTimeout(() => {
        void pollTelegramOnce();
      }, nextDelayMs);
    }
  }
}

export async function startTelegramPolling(manual = false): Promise<void> {
  const token = getTelegramToken();
  if (!token) {
    pollingActive = false;
    return;
  }
  if (!manual && pollingUserStopped) {
    return;
  }
  if (manual) {
    pollingUserStopped = false;
  }

  try {
    const me = await callTelegramApi<TelegramUser>('getMe');
    botIdentity = {
      username: me.username || null,
      firstName: me.first_name || null,
    };

    await refreshTelegramWebhookInfo();

    if (webhookState.url) {
      if (manual) {
        await callTelegramApi<boolean>('deleteWebhook', { drop_pending_updates: false });
        webhookState = { url: null, pendingUpdateCount: 0 };
      } else {
        pollingActive = false;
        lastPollingError = null;
        return;
      }
    }

    lastPollingError = null;
    consecutivePollErrors = 0;
    if (!pollingActive) {
      pollingActive = true;
      void pollTelegramOnce();
    }
  } catch (err) {
    lastPollingError = err instanceof Error ? err.message : 'توکن تلگرام نامعتبر است';
    pollingActive = false;
  }
}

export function stopTelegramPolling(userInitiated = true): void {
  if (userInitiated) {
    pollingUserStopped = true;
  }
  pollingActive = false;
  if (pollingTimer) {
    clearTimeout(pollingTimer);
    pollingTimer = null;
  }
}

export async function ensureTelegramConnectionAlive(): Promise<void> {
  if (!getTelegramToken()) return;
  if (webhookState.url) return;
  if (!pollingActive && !pollingUserStopped) {
    await startTelegramPolling(false);
  }
}

export function getBotStatus(forUser?: StoredUserAccount | null): TelegramBotStatus {
  const state = loadState();
  const activeOrdersCount = forUser
    ? state.bookingOrders.filter(
        (o) =>
          o.ownerUserId === forUser.id &&
          o.autoExecute &&
          o.status !== 'booked' &&
          o.status !== 'paused'
      ).length
    : state.bookingOrders.filter(
        (o) => o.autoExecute && o.status !== 'booked' && o.status !== 'paused'
      ).length;

  const botMode: TelegramBotStatus['botMode'] = webhookState.url
    ? 'webhook'
    : pollingActive
      ? 'polling'
      : 'offline';

  return {
    telegramConfigured: Boolean(getTelegramToken()),
    pazireshAuthConfigured: forUser
      ? Boolean(forUser.pazireshToken || forUser.pazireshCookies) || isPazireshSessionConfigured()
      : isPazireshSessionConfigured(),
    pollingRunning: pollingActive,
    botMode,
    webhookUrl: webhookState.url,
    pendingUpdateCount: webhookState.pendingUpdateCount,
    publicAppUrl: getPublicAppUrl(),
    uptimeSeconds: Math.floor((Date.now() - serverStartedAt) / 1000),
    botUsername: botIdentity.username,
    botFirstName: botIdentity.firstName,
    subscriberCount: Math.max(state.users.length, state.subscribers.length),
    lastPollingError,
    monitorRunning: monitorActive,
    totalChecks: state.totalChecks,
    lastMonitorCycleAt: state.lastMonitorCycleAt,
    activeBookingOrders: activeOrdersCount,
  };
}

export async function sendOrderReceiptToTelegram(
  orderId: string,
  ownerUserId: string
): Promise<{ sentCount: number; message: string }> {
  const state = loadState();
  const order = state.bookingOrders.find(
    (o) => o.id === orderId && o.ownerUserId === ownerUserId
  );
  if (!order) {
    throw new Error('سفارش رزرو یافت نشد.');
  }
  if (order.status !== 'booked') {
    throw new Error('این سفارش هنوز به ثبت قطعی نرسیده است.');
  }

  const ownerUser = state.users.find((u) => u.id === ownerUserId) || null;
  const targetChats = Array.from(
    new Set([
      ...(ownerUser?.telegramChatIds.filter(isRealTelegramChat) || []),
      ...order.chatIds.filter(isRealTelegramChat),
    ])
  );

  if (targetChats.length === 0) {
    throw new Error(
      'هیچ چت تلگرامی به این حساب متصل نیست. ابتدا در ربات تلگرام دستور /login را بزنید.'
    );
  }

  if (!getTelegramToken()) {
    throw new Error('توکن ربات تلگرام روی سرور تنظیم نشده است.');
  }

  const receiptText = buildOrderReceiptText(order);
  let sentCount = 0;
  for (const chatId of targetChats) {
    const ok = await sendTelegramMessage(chatId, {
      text: receiptText,
      inlineKeyboard: [[{ text: '🔗 مشاهده نوبت در پذیرش۲۴', url: order.bookingUrl }]],
    });
    if (ok) sentCount += 1;
  }

  if (sentCount === 0) {
    throw new Error('ارسال پیام به تلگرام با خطا مواجه شد.');
  }

  return {
    sentCount,
    message: `رسید ثبت نوبت به ${sentCount} چت تلگرام متصل ارسال شد.`,
  };
}
