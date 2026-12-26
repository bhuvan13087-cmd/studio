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
