import pg from 'pg';
import type { Call, Owner } from './catalog-fixtures';
import { grantFeatures } from './support';

/**
 * Finance phase B setup through the real API (finance-brief §8.3):
 * categories, expenses added by different people, decisions by someone
 * else. Only what the API can't do is written to the database (test-only):
 * back-dating when a decision was made, and the copies the 1 AM scheduler
 * would have added.
 */

export const exp = (host: Owner) => `/api/v1/business/${host.business.id}/expenses`;

async function db<T>(fn: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({
    connectionString: process.env.E2E_DATABASE_URL ?? process.env.DATABASE_URL,
  });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

/** Today's date key in Asia/Kolkata, `n` days from today. */
export function istKey(n = 0): string {
  const now = new Date(Date.now() + 5.5 * 3_600_000);
  now.setUTCDate(now.getUTCDate() + n);
  return now.toISOString().slice(0, 10);
}

export async function enableExpenses(host: Owner): Promise<void> {
  await grantFeatures(host.business.id, ['expenses']);
}

export interface Categories {
  rent: string;
  groceries: string;
  utilities: string;
  repairs: string;
  staff: string;
  supplies: string;
}

export async function seedCategories(host: Owner): Promise<Categories> {
  const make = async (name: string, color: string) =>
    (
      await host.call<{ category: { id: string } }>('POST', `${exp(host)}/categories`, {
        name,
        color,
      })
    ).category.id;
  return {
    rent: await make('Rent', 'chart-1'),
    groceries: await make('Groceries', 'chart-2'),
    utilities: await make('Utilities', 'chart-3'),
    repairs: await make('Repairs', 'chart-4'),
    staff: await make('Staff meals', 'chart-5'),
    supplies: await make('Supplies', 'chart-6'),
  };
}

export interface ExpenseInput {
  title: string;
  amount: number;
  categoryId: string;
  expenseDate: string;
  paymentMethod?: 'cash' | 'upi' | 'card' | 'bank_transfer' | 'cheque' | 'other';
  vendorName?: string;
  receiptNumber?: string;
  isRecurring?: boolean;
  recurringFrequency?: 'daily' | 'weekly' | 'monthly' | 'yearly';
  recurringEndDate?: string;
  notes?: string;
}

export interface SeededExpense {
  id: string;
  updatedAt: string;
}

export async function addExpense(
  call: Call,
  host: Owner,
  input: ExpenseInput,
): Promise<SeededExpense> {
  const { expense } = await call<{ expense: SeededExpense }>('POST', exp(host), {
    paymentMethod: 'cash',
    ...input,
  });
  return expense;
}

export const approve = (call: Call, host: Owner, id: string) =>
  call('POST', `${exp(host)}/${id}/approve`, {});
export const reject = (call: Call, host: Owner, id: string, reason: string) =>
  call('POST', `${exp(host)}/${id}/reject`, { reason });
export const markPaid = (call: Call, host: Owner, id: string) =>
  call('POST', `${exp(host)}/${id}/mark-paid`, {});

/**
 * Test-only: a copy the recurring scheduler would have added for `date`,
 * approved the way the scheduler does it for an owner's template (D8).
 */
export async function seedGeneratedCopy(
  templateId: string,
  date: string,
  approved = true,
): Promise<string> {
  return db(async (c) => {
    const { rows } = await c.query<{ id: string }>(
      `insert into expenses (id, restaurant_id, category_id, title, description, amount, currency, expense_date, payment_method,
         vendor_name, is_recurring, tags, status, pending_approver, approved_by, approved_at, created_by, recurring_source_id, created_at, updated_at)
       select gen_random_uuid()::text, restaurant_id, category_id, title, description, amount, currency, $2::date, payment_method,
         vendor_name, false, tags, case when $3 then 'approved' else 'pending' end,
         case when $3 then null else 'manager_or_owner' end,
         case when $3 then created_by else null end, case when $3 then timezone('utc', now()) else null end,
         created_by, id, timezone('utc', now()), timezone('utc', now())
       from expenses where id = $1
       returning id`,
      [templateId, date, approved],
    );
    return rows[0]!.id;
  });
}
