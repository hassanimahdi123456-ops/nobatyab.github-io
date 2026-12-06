export interface PazireshCenterInfo {
  id: string;
  name: string;
  centerType: number;
  centerTypeName: string;
  bookingCategory?: 'online' | 'presence';
  canBooking?: boolean;
  address: string;
  phone: string;
  freeturn: number | null;
  freeturnText: string | null;
  availableTime: number | null;
  freePriceToman: number | null;
  serviceId: string | null;
  userCenterId: string | null;
  serverId: number;
  bookingUrl: string;
}

export interface PazireshDoctorSummary {
  id: string;
  slug: string;
  title: string;
  expertise: string;
  address: string;
  image: string | null;
  satisfaction: number | null;
  ratesCount: number | null;
  waitingTimeTitle: string | null;
  presenceFreeturnText: string | null;
  consultFreeturnText: string | null;
  profileUrl: string;
  centers: PazireshCenterInfo[];
}

export interface UserAccountSummary {
  id: string;
  cellMasked: string;
  displayName: string;
  pazireshConnected: boolean;
  createdAt: string;
  lastLoginAt: string;
}

export interface WatchItem {
  id: string;
  ownerUserId: string;
  slug: string;
  doctorName: string;
  expertise: string;
  centerId: string;
  centerName: string;
  centerType: number;
  bookingUrl: string;
  intervalSeconds: number;
  active: boolean;
  chatIds: string[];
  lastCheckedAt: string | null;
  lastFreeturn: number | null;
  lastFreeturnText: string | null;
  lastAvailableTime: number | null;
  status: 'available' | 'waiting' | 'error' | 'paused';
  errorMessage: string | null;
  alertsSent: number;
  createdAt: string;
}

export interface AlertLogItem {
  id: string;
  ownerUserId: string;
  watchId: string;
  doctorName: string;
  centerName: string;
  freeturnText: string;
  bookingUrl: string;
  deliveredToTelegram: boolean;
  recipientCount: number;
  createdAt: string;
}

export interface PatientProfile {
  id: string;
  ownerUserId: string;
  firstName: string;
  lastName: string;
  nationalCodeMasked: string;
  cellMasked: string;
  gender: 'male' | 'female';
  isForeigner: boolean;
  createdAt: string;
}

export type AutoBookingOrderStatus =
  | 'queued'
  | 'booked'
  | 'auth_required'
  | 'failed'
  | 'paused';

export interface AutoBookingOrder {
  id: string;
  ownerUserId: string;
  patientId: string;
  patientFullName: string;
  patientNationalCodeMasked: string;
  patientCellMasked: string;
  slug: string;
  doctorName: string;
  expertise: string;
  centerId: string;
  centerName: string;
  bookingType?: 'online' | 'presence';
  centerAddress?: string | null;
  centerPhone?: string | null;
  userCenterId: string | null;
  serviceId: string | null;
  serverId: number;
  bookingUrl: string;
  autoExecute: boolean;
  status: AutoBookingOrderStatus;
  lastAttemptAt: string | null;
  lastFreeturnChecked: number | null;
  lastResultMessage: string | null;
  trackingCode: string | null;
  receiptNumber?: string | null;
  bookedSlotText: string | null;
  bookedAt?: string | null;
  chatIds: string[];
  createdAt: string;
}

export interface TelegramBotStatus {
  telegramConfigured: boolean;
  pazireshAuthConfigured: boolean;
  pollingRunning: boolean;
  botMode: 'polling' | 'webhook' | 'offline';
  webhookUrl: string | null;
  pendingUpdateCount: number;
  publicAppUrl: string | null;
  uptimeSeconds: number;
  botUsername: string | null;
  botFirstName: string | null;
  subscriberCount: number;
  lastPollingError: string | null;
  monitorRunning: boolean;
  totalChecks: number;
  lastMonitorCycleAt: string | null;
  activeBookingOrders: number;
}

export interface SimulatorInlineButton {
  text: string;
  callbackData?: string;
  url?: string;
}

export interface SimulatorMessage {
  id: string;
  sender: 'user' | 'bot';
  text: string;
  timestamp: string;
  inlineKeyboard?: SimulatorInlineButton[][];
}
