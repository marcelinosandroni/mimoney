/**
 * Balance domain (TASK-1.7) — available money = cash + bank + daily liquidity.
 *
 * Pure module: no I/O, no framework imports. All money is integer cents
 * (`number` holding safe integers); floats are rejected, never rounded.
 *
 * Rules (plan §3.2, §3.3, §3.5 and brief):
 *   - `kind: "cash" | "bank" | "liquidity"` accounts count toward available only
 *     when `usable === true` AND `outside_balance === false`.
 *   - `kind: "card"` accounts NEVER count toward available; they are reported in
 *     the separate `cards` bucket (e.g. POD 26.81 stays outside by owner rule).
 *   - Any non-card account with `outside_balance === true` or `usable === false`
 *     is excluded and reported in the separate `outside` bucket.
 *   - Account balance = `opening_cents` + sum of that account's transactions with
 *     `occurred_on <= asOf` (`in` adds `amount_cents`, `out` subtracts it).
 *
 * Realized vs balance — deliberately different filters:
 *   - There are NO transaction filters here other than the `asOf` date cutoff.
 *   - Transfer legs (`transfer_id != null`) DO adjust the balances of the accounts
 *     involved: moving money between accounts (CDB apply/redeem, cash<->C6) is
 *     real cash movement, it is only neutral for realized income/expense totals.
 *     Applying both legs leaves the available total unchanged when both accounts
 *     are counted/ignored together; it only redistributes money between accounts.
 *   - Refunds (`is_refund === true`) and refunded/cancelled purchases follow the
 *     realized rule: the purchase `out` and the refund `in` BOTH count for the
 *     balance, so a fully refunded purchase nets to zero while a pending refund
 *     leaves the account lower until the money actually comes back.
 *   - A leg from/to an account not present in `accounts` is ignored (defensive:
 *     the caller is expected to pass a consistent slice).
 */

export type AccountKind = "cash" | "bank" | "liquidity" | "card";
export type Direction = "in" | "out";

export interface BalanceAccount {
  id: string;
  name?: string;
  kind: AccountKind;
  /** DB default is true; defaults to true when omitted. */
  usable?: boolean;
  /** DB default is false; defaults to false when omitted. */
  outside_balance?: boolean;
  /** Snapshot balance before any transaction; defaults to 0. */
  opening_cents?: number;
  card_mask?: string | null;
}

export interface BalanceTransaction {
  account_id: string;
  direction: Direction;
  amount_cents: number;
  /** ISO calendar date `YYYY-MM-DD` (America/Sao_Paulo semantics). */
  occurred_on: string;
  /** Present on transfer legs; they still move account balances. */
  transfer_id?: string | null;
  /** Present on refunds; still moves account balances (money returns). */
  is_refund?: boolean;
  refund_of_id?: string | null;
}

export interface BalanceInput {
  accounts: readonly BalanceAccount[];
  transactions: readonly BalanceTransaction[];
  /** Cutoff date `YYYY-MM-DD`; transactions after it are ignored. */
  asOf: string;
}

export interface BalanceLine {
  accountId: string;
  name: string;
  kind: AccountKind;
  openingCents: number;
  transactionsCents: number;
  balanceCents: number;
}

export interface CardBalance extends BalanceLine {
  kind: "card";
  cardMask: string | null;
  usable: boolean;
  outsideBalance: boolean;
  /** Cards are never part of available. */
  countedInAvailable: false;
}

export type OutsideReason = "outside_balance" | "not_usable";

export interface OutsideBalance extends BalanceLine {
  usable: boolean;
  outsideBalance: boolean;
  reason: OutsideReason;
  countedInAvailable: false;
}

export interface BalanceResult {
  asOf: string;
  /** cash + bank + liquidity (usable, not outside_balance) in cents. */
  availableCents: number;
  /** Counted accounts that make up `availableCents`. */
  components: BalanceLine[];
  /** Every card account (never part of available; POD stays here). */
  cards: CardBalance[];
  /** Non-card accounts excluded from available (usable=false / outside_balance). */
  outside: OutsideBalance[];
}

const ACCOUNT_KINDS: readonly AccountKind[] = ["cash", "bank", "liquidity", "card"];
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function assertIsoDate(value: string, label: string): void {
  if (!ISO_DATE_RE.test(value)) {
    throw new RangeError(`${label} must be an ISO date YYYY-MM-DD, got "${value}"`);
  }
  const [y, m, d] = value.split("-").map(Number) as [number, number, number];
  const probe = new Date(Date.UTC(y, m - 1, d));
  if (
    probe.getUTCFullYear() !== y ||
    probe.getUTCMonth() !== m - 1 ||
    probe.getUTCDate() !== d
  ) {
    throw new RangeError(`${label} is not a valid calendar date: "${value}"`);
  }
}

