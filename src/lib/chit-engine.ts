/**
 * chit-engine.ts
 *
 * Single source of truth for all chit fund business logic.
 * Pure TypeScript: no UI, no Firebase, no React dependencies.
 *
 * Eliminates the following duplicate logic that previously existed
 * independently in dashboard, members, payments, reports, and rounds pages:
 *   D-1  getPaymentAmount          — 5 copies
 *   D-2  getPaymentDateStr         — 5 copies (3 different fallback chains)
 *   D-3  getCreatedAtDateStr       — 3 copies
 *   D-4  computeMemberStats        — 3 full copies (critical divergences)
 *   D-5  findActiveCycle           — 6+ copies (case-mismatch bug fixed)
 *   D-6  computeTotalPaidInActiveCycle — 3 copies
 *   D-7  isPaymentSuccess          — 5 copies (!p.status divergence)
 *   D-8  handlePopupBlur           — 3 copies
 *   D-9  Monthly due-date check    — embedded in D-4 copies
 */

import {
  parseISO,
  isValid,
  startOfDay,
  isBefore,
  max,
  addDays,
  differenceInDays,
  isSameMonth,
} from 'date-fns';

/** Fast local yyyy-MM-dd formatter (avoids date-fns format() parsing overhead in hot loops). */
function formatYMD(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

// ---------------------------------------------------------------------------
// D-1 · Payment Amount
// ---------------------------------------------------------------------------

/**
 * Extracts the canonical numeric amount from a payment document.
 * Falls back through amountPaid → amount → 0.
 */
export function getPaymentAmount(p: any): number {
  return Number(p.amountPaid || p.amount || 0);
}

// ---------------------------------------------------------------------------
// D-2 · Payment Date String  (target / effective date of the payment)
// ---------------------------------------------------------------------------

/**
 * Resolves the canonical "effective date" string (yyyy-MM-dd) for a payment.
 * Priority: targetDate → paymentDate → createdAt → date → paidDate.
 *
 * This is the most complete fallback chain across all pages and fixes the
 * divergence where some pages only checked targetDate/paymentDate.
 */
export function getPaymentDateStr(p: any): string | null {
  if (p.targetDate && typeof p.targetDate === 'string') return p.targetDate;
  const raw = p.paymentDate || p.createdAt || p.date || p.paidDate;
  if (!raw) return null;
  try {
    const d = raw.toDate ? raw.toDate() : new Date(raw);
    if (isValid(d)) return formatYMD(d);
  } catch {
    // ignore invalid dates
  }
  return null;
}

// ---------------------------------------------------------------------------
// D-3 · Created-At / Intake Date String  (physical recording date)
// ---------------------------------------------------------------------------

/**
 * Resolves the date when the payment was physically recorded.
 * Different from getPaymentDateStr, which returns the effective/target date.
 * Used for "today's collection" queries.
 * Priority: createdAt → paymentDate → getPaymentDateStr fallback.
 */
export function getCreatedAtDateStr(p: any): string | null {
  const cAt = p.createdAt;
  if (cAt) {
    try {
      const d = cAt.toDate ? cAt.toDate() : new Date(cAt);
      if (isValid(d)) return formatYMD(d);
    } catch {
      // ignore
    }
  }
  const pDt = p.paymentDate;
  if (pDt) {
    try {
      const d = pDt.toDate ? pDt.toDate() : new Date(pDt);
      if (isValid(d)) return formatYMD(d);
    } catch {
      // ignore
    }
  }
  return getPaymentDateStr(p);
}

// ---------------------------------------------------------------------------
// D-7 · Payment Success Status Check
// ---------------------------------------------------------------------------

/**
 * Returns true if a payment document represents a successful payment.
 *
 * @param strict  When true (default), only 'success' and 'paid' statuses pass.
 *                When false, payments with no status field also pass — this
 *                matches legacy non-strict behavior used in dashboard/reports.
 */
export function isPaymentSuccess(p: any, strict = true): boolean {
  if (!p) return false;
  const statusLower = p.status ? String(p.status).toLowerCase() : '';
  if (statusLower === 'success' || statusLower === 'paid' || statusLower === 'verified') return true;
  if (!strict && !p.status) return true;
  return false;
}

// ---------------------------------------------------------------------------
// Group Name Normalization
// ---------------------------------------------------------------------------

/**
 * Normalizes a chit group name for consistent comparisons across pages
 * (e.g. "A GROUP", "A Group", and "A" all normalize to "a").
 */
export function normalizeGroupName(name: string | null | undefined): string {
  return String(name || '').replace(/group/gi, '').trim().toLowerCase();
}

/** Returns true if two chit group names refer to the same group. */
export function groupsMatch(a: string | null | undefined, b: string | null | undefined): boolean {
  const na = normalizeGroupName(a);
  const nb = normalizeGroupName(b);
  return na.length > 0 && na === nb;
}

// ---------------------------------------------------------------------------
// D-5 · Active Cycle Lookup
// ---------------------------------------------------------------------------

/**
 * Finds the active cycle document for a given chit group name.
 * Uses case-insensitive, trimmed string matching first, with group-name
 * normalization fallback ("A" <-> "A GROUP").
 */
export function findActiveCycle(chitGroup: string, allCycles: any[]): any | undefined {
  const trimmed = String(chitGroup || '').trim().toLowerCase();
  const exact = allCycles.find(
    (c) => String(c.name || '').trim().toLowerCase() === trimmed && c.status === 'active',
  );
  if (exact) return exact;
  return allCycles.find((c) => groupsMatch(c.name, chitGroup) && c.status === 'active');
}

// ---------------------------------------------------------------------------
// D-4 · Member Stats Calculation  (pending days / pending amount / status)
// ---------------------------------------------------------------------------

export type MemberStatus = 'paid' | 'pending' | 'waiting';

export interface MemberStats {
  calculatedPendingDays: number;
  calculatedPendingAmount: number;
  memberStatus: MemberStatus;
}

/**
 * Computes the full payment status, pending days, and pending amount for a
 * member. This is the single source of truth for all member status logic.
 *
 * Canonical logic is taken from rounds/page.tsx (most complete version).
 * Fixes:
 *   - dashboard: null crash on open-ended cycles (missing endDate guard)
 *   - members:   simplified date resolution that skipped some payment fields
 *   - all pages: inconsistent active-cycle name matching
 *
 * @param member       Firestore member document
 * @param allPayments  All payment documents
 * @param allCycles    All cycle documents
 * @param chitSchemes  All chitRounds documents
 * @param strict       false → payments with no status field count as paid
 *                     (pass false for dashboard/reports backward-compat)
 */
export function computeMemberStats(
  member: any,
  allPayments: any[],
  allCycles: any[],
  chitSchemes: any[],
  strict = true,
): MemberStats {
  const now = startOfDay(new Date());
  const todayStr = formatYMD(now);

  const activeCycle = findActiveCycle(member.chitGroup, allCycles);

  if (!activeCycle) {
    return { calculatedPendingDays: 0, calculatedPendingAmount: 0, memberStatus: 'paid' };
  }

  const mPayments = allPayments.filter(
    (p) => p.memberId === member.id && isPaymentSuccess(p, strict),
  );

  const scheme = chitSchemes.find(
    (r) =>
      String(r.name || '').trim().toLowerCase() ===
      String(member.chitGroup || '').trim().toLowerCase(),
  );
  const resolvedType: string = member.paymentType || scheme?.collectionType || 'Daily';
  const dailyRate: number = member.monthlyAmount || 800;

  let pendingDaysCount = 0;
  let memberStatus: MemberStatus = 'pending';

  if (resolvedType === 'Daily') {
    // Pre-aggregate payments by date string once: O(P_m) instead of O(D * P_m)
    const paymentsByDate = new Map<string, number>();
    for (let i = 0; i < mPayments.length; i++) {
      const p = mPayments[i];
      const dStr = getPaymentDateStr(p);
      if (dStr) {
        paymentsByDate.set(dStr, (paymentsByDate.get(dStr) || 0) + getPaymentAmount(p));
      }
    }

    if (member.joinDate && member.status !== 'inactive') {
      try {
        const rawJoinDate = parseISO(member.joinDate);
        const cycleStart = parseISO(activeCycle.startDate);
        // null-safe endDate: open-ended cycles use today as the boundary
        const cycleEnd = activeCycle.endDate ? parseISO(activeCycle.endDate) : now;
        const effectiveStart = startOfDay(max([rawJoinDate, cycleStart]));
        const effectiveEnd = isBefore(now, cycleEnd) ? now : cycleEnd;
        if (!isBefore(effectiveEnd, effectiveStart)) {
          const endStr = formatYMD(effectiveEnd);
          const cursor = new Date(
            effectiveStart.getFullYear(),
            effectiveStart.getMonth(),
            effectiveStart.getDate(),
            12,
            0,
            0,
          );
          while (true) {
            const dStr = formatYMD(cursor);
            if (dStr > endStr) break;
            if ((paymentsByDate.get(dStr) || 0) < dailyRate) {
              pendingDaysCount++;
            }
            cursor.setDate(cursor.getDate() + 1);
          }
        }
      } catch {
        // ignore date parse errors for malformed joinDate
      }
    }
    // Today's status: did the member meet the daily rate today?
    memberStatus = (paymentsByDate.get(todayStr) || 0) >= dailyRate ? 'paid' : 'pending';
  } else {
    // Monthly scheme
    const hasPaidThisCycle = mPayments.some((p) => {
      const pDate = getPaymentDateStr(p);
      return (
        pDate != null &&
        pDate >= activeCycle.startDate &&
        (activeCycle.endDate ? pDate <= activeCycle.endDate : true)
      );
    });

    if (hasPaidThisCycle) {
      memberStatus = 'paid';
      pendingDaysCount = 0;
    } else {
      const cycleStart = parseISO(activeCycle.startDate);
      const numericDueDate: number = scheme?.dueDate || 5;
      // D-9: monthly due-date check — single canonical implementation
      const isPastDue = !isSameMonth(now, cycleStart) || now.getDate() > numericDueDate;

      if (!isPastDue) {
        memberStatus = 'waiting';
      } else {
        memberStatus = 'pending';
        const rawJoinDate = parseISO(member.joinDate);
        const dueDateLimit = startOfDay(addDays(cycleStart, numericDueDate - 1));
        const countFrom = addDays(dueDateLimit, 1);
        const effectiveStart = startOfDay(max([rawJoinDate, cycleStart, countFrom]));
        // null-safe endDate for monthly too
        const effectiveEnd =
          activeCycle.endDate && isBefore(parseISO(activeCycle.endDate), now)
            ? parseISO(activeCycle.endDate)
            : now;
        if (isBefore(effectiveStart, addDays(effectiveEnd, 1))) {
          pendingDaysCount = differenceInDays(effectiveEnd, effectiveStart) + 1;
        }
      }
    }
  }

  return {
    calculatedPendingDays: pendingDaysCount,
    calculatedPendingAmount: pendingDaysCount * dailyRate,
    memberStatus,
  };
}

// ---------------------------------------------------------------------------
// D-6 · Total Amount Paid by a Member in Their Active Cycle
// ---------------------------------------------------------------------------

/**
 * Returns the total amount a member has paid within their group's active cycle.
 *
 * @param strict  false → payments with no status field are included
 *                (pass false for dashboard/payments backward-compat)
 */
export function computeTotalPaidInActiveCycle(
  memberId: string,
  chitGroup: string,
  allPayments: any[],
  allCycles: any[],
  strict = true,
): number {
  const activeCycle = findActiveCycle(chitGroup, allCycles);
  if (!activeCycle) return 0;
  return allPayments
    .filter((p) => {
      if (p.memberId !== memberId) return false;
      if (!isPaymentSuccess(p, strict)) return false;
      const pDate = getPaymentDateStr(p);
      return (
        pDate != null &&
        pDate >= activeCycle.startDate &&
        (activeCycle.endDate ? pDate <= activeCycle.endDate : true)
      );
    })
    .reduce((acc, p) => acc + getPaymentAmount(p), 0);
}

// ---------------------------------------------------------------------------
// D-8 · UI Utility: handlePopupBlur
// ---------------------------------------------------------------------------

/**
 * Blurs the focused input/textarea/select on dialog interaction events.
 * Prevents the keyboard from staying open on mobile devices.
 * Shared across rounds, members, and payments pages.
 */
export function handlePopupBlur(e: any): void {
  const ae = document.activeElement;
  if (
    ae instanceof HTMLInputElement ||
    ae instanceof HTMLTextAreaElement ||
    ae instanceof HTMLSelectElement
  ) {
    ae.blur();
    e.preventDefault();
  }
}

// ---------------------------------------------------------------------------
// D-10 · Canonical Cycle Sorting, Anomaly Analysis & Collection Attribution
// ---------------------------------------------------------------------------

/**
 * Returns all cycles for a group deduplicated strictly by document ID
 * and sorted chronologically by cycleNumber ascending (with startDate &
 * createdAt tie-breakers). Never hides cycles that share a startDate.
 */
export function getSortedGroupCycles(groupName: string, allCycles: any[]): any[] {
  if (!Array.isArray(allCycles) || !groupName) return [];
  const byId = new Map<string, any>();
  for (let i = 0; i < allCycles.length; i++) {
    const c = allCycles[i];
    if (c?.id && groupsMatch(c?.name, groupName)) {
      byId.set(c.id, c);
    }
  }
  const sorted = Array.from(byId.values()).sort((a, b) => {
    const numA = Number(a?.cycleNumber) || 0;
    const numB = Number(b?.cycleNumber) || 0;
    if (numA > 0 && numB > 0 && numA !== numB) return numA - numB;
    const startCmp = String(a?.startDate || '').localeCompare(String(b?.startDate || ''));
    if (startCmp !== 0) return startCmp;
    return String(a?.createdAt || '').localeCompare(String(b?.createdAt || ''));
  });
  return sorted.map((c, i) => ({
    ...c,
    cycleNumber: Number(c.cycleNumber) || (i + 1),
  }));
}

export interface CycleAnalysisResult {
  cycles: any[];
  anomalies: string[];
  cycleFlags: Map<string, string[]>;
}

/**
 * Inspects a group's cycles (read-only) for duplicate startDates, overlapping
 * boundaries, out-of-order dates, missing cycle numbers, and multiple active cycles.
 */
export function analyzeGroupCycles(groupName: string, allCycles: any[]): CycleAnalysisResult {
  const numbered = getSortedGroupCycles(groupName, allCycles);
  const anomalies: string[] = [];
  const cycleFlags = new Map<string, string[]>();

  const addFlag = (id: string, flag: string) => {
    const list = cycleFlags.get(id) || [];
    if (!list.includes(flag)) {
      list.push(flag);
      cycleFlags.set(id, list);
    }
  };

  const seenStarts = new Map<string, any[]>();
  for (let i = 0; i < numbered.length; i++) {
    const curr = numbered[i];
    if (curr.startDate) {
      const list = seenStarts.get(curr.startDate) || [];
      list.push(curr);
      seenStarts.set(curr.startDate, list);
    }
    if (i > 0) {
      const prev = numbered[i - 1];
      if (curr.cycleNumber - prev.cycleNumber > 1) {
        anomalies.push(`Missing cycle numbers between Cycle ${prev.cycleNumber} and Cycle ${curr.cycleNumber}.`);
        addFlag(curr.id, `Gap after Cycle ${prev.cycleNumber}`);
      }
      if (curr.startDate && prev.startDate && curr.startDate < prev.startDate) {
        anomalies.push(`Cycle ${curr.cycleNumber} start date (${curr.startDate}) is earlier than Cycle ${prev.cycleNumber} (${prev.startDate}).`);
        addFlag(curr.id, 'Out-of-order start date');
      } else if (curr.startDate && prev.endDate && curr.startDate <= prev.endDate) {
        anomalies.push(`Cycle ${curr.cycleNumber} (${curr.startDate}) overlaps Cycle ${prev.cycleNumber} end (${prev.endDate}).`);
        addFlag(curr.id, `Overlaps Cycle ${prev.cycleNumber}`);
      }
    }
  }

  seenStarts.forEach((docs, start) => {
    if (docs.length > 1) {
      const nums = docs.map((d) => d.cycleNumber).join(', ');
      anomalies.push(`Duplicate start date (${start}) on Cycles ${nums}.`);
      docs.forEach((d) => addFlag(d.id, 'Duplicate start date'));
    }
  });

  const active = numbered.filter((c) => c.status === 'active');
  if (active.length > 1) {
    anomalies.push(`Multiple active cycles detected (${active.map((c) => `Cycle ${c.cycleNumber}`).join(', ')}).`);
    active.forEach((c) => addFlag(c.id, 'Multiple active'));
  }

  return { cycles: numbered, anomalies, cycleFlags };
}

/**
 * Returns all qualifying payment documents for a specific cycle using
 * cycleId-first attribution:
 *   1. If payment has a valid `cycleId` matching a known cycle in this group,
 *      attribute it exclusively to that `cycleId` (prevents double-counting across
 *      overlapping dates and preserves historical settlements).
 *   2. Otherwise (legacy payments without `cycleId`), fall back to date range
 *      [cycle.startDate, cycle.endDate].
 */
export function getGroupCyclePayments(
  groupName: string,
  cycle: any,
  allGroupCycles: any[],
  payments: any[],
  members: any[],
  strict = false,
): any[] {
  if (!cycle || !payments || !members) return [];

  const groupMemberIds = new Set<string>();
  for (let i = 0; i < members.length; i++) {
    const m = members[i];
    if (m?.id && groupsMatch(m.chitGroup, groupName)) {
      groupMemberIds.add(m.id);
    }
  }

  const knownCycleIds = new Set<string>();
  for (let i = 0; i < allGroupCycles.length; i++) {
    if (allGroupCycles[i]?.id) knownCycleIds.add(allGroupCycles[i].id);
  }

  const matched: any[] = [];
  for (let i = 0; i < payments.length; i++) {
    const p = payments[i];
    if (!groupMemberIds.has(p.memberId)) continue;
    if (!isPaymentSuccess(p, strict)) continue;

    if (p.cycleId && knownCycleIds.has(p.cycleId)) {
      if (p.cycleId === cycle.id) {
        matched.push(p);
      }
      continue;
    }

    const pDate = getPaymentDateStr(p);
    if (pDate != null && pDate >= cycle.startDate && (cycle.endDate ? pDate <= cycle.endDate : true)) {
      matched.push(p);
    }
  }

  return matched;
}

/**
 * Computes total collection amount and payment count for a specific cycle
 * from payment records using `getGroupCyclePayments`.
 */
export function computeGroupCycleCollection(
  groupName: string,
  cycle: any,
  allGroupCycles: any[],
  payments: any[],
  members: any[],
  strict = false,
): { totalAmount: number; paymentCount: number } {
  const matched = getGroupCyclePayments(groupName, cycle, allGroupCycles, payments, members, strict);
  let totalAmount = 0;
  for (let i = 0; i < matched.length; i++) {
    totalAmount += getPaymentAmount(matched[i]);
  }
  return { totalAmount, paymentCount: matched.length };
}

/**
 * Single source of truth for resolving a cycle's collection amount across all views:
 *   - Uses the stored atomic `cycle.totalCollection` for completed cycles and
 *     archived active cycles whose startDate predates the shared real-time payment window.
 *   - Computes directly from live `payments` via `computeGroupCycleCollection` for
 *     current active cycles within the real-time window.
 */
export function resolveGroupCycleCollection(
  groupName: string,
  cycle: any,
  allGroupCycles: any[],
  payments: any[],
  members: any[],
  earliestPaymentDate?: string,
  strict = false,
): number {
  if (!cycle) return 0;
  const predatesWindow = Boolean(
    earliestPaymentDate && cycle.startDate && cycle.startDate < earliestPaymentDate,
  );
  if (typeof cycle.totalCollection === 'number' && (cycle.status === 'completed' || predatesWindow)) {
    return cycle.totalCollection;
  }
  return computeGroupCycleCollection(groupName, cycle, allGroupCycles, payments, members, strict)
    .totalAmount;
}
