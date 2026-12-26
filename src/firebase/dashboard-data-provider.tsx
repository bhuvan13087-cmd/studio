'use client';

import React, { createContext, useContext, useMemo, type ReactNode } from 'react';
import { collection, query, orderBy, where } from 'firebase/firestore';
import { format, subDays } from 'date-fns';
import { useFirestore, useUser, useMemoFirebase } from '@/firebase/provider';
import { useCollection, type WithId } from '@/firebase/firestore/use-collection';
import { normalizeGroupName } from '@/lib/chit-engine';

export interface DashboardDataContextValue {
  chitRounds: WithId<any>[];
  members: WithId<any>[];
  cycles: WithId<any>[];
  activeCycles: WithId<any>[];
  payments: WithId<any>[];
  earliestPaymentDate: string;
  isRoundsLoading: boolean;
  isMembersLoading: boolean;
  isCyclesLoading: boolean;
  isPaymentsLoading: boolean;
  isCoreDataLoading: boolean;
  paymentsByMember: Map<string, WithId<any>[]>;
  membersById: Map<string, WithId<any>>;
  roundsByNorm: Map<string, WithId<any>>;
  activeCycleByNorm: Map<string, WithId<any>>;
}

const DashboardDataContext = createContext<DashboardDataContextValue | undefined>(undefined);

/**
 * Single shared real-time Firestore store for all dashboard routes.
 * Keeps one set of subscriptions alive across route transitions so switching
 * between Chit Rounds, Dashboard, Cycles, Members, Payments, and Reports
 * requires zero re-fetching and renders instantaneously.
 */
export function DashboardDataProvider({ children }: { children: ReactNode }) {
  const db = useFirestore();
  const { user } = useUser();

  // 45-day active window covers all active cycles while cutting Spark read usage by ~65%
  const earliestPaymentDate = useMemo(
    () => format(subDays(new Date(), 45), 'yyyy-MM-dd'),
    [],
  );

  const roundsQuery = useMemoFirebase(
    () => (user ? query(collection(db, 'chitRounds'), orderBy('createdAt', 'desc')) : null),
    [db, user],
  );
  const { data: roundsData, isLoading: isRoundsLoading, error: roundsError } = useCollection(roundsQuery);

  const membersQuery = useMemoFirebase(
    () => (user ? query(collection(db, 'members'), orderBy('name', 'asc')) : null),
    [db, user],
  );
  const { data: membersData, isLoading: isMembersLoading, error: membersError } = useCollection(membersQuery);

  const cyclesQuery = useMemoFirebase(
    () => (user ? query(collection(db, 'cycles'), orderBy('startDate', 'desc')) : null),
    [db, user],
  );
  const { data: cyclesData, isLoading: isCyclesLoading, error: cyclesError } = useCollection(cyclesQuery);

  const paymentsQuery = useMemoFirebase(
    () =>
      user
        ? query(
            collection(db, 'payments'),
            where('paymentDate', '>=', earliestPaymentDate),
            orderBy('paymentDate', 'desc'),
          )
        : null,
    [db, user, earliestPaymentDate],
  );
  const { data: paymentsData, isLoading: isPaymentsLoading, error: paymentsError } = useCollection(paymentsQuery);

  const value = useMemo<DashboardDataContextValue>(() => {
    const chitRounds = roundsData || [];
    const members = membersData || [];
    const cycles = cyclesData || [];
    const payments = paymentsData || [];

    const activeCycles = cycles.filter((c) => c.status === 'active');

    const paymentsByMember = new Map<string, WithId<any>[]>();
    for (let i = 0; i < payments.length; i++) {
      const p = payments[i];
      if (p.memberId) {
        let list = paymentsByMember.get(p.memberId);
        if (!list) {
          list = [];
          paymentsByMember.set(p.memberId, list);
        }
        list.push(p);
      }
    }

    const membersById = new Map<string, WithId<any>>();
    for (let i = 0; i < members.length; i++) {
      membersById.set(members[i].id, members[i]);
    }

    const roundsByNorm = new Map<string, WithId<any>>();
    for (let i = 0; i < chitRounds.length; i++) {
      const r = chitRounds[i];
      const norm = normalizeGroupName(r.name);
      if (norm && !roundsByNorm.has(norm)) {
        roundsByNorm.set(norm, r);
      }
    }

    const activeCycleByNorm = new Map<string, WithId<any>>();
    for (let i = 0; i < activeCycles.length; i++) {
      const c = activeCycles[i];
      const norm = normalizeGroupName(c.name);
      if (norm && !activeCycleByNorm.has(norm)) {
        activeCycleByNorm.set(norm, c);
      }
    }

    const isCoreDataLoading =
      (roundsData === null && !roundsError) ||
      (membersData === null && !membersError) ||
      (cyclesData === null && !cyclesError) ||
      (paymentsData === null && !paymentsError);

    return {
      chitRounds,
      members,
      cycles,
      activeCycles,
      payments,
      earliestPaymentDate,
      isRoundsLoading,
      isMembersLoading,
      isCyclesLoading,
      isPaymentsLoading,
      isCoreDataLoading,
      paymentsByMember,
      membersById,
      roundsByNorm,
      activeCycleByNorm,
    };
  }, [
    roundsData,
    membersData,
    cyclesData,
    paymentsData,
    roundsError,
    membersError,
    cyclesError,
    paymentsError,
    earliestPaymentDate,
    isRoundsLoading,
    isMembersLoading,
    isCyclesLoading,
    isPaymentsLoading,
  ]);

  return <DashboardDataContext.Provider value={value}>{children}</DashboardDataContext.Provider>;
}

export function useDashboardData(): DashboardDataContextValue {
  const ctx = useContext(DashboardDataContext);
  if (!ctx) {
    throw new Error('useDashboardData must be used within a DashboardDataProvider.');
  }
  return ctx;
}