function assertCents(value: number, label: string): void {
  if (!Number.isSafeInteger(value)) {
    throw new RangeError(`${label} must be an integer amount in cents, got ${value}`);
  }
}

function assertSafeTotal(value: number, label: string): void {
  if (!Number.isSafeInteger(value)) {
    throw new RangeError(`${label} overflowed safe integer cents: ${value}`);
  }
}

function accountLine(
  account: BalanceAccount,
  transactionsCents: number,
): BalanceLine & { usable: boolean; outside: boolean } {
  const openingCents = account.opening_cents ?? 0;
  assertCents(openingCents, `account ${account.id} opening_cents`);
  const balanceCents = openingCents + transactionsCents;
  assertSafeTotal(balanceCents, `account ${account.id} balance`);
  return {
    accountId: account.id,
    name: account.name ?? account.id,
    kind: account.kind,
    openingCents,
    transactionsCents,
    balanceCents,
    usable: account.usable ?? true,
    outside: account.outside_balance ?? false,
  };
}

/**
 * Computes the available balance as of `asOf` plus the separate cards/outside
 * buckets. Does not mutate its input and never reads real clocks.
 */
export function computeBalance(input: BalanceInput): BalanceResult {
  const { accounts, transactions, asOf } = input;
  assertIsoDate(asOf, "asOf");

  const accountsById = new Map<string, BalanceAccount>();
  for (const account of accounts) {
    if (accountsById.has(account.id)) {
      throw new RangeError(`duplicate account id "${account.id}"`);
    }
    if (!ACCOUNT_KINDS.includes(account.kind)) {
      throw new RangeError(`account ${account.id} has unknown kind "${account.kind}"`);
    }
    assertCents(account.opening_cents ?? 0, `account ${account.id} opening_cents`);
    accountsById.set(account.id, account);
  }

  const transactionsByAccount = new Map<string, number>();
  for (const txn of transactions) {
    assertIsoDate(
      txn.occurred_on,
      `transaction on account ${txn.account_id} occurred_on`,
    );
    assertCents(
      txn.amount_cents,
      `transaction on account ${txn.account_id} amount_cents`,
    );
    if (txn.direction !== "in" && txn.direction !== "out") {
      throw new RangeError(
        `transaction has invalid direction "${String(txn.direction)}"`,
      );
    }
    if (txn.occurred_on > asOf) continue;
    if (!accountsById.has(txn.account_id)) continue;
    const delta = txn.direction === "in" ? txn.amount_cents : -txn.amount_cents;
    const next = (transactionsByAccount.get(txn.account_id) ?? 0) + delta;
    assertSafeTotal(next, `account ${txn.account_id} transactions`);
    transactionsByAccount.set(txn.account_id, next);
  }

  const components: BalanceLine[] = [];
  const cards: CardBalance[] = [];
  const outside: OutsideBalance[] = [];
  let availableCents = 0;

  for (const account of accounts) {
    const line = accountLine(account, transactionsByAccount.get(account.id) ?? 0);
    if (account.kind === "card") {
      cards.push({
        accountId: line.accountId,
        name: line.name,
        kind: "card",
        openingCents: line.openingCents,
        transactionsCents: line.transactionsCents,
        balanceCents: line.balanceCents,
        cardMask: account.card_mask ?? null,
        usable: line.usable,
        outsideBalance: line.outside,
        countedInAvailable: false,
      });
      continue;
    }
    if (line.usable && !line.outside) {
      availableCents += line.balanceCents;
      components.push({
        accountId: line.accountId,
        name: line.name,
        kind: line.kind,
        openingCents: line.openingCents,
        transactionsCents: line.transactionsCents,
        balanceCents: line.balanceCents,
      });
      continue;
    }
    outside.push({
      accountId: line.accountId,
      name: line.name,
      kind: line.kind,
      openingCents: line.openingCents,
      transactionsCents: line.transactionsCents,
      balanceCents: line.balanceCents,
      usable: line.usable,
      outsideBalance: line.outside,
      reason: line.outside ? "outside_balance" : "not_usable",
      countedInAvailable: false,
    });
  }

  assertSafeTotal(availableCents, "available balance");
  return { asOf, availableCents, components, cards, outside };
}
