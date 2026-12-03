// Test support for the bank module: RSA keys, config, a scriptable fake Enable Banking API and a fake ingest.
// All data is synthetic.
import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig, type Config } from '../../server/config.ts';
import type { IngestOptions, IngestResult, ParsedAccountData } from '../../server/contracts.ts';
import type { Db } from '../../server/db/db.ts';

let keys: { privateKey: string; publicKey: string } | null = null;

export function rsaKeys(): { privateKey: string; publicKey: string } {
  keys ??= generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  });
  return keys;
}

export function testConfig(overrides: Record<string, string> = {}): Config {
  const dir = mkdtempSync(join(tmpdir(), 'finance-bank-test-'));
  const keyPath = join(dir, 'enablebanking.pem');
  writeFileSync(keyPath, rsaKeys().privateKey);
  return loadConfig({
    DATA_DIR: dir,
    ENABLE_BANKING_APP_ID: 'test-app-id',
    ENABLE_BANKING_KEY_PATH: keyPath,
    PUBLIC_URL: 'https://finance.example.test:8445',
    TZ: 'Europe/Amsterdam',
    SYNC_TIMES: '07:15,13:15,19:15',
    ...overrides,
  });
}

export interface FakeCall {
  method: string;
  path: string;
  query: URLSearchParams;
  headers: Record<string, string>;
  body: any;
}

export interface FakeReply { status?: number; body?: unknown; text?: string }
export type FakeHandler = (call: FakeCall) => FakeReply | Promise<FakeReply>;

/** A fetch that records calls and answers through `handler`. */
export function fakeFetch(handler: FakeHandler): { fetch: typeof fetch; calls: FakeCall[] } {
  const calls: FakeCall[] = [];
  const fn = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((v, k) => { headers[k] = v; });
    const call: FakeCall = {
      method: (init?.method ?? 'GET').toUpperCase(),
      path: url.pathname,
      query: url.searchParams,
      headers,
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
    };
    calls.push(call);
    const reply = await handler(call);
    const text = reply.text ?? (reply.body === undefined ? '' : JSON.stringify(reply.body));
    return new Response(text, { status: reply.status ?? 200, headers: { 'Content-Type': 'application/json' } });
  };
  return { fetch: fn as typeof fetch, calls };
}

/** Only the balance/transaction calls (the ones Rabobank limits). */
export function bankCalls(calls: FakeCall[]): FakeCall[] {
  return calls.filter((c) => /\/accounts\/[^/]+\/(balances|transactions)$/.test(c.path));
}

export interface IngestSpy {
  fn: (db: Db, data: ParsedAccountData[], opts: IngestOptions) => IngestResult;
  batches: Array<{ data: ParsedAccountData[]; opts: IngestOptions }>;
}

/** Records batches; counts unseen externalIds as new. */
export function ingestSpy(): IngestSpy {
  const seen = new Set<string>();
  const batches: IngestSpy['batches'] = [];
  return {
    batches,
    fn: (_db, data, opts) => {
      batches.push({ data, opts });
      let rowsNew = 0;
      let rowsDuplicate = 0;
      for (const d of data) {
        for (const t of d.transactions) {
          const k = `${d.ref.key}|${t.externalId}`;
          if (seen.has(k)) rowsDuplicate++;
          else { seen.add(k); rowsNew++; }
        }
      }
      return { accounts: [], rowsNew, rowsDuplicate, warnings: [] };
    },
  };
}

export const RABO_ASPSP = {
  name: 'Rabobank',
  country: 'NL',
  maximum_consent_validity: 15_552_000,
  psu_types: ['personal', 'business'],
  auth_methods: [],
  required_psu_headers: ['Psu-Ip-Address', 'Psu-User-Agent'],
};

export function ebTx(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    entry_reference: 'ER-1',
    transaction_amount: { amount: '12.34', currency: 'EUR' },
    credit_debit_indicator: 'DBIT',
    status: 'BOOK',
    booking_date: '2026-11-28',
    value_date: '2026-11-28',
    creditor: { name: 'Bakkerij De Test' },
    creditor_account: { iban: 'NL91ABNA0417164300' },
    remittance_information: ['Betaling', 'brood'],
    ...over,
  };
}

export const PSU = {
  'Psu-Ip-Address': '100.64.0.7',
  'Psu-User-Agent': 'Mozilla/5.0 (test)',
  'Psu-Referer': '',
  'Psu-Accept': 'application/json',
  'Psu-Accept-Charset': 'utf-8',
  'Psu-Accept-Encoding': 'gzip, deflate, br',
  'Psu-Accept-Language': 'nl-NL',
};
