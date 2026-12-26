
"use client"

import { useState, useEffect, useMemo } from "react"
import { Download, Printer, Loader2, Database, Filter, CheckCircle2, Clock, Users, IndianRupee, Calendar as CalendarIcon, History } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Badge } from "@/components/ui/badge"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@/components/ui/tabs"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { Calendar } from "@/components/ui/calendar"
import { useToast } from "@/hooks/use-toast"
import { useFirestore, useCollection, useMemoFirebase, useDashboardData } from "@/firebase"
import { collection, query, where } from "firebase/firestore"
import { format, parseISO, getMonth, getYear, subDays, isValid, isSameMonth } from "date-fns"
import { cn } from "@/lib/utils"
import {
  getPaymentAmount,
  getPaymentDateStr,
  getCreatedAtDateStr,
  isPaymentSuccess,
  normalizeGroupName,
} from "@/lib/chit-engine"

const MONTHS_MASTER = [
  { value: "0", label: "January" }, { value: "1", label: "February" }, { value: "2", label: "March" },
  { value: "3", label: "April" }, { value: "4", label: "May" }, { value: "5", label: "June" },
  { value: "6", label: "July" }, { value: "7", label: "August" }, { value: "8", label: "September" },
  { value: "9", label: "October" }, { value: "10", label: "November" }, { value: "11", label: "December" },
]

const YEARS = ["2024", "2025", "2026", "2027", "2028"]

