
"use client"

import * as React from "react"
import { Loader2, ChevronLeft, Wallet, User, CalendarDays, CheckCircle2, IndianRupee } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Input } from "@/components/ui/input"
import { useFirestore, useCollection, useMemoFirebase, useUser, useDashboardData } from "@/firebase"
import { collection, query, serverTimestamp, doc, increment, writeBatch, where } from "firebase/firestore"
import { useRouter } from "next/navigation"
import { format, parseISO, eachDayOfInterval, isAfter, max, startOfDay } from "date-fns"
import { useToast } from "@/hooks/use-toast"
import { createAuditLog } from "@/firebase/logging"
import { getPaymentAmount, getPaymentDateStr, isPaymentSuccess, groupsMatch } from "@/lib/chit-engine"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Label } from "@/components/ui/label"

/**
 * @fileOverview Refined Historical Arrears Collection Page.
 * 
 * FIX: Implemented aggregate pending logic (Expected vs Paid).
 * ONLY displays members with pendingAmount > 0.
 */
export default function HistoryCollectionPage({ params }: { params: Promise<{ groupName: string, cycleId: string }> }) {
  const router = useRouter()
  const resolvedParams = React.use(params)
  const { toast } = useToast()
  const { user } = useUser()
  
  const groupName = decodeURIComponent(resolvedParams?.groupName || "").trim()
  const cycleId = decodeURIComponent(resolvedParams?.cycleId || "").trim()

  const db = useFirestore()

  // Payment Modal State
  const [isPaymentOpen, setIsPaymentOpen] = React.useState(false)
  const [selectedMember, setSelectedMember] = React.useState<any>(null)
  const [isActionPending, setIsActionPending] = React.useState(false)
  const [paymentData, setPaymentData] = React.useState({
    amount: 0,
    date: format(new Date(), 'yyyy-MM-dd'),
    method: "Cash"
  })

  const {
    cycles: cyclesData,
    members: membersData,
    chitRounds: roundsData,
    payments: sharedPayments,
    earliestPaymentDate: sharedEarliestDate,
    isCyclesLoading: cyclesLoading,
    isMembersLoading: membersLoading,
    isPaymentsLoading: sharedPaymentsLoading,
  } = useDashboardData()

  const selectedCycle = React.useMemo(() => {
    return (cyclesData || []).find(c =>
      groupsMatch(c?.name, groupName) &&
      (c.id === cycleId || c.startDate === cycleId)
    )
  }, [cyclesData, groupName, cycleId])

  const needsHistoricalPayments = !!(selectedCycle?.startDate && selectedCycle.startDate < sharedEarliestDate)

  const historicalPaymentsQuery = useMemoFirebase(() => (
    needsHistoricalPayments && selectedCycle?.id
      ? query(collection(db, 'payments'), where('cycleId', '==', selectedCycle.id))
      : null
  ), [db, needsHistoricalPayments, selectedCycle?.id])
  const { data: historicalPayments, isLoading: historicalPaymentsLoading } = useCollection(historicalPaymentsQuery)

  const paymentsData = needsHistoricalPayments ? historicalPayments : sharedPayments
  const paymentsLoading = needsHistoricalPayments ? (historicalPayments === null || historicalPaymentsLoading) : sharedPaymentsLoading

  const cycleNumber = React.useMemo(() => {
    if (!selectedCycle) return null;
    if (selectedCycle.cycleNumber) return Number(selectedCycle.cycleNumber);
    if (!Array.isArray(cyclesData)) return null;
    const groupCycles = cyclesData
      .filter(c => groupsMatch(c?.name, groupName))
      .sort((a, b) => String(a.startDate || '').localeCompare(String(b.startDate || '')));
    const idx = groupCycles.findIndex(c => c.id === selectedCycle.id);
    return idx !== -1 ? idx + 1 : null;
  }, [selectedCycle, cyclesData, groupName]);

  const pendingMembers = React.useMemo(() => {
    if (!selectedCycle || !membersData || !paymentsData || !roundsData) return []

    const startDate = selectedCycle.startDate
    const endDate = selectedCycle.endDate

    const scheme = roundsData.find(r => groupsMatch(r.name, groupName))

    const knownCycleIds = new Set(
      (Array.isArray(cyclesData) ? cyclesData : [])
        .filter((c) => groupsMatch(c?.name, groupName))
        .map((c) => c.id)
        .filter(Boolean)
    )

    const paymentsByMember = new Map<string, any[]>()
    for (let i = 0; i < paymentsData.length; i++) {
      const p = paymentsData[i]
      if (!p.memberId) continue
      if (!isPaymentSuccess(p, true)) continue
      if (p.cycleId && knownCycleIds.has(p.cycleId)) {
        if (p.cycleId !== selectedCycle.id) continue
      } else {
        const pDate = getPaymentDateStr(p)
        if (!(pDate && pDate >= startDate && (endDate ? pDate <= endDate : true))) continue
      }
      let list = paymentsByMember.get(p.memberId)
      if (!list) {
        list = []
        paymentsByMember.set(p.memberId, list)
      }
      list.push(p)
    }

    return membersData
      .filter(m => groupsMatch(m?.chitGroup, groupName) && m.status !== 'inactive')
      .map(m => {
        const resolvedType = (m.paymentType || scheme?.collectionType || "Daily");
        const schemeAmt = Number(m.monthlyAmount || scheme?.monthlyAmount || 800);
        
        const mPayments = paymentsByMember.get(m.id) || [];

        const totalPaidInCycle = mPayments.reduce((s, p) => s + getPaymentAmount(p), 0);
        
        let expectedAmount = 0;
        const isCompleted = selectedCycle?.status === 'completed';
        if (resolvedType === 'Daily') {
          const join = m.joinDate ? parseISO(m.joinDate) : parseISO(startDate);
          const start = parseISO(startDate);
          const end = parseISO(endDate);
          const effectiveStart = startOfDay(max([join, start]));
          if (!isAfter(effectiveStart, end)) {
            const interval = eachDayOfInterval({ start: effectiveStart, end });
            const days = interval.length;
            // For completed Cycles 1 & 2 (historical), lock daily amount to 800. For future/active cycles, use group's scheme amount.
            if (isCompleted && cycleNumber !== null && cycleNumber <= 2) {
              expectedAmount = days * 800;
            } else {
              expectedAmount = days * schemeAmt;
            }
          }
        } else {
          if (isCompleted && cycleNumber !== null && cycleNumber <= 2) {
            expectedAmount = 800;
          } else {
            expectedAmount = schemeAmt; // Monthly is 1 unit per cycle round
          }
        }

        const pendingAmount = Math.max(0, expectedAmount - totalPaidInCycle);

        return {
          ...m,
          resolvedType,
          pendingAmount,
          totalPaidInCycle,
          expectedAmount
        }
      })
      .filter(m => m.pendingAmount > 0)
  }, [selectedCycle, membersData, paymentsData, roundsData, groupName])

  const handleOpenPayment = (member: any) => {
    setSelectedMember(member)
    setPaymentData({
      amount: member.pendingAmount,
      date: format(new Date(), 'yyyy-MM-dd'), 
      method: "Cash"
    })
    setIsPaymentOpen(true)
  }

  const handleCollect = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!db || !selectedMember || !selectedCycle || isActionPending) return

    setIsActionPending(true)
    try {
      const now = new Date()
      const batch = writeBatch(db)
      const paymentRef = doc(collection(db, 'payments'))
      
      const paymentRecord = {
        id: paymentRef.id,
        memberId: selectedMember.id,
        memberName: selectedMember.name,
        month: format(now, 'MMMM yyyy'),
        targetDate: format(now, 'yyyy-MM-dd'),
        amountPaid: Number(paymentData.amount),
        paymentDate: now.toISOString(),
        settledAt: now.toISOString(),
        status: "success",
        method: paymentData.method,
        settlementType: "historical",
        cycleId: selectedCycle.id,
        createdAt: serverTimestamp()
      }

      // 1. Create a payment record linked to the cycle atomically
      batch.set(paymentRef, paymentRecord)
      // 2. Increment member cumulative totalPaid atomically
      batch.update(doc(db, 'members', selectedMember.id), {
        totalPaid: increment(Number(paymentData.amount))
      })
      // 3. Keep cycle totalCollection in sync for instant Wallet popup
      batch.update(doc(db, 'cycles', selectedCycle.id), {
        totalCollection: increment(Number(paymentData.amount)),
        paymentCount: increment(1)
      })
      
      await batch.commit()
      await createAuditLog(db, user, `Settled Historical Arrears ₹${paymentData.amount} for ${selectedMember.name} in ${groupName} (${selectedCycle.startDate} Cycle)`)

      toast({ title: "Payment Recorded", description: "Arrears settled for historical record." })
      setIsPaymentOpen(false)
    } catch (e: any) {
      toast({ variant: "destructive", title: "Error", description: e.message || "Failed to record settlement." })
    } finally {
      setIsActionPending(false)
    }
  }

  if (cyclesLoading || membersLoading || paymentsLoading) {
    return (<div className="flex h-[60vh] items-center justify-center"><Loader2 className="size-8 animate-spin text-primary" /></div>)
  }

  return (
    <div className="max-w-2xl mx-auto space-y-8 animate-in fade-in duration-500 pb-20">
      <div className="flex items-center gap-4">
        <Button variant="ghost" size="icon" onClick={() => router.back()} className="rounded-full transition-all active:scale-90"><ChevronLeft className="size-6" /></Button>
        <div className="space-y-0.5">
          <h2 className="text-xl font-black uppercase tracking-tight text-primary font-headline">History Settlement</h2>
          <p className="text-[10px] font-black uppercase tracking-widest text-muted-foreground/60">
            {groupName} • {selectedCycle?.startDate} Window {cycleNumber ? `• Cycle ${cycleNumber}` : ''}
          </p>
        </div>
      </div>

      <div className="rounded-xl border bg-card shadow-sm overflow-hidden border-border/60">
        <Table>
          <TableHeader className="bg-muted/30">
            <TableRow>
              <TableHead className="text-[10px] uppercase font-black tracking-widest pl-6 h-12">Member</TableHead>
              <TableHead className="text-[10px] uppercase font-black tracking-widest h-12">Total Arrears</TableHead>
              <TableHead className="w-[100px] pr-6"></TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {pendingMembers.length > 0 ? pendingMembers.map((m) => (
              <TableRow key={m.id} className="hover:bg-muted/5 transition-colors border-b last:border-none">
                <TableCell className="pl-6 py-4">
                  <div className="flex flex-col">
                    <span className="text-sm font-bold tracking-tight">{m.name}</span>
                    <span className="text-[9px] font-black text-muted-foreground uppercase tracking-widest">{m.resolvedType}</span>
                  </div>
                </TableCell>
                <TableCell>
                  <span className="text-sm font-black text-destructive tabular-nums">₹{m.pendingAmount.toLocaleString()}</span>
                </TableCell>
                <TableCell className="pr-6 text-right">
                  <Button 
                    size="sm" 
                    variant="outline" 
                    onClick={() => handleOpenPayment(m)}
                    className="h-8 text-[9px] font-black uppercase tracking-widest border-emerald-200 text-emerald-700 bg-emerald-50 hover:bg-emerald-100 shadow-sm"
                  >
                    Settle
                  </Button>
                </TableCell>
              </TableRow>
            )) : (
              <TableRow>
                <TableCell colSpan={3} className="h-40 text-center text-muted-foreground italic text-xs font-bold uppercase tracking-widest">
                  All historical arrears verified and settled.
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </div>

      <Dialog open={isPaymentOpen} onOpenChange={setIsPaymentOpen}>
        <DialogContent className="sm:max-w-[400px]">
          {selectedMember && (
            <form onSubmit={handleCollect} className="space-y-6">
              <DialogHeader>
                <DialogTitle className="flex items-center gap-2 font-headline uppercase tracking-tight"><Wallet className="size-5 text-primary" /> Arrears Processing</DialogTitle>
                <DialogDescription className="text-xs font-medium">Finalizing payment for {selectedMember.name} in legacy registry.</DialogDescription>
              </DialogHeader>

              <div className="grid gap-4">
                <div className="space-y-1.5">
                  <Label className="text-[10px] font-black uppercase text-muted-foreground ml-1">Settlement Amount (₹)</Label>
                  <Input 
                    type="number" 
                    value={paymentData.amount || ""} 
                    onChange={e => setPaymentData({...paymentData, amount: Number(e.target.value)})}
                    className="h-11 rounded-xl font-black text-lg text-primary"
                    required
                  />
                </div>
                {/* Do not require cycle date selection for historical arrears processing */}
                <div className="space-y-1.5">
                  <Label className="text-[10px] font-black uppercase text-muted-foreground ml-1">Payment Method</Label>
                  <Select value={paymentData.method} onValueChange={v => setPaymentData({...paymentData, method: v})}>
                    <SelectTrigger className="h-11 rounded-xl"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="Cash">Cash</SelectItem>
                      <SelectItem value="UPI">UPI</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>

              <DialogFooter>
                <Button 
                  type="submit" 
                  disabled={isActionPending} 
                  className="w-full h-12 font-black uppercase tracking-[0.2em] shadow-lg active:scale-95 transition-all bg-emerald-600 hover:bg-emerald-700"
                >
                  {isActionPending ? <Loader2 className="size-4 mr-2 animate-spin" /> : <CheckCircle2 className="size-4 mr-2" />}
                  Confirm Settlement
                </Button>
              </DialogFooter>
            </form>
          )}
        </DialogContent>
      </Dialog>
    </div>
  )
}
