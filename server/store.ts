import fs from 'fs';
import path from 'path';
import type {
  AlertLogItem,
  AutoBookingOrder,
  PatientProfile,
  UserAccountSummary,
  WatchItem,
} from '../src/types/bot.ts';
import { maskNationalCode, maskPhone } from './paziresh.ts';

export interface StoredUserAccount {
  id: string;
  cell: string;
  displayName: string;
  terminalId: string;
  pazireshUserId?: string | null;
  pazireshToken: string | null;
  pazireshCookies: string;
  telegramChatIds: string[];
  createdAt: string;
  lastLoginAt: string;
}

export interface StoredWebSession {
  tokenHash: string;
  userId: string;
  expiresAt: number;
}

export interface StoredPatientRecord {
  id: string;
  ownerUserId: string;
  firstName: string;
  lastName: string;
  nationalCode: string;
  cell: string;
  gender: 'male' | 'female';
  isForeigner: boolean;
  createdAt: string;
}

export interface BotPersistedState {
  users: StoredUserAccount[];
  webSessions: StoredWebSession[];
  watches: WatchItem[];
  alerts: AlertLogItem[];
  patients: StoredPatientRecord[];
  bookingOrders: AutoBookingOrder[];
  subscribers: string[];
  telegramOffset: number;
  totalChecks: number;
  lastMonitorCycleAt: string | null;
}

const DATA_DIR = path.resolve(process.cwd(), 'data');
const STATE_FILE = path.resolve(DATA_DIR, 'bot-state.json');

const DEFAULT_STATE: BotPersistedState = {
  users: [],
  webSessions: [],
  watches: [],
  alerts: [],
  patients: [],
  bookingOrders: [],
  subscribers: [],
  telegramOffset: 0,
  totalChecks: 0,
  lastMonitorCycleAt: null,
};

let cachedState: BotPersistedState | null = null;

export function toPublicUser(user: StoredUserAccount): UserAccountSummary {
  return {
    id: user.id,
    cellMasked: maskPhone(user.cell),
    displayName: user.displayName,
    pazireshConnected: Boolean(user.pazireshToken || user.pazireshCookies),
    createdAt: user.createdAt,
    lastLoginAt: user.lastLoginAt,
  };
}

export function toPublicPatient(record: StoredPatientRecord): PatientProfile {
  return {
    id: record.id,
    ownerUserId: record.ownerUserId,
    firstName: record.firstName,
    lastName: record.lastName,
    nationalCodeMasked: maskNationalCode(record.nationalCode),
    cellMasked: maskPhone(record.cell),
    gender: record.gender,
    isForeigner: record.isForeigner,
    createdAt: record.createdAt,
  };
}

export function loadState(): BotPersistedState {
  if (cachedState) return cachedState;
  try {
    if (fs.existsSync(STATE_FILE)) {
      const raw = fs.readFileSync(STATE_FILE, 'utf-8');
      const parsed = JSON.parse(raw) as Partial<BotPersistedState>;
      const now = Date.now();
      cachedState = {
        users: Array.isArray(parsed.users) ? parsed.users : [],
        webSessions: Array.isArray(parsed.webSessions)
          ? parsed.webSessions.filter((s) => s.expiresAt > now)
          : [],
        watches: Array.isArray(parsed.watches) ? parsed.watches : [],
        alerts: Array.isArray(parsed.alerts) ? parsed.alerts : [],
        patients: Array.isArray(parsed.patients) ? parsed.patients : [],
        bookingOrders: Array.isArray(parsed.bookingOrders)
          ? parsed.bookingOrders.map((o) =>
              (o.status as string) === 'payment_required' ? { ...o, status: 'paused' as const } : o
            )
          : [],
        subscribers: Array.isArray(parsed.subscribers) ? parsed.subscribers : [],
        telegramOffset: typeof parsed.telegramOffset === 'number' ? parsed.telegramOffset : 0,
        totalChecks: typeof parsed.totalChecks === 'number' ? parsed.totalChecks : 0,
        lastMonitorCycleAt:
          typeof parsed.lastMonitorCycleAt === 'string' ? parsed.lastMonitorCycleAt : null,
      };
      return cachedState;
    }
  } catch {
    // Fallback to clean state if JSON file is corrupted
  }
  cachedState = { ...DEFAULT_STATE };
  return cachedState;
}

export function saveState(nextState?: BotPersistedState): void {
  const state = nextState ?? loadState();
  cachedState = state;
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2), 'utf-8');
  } catch {
    // Ignore disk write issues in read-only environments
  }
}