export default function ReportsPage() {
  const [mounted, setMounted] = useState(false)
  const [reportType, setReportType] = useState("daily")
  const [selectedMonth, setSelectedMonth] = useState<string>(new Date().getMonth().toString())
  const [selectedYear, setSelectedYear] = useState<string>(new Date().getFullYear().toString())
  const [selectedDate, setSelectedDate] = useState<string>(format(new Date(), 'yyyy-MM-dd'))
  const [activeTab, setActiveTab] = useState("collections")
  const [isDatePickerOpen, setIsDatePickerOpen] = useState(false)
  
  const { toast } = useToast()
  const db = useFirestore()

  const {
    members,
    chitRounds: rounds,
    activeCycles: allCycles,
    payments: sharedPayments,
    earliestPaymentDate: sharedEarliestDate,
    isCoreDataLoading,
    roundsByNorm,
    activeCycleByNorm,
    paymentsByMember: sharedPaymentsByMember,
  } = useDashboardData()

  // Expand query ONLY when user selects a historical month/year or date older than shared 120-day window
  const earliestPaymentDate = useMemo(() => {
    const selectedMonthStart = format(
      subDays(new Date(Number(selectedYear), Number(selectedMonth), 1), 7),
      'yyyy-MM-dd'
    )
    const selectedDateWindow = isValid(parseISO(selectedDate))
      ? format(subDays(parseISO(selectedDate), 2), 'yyyy-MM-dd')
      : sharedEarliestDate
    let minDate = sharedEarliestDate
    if (selectedMonthStart < minDate) minDate = selectedMonthStart
    if (selectedDateWindow < minDate) minDate = selectedDateWindow
    return minDate
  }, [sharedEarliestDate, selectedYear, selectedMonth, selectedDate])

  const needsExtendedPayments = earliestPaymentDate < sharedEarliestDate

  const extendedPaymentsQuery = useMemoFirebase(() => (
    needsExtendedPayments
      ? query(collection(db, 'payments'), where('paymentDate', '>=', earliestPaymentDate))
      : null
  ), [db, needsExtendedPayments, earliestPaymentDate])
  const { data: extendedPayments, isLoading: extendedPaymentsLoading } = useCollection(extendedPaymentsQuery)

  const payments = needsExtendedPayments ? (extendedPayments || []) : sharedPayments
  const paymentsLoading = needsExtendedPayments ? (extendedPayments === null || extendedPaymentsLoading) : isCoreDataLoading

  useEffect(() => { setMounted(true) }, [])


  const filteredData = useMemo(() => {
    if (!mounted || isCoreDataLoading || paymentsLoading) return null;
    
    const focusDate = isValid(parseISO(selectedDate)) ? parseISO(selectedDate) : new Date();
    const focusDateStr = format(focusDate, 'yyyy-MM-dd');
    const yesterday = subDays(focusDate, 1);
    const yesterdayStr = format(yesterday, 'yyyy-MM-dd');

    let paymentsByMember = sharedPaymentsByMember;
    if (needsExtendedPayments) {
      paymentsByMember = new Map<string, any[]>();
      for (let i = 0; i < payments.length; i++) {
        const p = payments[i];
        if (p.memberId && isPaymentSuccess(p, false)) {
          let list = paymentsByMember.get(p.memberId);
          if (!list) {
            list = [];
            paymentsByMember.set(p.memberId, list);
          }
          list.push(p);
        }
      }
    }

    const targetMembers = members.filter(m => {
      if (m.status === 'inactive') return false;
      const scheme = roundsByNorm.get(normalizeGroupName(m.chitGroup));
      const resolvedType = (m.paymentType || scheme?.collectionType || "").toLowerCase();
      return resolvedType === reportType;
    });
    const targetIds = new Set(targetMembers.map(m => m.id));

    const checkPending = (m: any, date: Date, dateStr: string) => {
      const normGroup = normalizeGroupName(m.chitGroup);
      const activeCycle = activeCycleByNorm.get(normGroup);
      if (!activeCycle || dateStr < activeCycle.startDate || (activeCycle.endDate && dateStr > activeCycle.endDate)) return false;
      const scheme = roundsByNorm.get(normGroup);
      const resolvedType = (m.paymentType || scheme?.collectionType || "Daily");
      const mPayments = (paymentsByMember.get(m.id) || []).filter(p => isPaymentSuccess(p, false));
      if (resolvedType === 'Daily') {
        return mPayments.filter(p => getPaymentDateStr(p) === dateStr).reduce((acc, p) => acc + getPaymentAmount(p), 0) < (m.monthlyAmount || 800);
      } else {
        const hasPaidThisCycle = mPayments.some(p => {
          const pDate = getPaymentDateStr(p);
          return pDate != null && pDate >= activeCycle.startDate && (activeCycle.endDate ? pDate <= activeCycle.endDate : true);
        });
        return !hasPaidThisCycle && (!isSameMonth(date, parseISO(activeCycle.startDate)) || date.getDate() > (scheme?.dueDate || 5));
      }
    };

    let focusCollection = 0;
    let focusTxCount = 0;
    const selectedMonthNum = Number(selectedMonth);
    const selectedMonthLabel = MONTHS_MASTER.find(m => m.value === selectedMonth)?.label || "";
    let selectedMonthAmount = 0;

    for (let i = 0; i < payments.length; i++) {
      const p = payments[i];
      if (!isPaymentSuccess(p, false)) continue;
      const intakeDateStr = getCreatedAtDateStr(p);
      if (!intakeDateStr) continue;
      const amt = getPaymentAmount(p);
      if (intakeDateStr === focusDateStr) {
        focusCollection += amt;
        focusTxCount++;
      }
      if (targetIds.has(p.memberId)) {
        const d = parseISO(intakeDateStr);
        if (getYear(d).toString() === selectedYear && getMonth(d) === selectedMonthNum) {
          selectedMonthAmount += amt;
        }
      }
    }

    const unpaidToday = targetMembers.filter(m => checkPending(m, focusDate, focusDateStr));
    const unpaidYesterday = targetMembers.filter(m => checkPending(m, yesterday, yesterdayStr));

    return {
      collectionData: selectedMonthLabel ? [{ month: `${selectedMonthLabel} ${selectedYear}`, amount: selectedMonthAmount }] : [],
      unpaidToday,
      unpaidYesterday,
      focusStats: {
        collection: focusCollection,
        txCount: focusTxCount,
        pendingCount: unpaidToday.length,
        dateLabel: format(focusDate, 'EEEE, dd MMMM yyyy'),
      },
    };
  }, [mounted, isCoreDataLoading, paymentsLoading, needsExtendedPayments, reportType, selectedMonth, selectedYear, selectedDate, members, payments, roundsByNorm, activeCycleByNorm, sharedPaymentsByMember]);

  if (!mounted || isCoreDataLoading || paymentsLoading || !filteredData) return (<div className="flex h-[60vh] items-center justify-center"><Loader2 className="size-8 animate-spin text-primary" /></div>)

  return (
    <div className="space-y-6 animate-in fade-in duration-500 pb-10 overflow-x-hidden print:p-0">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 print:hidden">
        <div className="space-y-1"><h2 className="text-2xl sm:text-3xl font-headline font-bold tracking-tight text-primary">Admin Reports</h2><p className="text-sm text-muted-foreground">Synchronized intake monitoring across all groups.</p></div>
        <div className="flex items-center gap-2"><Button variant="outline" size="sm" className="h-9 px-3 text-[10px] font-bold uppercase tracking-widest" onClick={() => window.print()}><Printer className="mr-2 size-3.5" /> Print</Button></div>
      </div>

      <div className="space-y-4 print:hidden">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 border-l-4 border-primary pl-4 py-1"><div className="space-y-0.5"><h3 className="text-lg font-bold tracking-tight text-primary font-headline">Today Collections Summary</h3><p className="text-[10px] font-bold uppercase tracking-widest text-muted-foreground/60">{filteredData!.focusStats.dateLabel}</p></div></div>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <Card className="border shadow-sm bg-white overflow-hidden h-20"><CardContent className="p-4 flex flex-col justify-center h-full"><span className="text-[9px] font-extrabold uppercase tracking-[0.2em] text-muted-foreground/80 mb-0.5">Today Collections</span><div className="text-base font-bold text-emerald-600 tracking-tight">₹{filteredData!.focusStats.collection.toLocaleString()}</div></CardContent></Card>
          <Card className="border shadow-sm bg-white overflow-hidden h-20"><CardContent className="p-4 flex flex-col justify-center h-full"><span className="text-[9px] font-extrabold uppercase tracking-[0.2em] text-muted-foreground/80 mb-0.5">Members Collection</span><div className="text-base font-bold tracking-tight text-foreground">{filteredData!.focusStats.txCount}</div></CardContent></Card>
          <Card className="border shadow-sm bg-white overflow-hidden border-l-4 border-l-destructive h-20"><CardContent className="p-4 flex flex-col justify-center h-full"><span className="text-[9px] font-extrabold uppercase tracking-[0.2em] text-destructive/80 mb-0.5">Today Pending</span><div className="text-base font-bold tracking-tight text-destructive">{filteredData!.focusStats.pendingCount}</div></CardContent></Card>
        </div>
      </div>

      <div className="grid gap-4 grid-cols-1 sm:grid-cols-4 bg-card p-4 rounded-xl border border-border/50 shadow-sm print:hidden">
        <div className="space-y-2"><label className="text-[10px] font-bold uppercase text-muted-foreground ml-1">Focus Date</label><Popover open={isDatePickerOpen} onOpenChange={setIsDatePickerOpen}><PopoverTrigger asChild><Button variant="outline" className="w-full h-10 justify-start text-left font-bold text-[11px] bg-white"><CalendarIcon className="mr-3 h-4 w-4 text-primary" /><span className="flex-1 truncate">{selectedDate ? format(parseISO(selectedDate), "dd-MM-yyyy") : "Select Date"}</span></Button></PopoverTrigger><PopoverContent className="w-auto p-0" align="start"><Calendar mode="single" selected={parseISO(selectedDate)} onSelect={(date) => { if (date) { setSelectedDate(format(date, 'yyyy-MM-dd')); setIsDatePickerOpen(false); } }} disabled={(date) => date > new Date()} initialFocus /></PopoverContent></Popover></div>
        <div className="space-y-2"><label className="text-[10px] font-bold uppercase text-muted-foreground ml-1">Mode</label><Select value={reportType} onValueChange={setReportType}><SelectTrigger className="w-full h-10 text-[11px] font-bold bg-white"><Filter className="mr-2 size-3.5 text-primary" /><SelectValue /></SelectTrigger><SelectContent><SelectItem value="daily">Daily</SelectItem><SelectItem value="monthly">Monthly</SelectItem></SelectContent></Select></div>
        <div className="space-y-2"><label className="text-[10px] font-bold uppercase text-muted-foreground ml-1">Month</label><Select value={selectedMonth} onValueChange={setSelectedMonth}><SelectTrigger className="w-full h-10 text-[11px] font-bold bg-white"><CalendarIcon className="mr-2 size-3.5 text-primary" /><SelectValue /></SelectTrigger><SelectContent>{MONTHS_MASTER.map(m => (<SelectItem key={m.value} value={m.value}>{m.label}</SelectItem>))}</SelectContent></Select></div>
        <div className="space-y-2"><label className="text-[10px] font-bold uppercase text-muted-foreground ml-1">Year</label><Select value={selectedYear} onValueChange={setSelectedYear}><SelectTrigger className="w-full h-10 text-[11px] font-bold bg-white"><CalendarIcon className="mr-2 size-3.5 text-primary" /><SelectValue /></SelectTrigger><SelectContent>{YEARS.map(y => (<SelectItem key={y} value={y}>{y}</SelectItem>))}</SelectContent></Select></div>
      </div>

      <Tabs value={activeTab} onValueChange={setActiveTab} className="w-full print:hidden">
        <TabsList className="grid w-full grid-cols-3 h-auto p-1 bg-muted/50 border rounded-xl"><TabsTrigger value="collections" className="py-2.5 text-[10px] font-bold uppercase tracking-widest gap-2"><Database className="size-3.5" /> Collections</TabsTrigger><TabsTrigger value="yesterday-pending" className="py-2.5 text-[10px] font-bold uppercase tracking-widest gap-2"><History className="size-3.5" /> Yesterday Pending</TabsTrigger><TabsTrigger value="today-pending" className="py-2.5 text-[10px] font-bold uppercase tracking-widest gap-2"><Clock className="size-3.5" /> Today Pending</TabsTrigger></TabsList>
        <TabsContent value="collections" className="mt-6">
          <Card className="border shadow-sm"><Table><TableHeader className="bg-muted/30"><TableRow><TableHead className="text-[10px] uppercase font-bold tracking-widest h-10 pl-6">Month</TableHead><TableHead className="text-right text-[10px] uppercase font-bold tracking-widest h-10 pr-6">Collection</TableHead></TableRow></TableHeader><TableBody>{filteredData!.collectionData.length > 0 ? filteredData!.collectionData.map((row, i) => (<TableRow key={i} className="hover:bg-muted/5"><TableCell className="font-bold text-sm pl-6">{row.month}</TableCell><TableCell className="text-right font-bold text-emerald-600 text-sm pr-6">₹{row.amount.toLocaleString()}</TableCell></TableRow>)) : <TableRow><TableCell colSpan={2} className="h-40 text-center text-muted-foreground italic text-sm">No synchronized collections found.</TableCell></TableRow>}</TableBody></Table></Card>
        </TabsContent>
        <TabsContent value="yesterday-pending" className="mt-6">
          <Card className="border shadow-sm"><Table><TableHeader className="bg-muted/30"><TableRow><TableHead className="text-[10px] uppercase font-bold tracking-widest h-10 pl-6">Member</TableHead><TableHead className="text-[10px] uppercase font-bold tracking-widest h-10">Group</TableHead><TableHead className="text-right pr-6 text-[10px] uppercase font-bold tracking-widest h-10">Status</TableHead></TableRow></TableHeader><TableBody>{filteredData!.unpaidYesterday.length > 0 ? filteredData!.unpaidYesterday.map((m, i) => (<TableRow key={i} className="hover:bg-muted/5"><TableCell className="pl-6 py-4 font-bold text-sm">{m.name}</TableCell><TableCell className="text-[10px] font-bold text-primary uppercase">{m.chitGroup}</TableCell><TableCell className="text-right pr-6 text-[10px] font-bold text-destructive">UNPAID</TableCell></TableRow>)) : <TableRow><TableCell colSpan={3} className="h-40 text-center text-muted-foreground italic text-sm">Clear for span.</TableCell></TableRow>}</TableBody></Table></Card>
        </TabsContent>
        <TabsContent value="today-pending" className="mt-6">
          <Card className="border shadow-sm"><Table><TableHeader className="bg-muted/30"><TableRow><TableHead className="text-[10px] uppercase font-bold tracking-widest h-10 pl-6">Member</TableHead><TableHead className="text-[10px] uppercase font-bold tracking-widest h-10">Group</TableHead><TableHead className="text-right pr-6 text-[10px] uppercase font-bold tracking-widest h-10">Indicator</TableHead></TableRow></TableHeader><TableBody>{filteredData!.unpaidToday.length > 0 ? filteredData!.unpaidToday.map((m, i) => (<TableRow key={i} className="hover:bg-muted/5"><TableCell className="pl-6 py-4 font-bold text-sm">{m.name}</TableCell><TableCell className="text-[10px] font-bold text-primary uppercase">{m.chitGroup}</TableCell><TableCell className="text-right pr-6 text-[10px] font-bold text-destructive">{reportType === 'daily' ? 'PENDING' : 'OVERDUE'}</TableCell></TableRow>)) : <TableRow><TableCell colSpan={3} className="h-40 text-center text-muted-foreground italic text-sm">Clear registry.</TableCell></TableRow>}</TableBody></Table></Card>
        </TabsContent>
      </Tabs>
    </div>
  )
}
