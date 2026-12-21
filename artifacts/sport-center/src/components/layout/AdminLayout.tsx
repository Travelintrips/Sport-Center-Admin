import { ReactNode, useEffect, useRef } from "react";
import { Link, useLocation } from "wouter";
import logoUrl from "@assets/logosc_1780088803724.png";
import { 
  LayoutDashboard, 
  CalendarDays, 
  MapPin, 
  Clock, 
  Users, 
  Tag, 
  Settings as SettingsIcon,
  LogOut,
  Menu,
  X,
  Dumbbell,
  Fingerprint,
  Plane,
  Calendar,
  Shield,
  ShieldCheck,
  DollarSign,
  Wrench,
  TrendingUp,
  QrCode,
  Bell,
  RefreshCw,
  Building2,
  Send,
  Receipt,
  UserCog,
  Landmark,
  MessageSquare,
  Bot,
  TrendingDown,
  FileText,
  Activity,
  XCircle,
  AlertTriangle,
  CreditCard,
  WalletCards,
  Sheet,
} from "lucide-react";
import { useGetMe, useLogout, getGetMeQueryKey } from "@workspace/api-client-react";
import { useQueryClient, useQuery } from "@tanstack/react-query";
import { removeToken, getToken } from "@/lib/auth";
import { Button } from "@/components/ui/button";
import { useState } from "react";
import AiAsistenWidget from "@/components/admin/AiAsistenWidget";
import { useToast } from "@/hooks/use-toast";
import { isRestrictedBookingQa } from "@/lib/bookingQaMode";

const ADMIN_BOOKING_ALLOWED_PATHS = [
  "/admin/dashboard",
  "/admin/bookings",
  "/admin/checkout",
  "/admin/calendar",
  "/admin/qr-checkin",
  "/admin/reschedule",
  "/admin/extensions",
  "/admin/customers",
  "/admin/memberships",
] as const;

function isAdminBookingPathAllowed(path: string): boolean {
  return ADMIN_BOOKING_ALLOWED_PATHS.some(
    (allowed) => path === allowed || path.startsWith(`${allowed}/`),
  );
}

const NAV_GROUPS = [
  {
    label: "Utama",
    items: [
      { href: "/admin/dashboard", label: "Dashboard", icon: LayoutDashboard },
      { href: "/admin/bookings", label: "Pemesanan", icon: CalendarDays },
      { href: "/admin/events", label: "Event", icon: CalendarDays },
      { href: "/admin/wa-bookings", label: "WA Booking", icon: MessageSquare },
      { href: "/admin/wa-ai", label: "AI WA Assistant", icon: Bot },
      { href: "/admin/mina-widget", label: "Widget Chat Mina", icon: MessageSquare },
      { href: "/admin/calendar", label: "Kalender", icon: Calendar },
      { href: "/admin/qr-checkin", label: "QR Check-In", icon: QrCode },
      { href: "/admin/reschedule", label: "Reschedule", icon: RefreshCw },
      { href: "/admin/extensions", label: "Tambah Waktu", icon: Clock },
    ],
  },
  {
    label: "Fasilitas",
    items: [
      { href: "/admin/facilities", label: "Fasilitas", icon: MapPin },
      { href: "/admin/schedule", label: "Jadwal Blokir", icon: Clock },
      { href: "/admin/maintenance", label: "Pemeliharaan", icon: Wrench },
      { href: "/admin/pricing-rules", label: "Aturan Harga", icon: DollarSign },
    ],
  },
  {
    label: "Pelanggan",
    items: [
      { href: "/admin/customers", label: "Pelanggan", icon: Users },
      { href: "/admin/company-verifications", label: "Verifikasi Karyawan", icon: ShieldCheck },
      { href: "/admin/company-billing", label: "Tagihan Perusahaan", icon: Building2 },
      { href: "/admin/memberships", label: "Member Gym", icon: Dumbbell },
      { href: "/admin/corporate-gym", label: "GYM Corporate Membership", icon: Building2 },
      { href: "/admin/gym-x904", label: "Absensi Gym X904", icon: Fingerprint },
      { href: "/admin/ap-members", label: "Member AP", icon: Plane },
      { href: "/admin/promos", label: "Promo", icon: Tag },
    ],
  },
  {
    label: "Laporan & Sistem",
    items: [
      { href: "/admin/reports", label: "Laporan Keuangan", icon: TrendingUp },
      { href: "/admin/google-sheets", label: "Google Sheets", icon: Sheet },
      { href: "/admin/expenses", label: "Pengeluaran SC", icon: TrendingDown },
      { href: "/admin/sc-employees", label: "Data Karyawan SC", icon: Users },
      { href: "/admin/vendors", label: "Daftar Vendor", icon: Building2 },
      { href: "/admin/notifications", label: "Kirim WA", icon: Send },
      { href: "/admin/notification-templates", label: "Template WA", icon: Bell },
      { href: "/admin/document-settings", label: "Template Dokumen", icon: FileText },
      { href: "/admin/document-templates", label: "Template WA Dokumen", icon: FileText },
      { href: "/admin/tax-report", label: "Laporan Pajak PPN", icon: Receipt },
      { href: "/admin/bank-reconciliation", label: "Rekonsiliasi Bank", icon: Landmark },
      { href: "/admin/operator-accounts", label: "Akun Operator", icon: UserCog },
      { href: "/admin/user-roles", label: "Pengguna & Hak Akses", icon: ShieldCheck },
      { href: "/admin/audit-log", label: "Audit Log", icon: Shield },
      { href: "/admin/release-approval", label: "Owner Release Approval", icon: ShieldCheck },
      { href: "/admin/data-connections", label: "Data Connections", icon: Activity },
      { href: "/admin/settings", label: "Pengaturan", icon: SettingsIcon },
      { href: "/admin/paylabs", label: "Paylabs Payment Gateway", icon: CreditCard },
      { href: "/admin/payment-settlement", label: "Rekening & Settlement", icon: WalletCards },
    ],
  },
];

interface HealthSummary {
  summary: { error: number; changed: number; warning: number };
  connections: { key: string; name: string; status: string; message: string }[];
}

interface PendingApprovalSummary {
  total: number;
}

async function fetchHealthSummary(): Promise<HealthSummary> {
  const res = await fetch("/api/admin/system/connections/health", {
    headers: { Authorization: `Bearer ${getToken()}` },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

async function fetchPendingApprovals(): Promise<PendingApprovalSummary> {
  const res = await fetch(
    "/api/admin/wa-bookings?status=waiting_admin_approval&page=1&limit=1",
    { headers: { Authorization: `Bearer ${getToken()}` } },
  );
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json();
  return { total: Number(data?.total ?? 0) };
}

export default function AdminLayout({ children }: { children: ReactNode }) {
  const [location, setLocation] = useLocation();
  const bookingQa = isRestrictedBookingQa(import.meta.env.VITE_SC_BOOKING_QA, typeof window === "undefined" ? undefined : window.location.origin);
  const [isMobileOpen, setIsMobileOpen] = useState(false);
  const { toast } = useToast();
  const previousApprovalCount = useRef<number | null>(null);
  const isReleaseApprovalDevHost = typeof window !== "undefined" && (
    window.location.hostname.toLowerCase() === "localhost" ||
    window.location.hostname.toLowerCase() === "127.0.0.1" ||
    (window.location.hostname.toLowerCase() === "dev.cstlogistic.co.id" && window.location.port === "8443")
  );
  
  const queryClient = useQueryClient();

  const { data: user, isLoading, isError, isFetching } = useGetMe({
    query: {
      retry: false,
      queryKey: getGetMeQueryKey(),
      staleTime: 0,
    }
  });

  const { data: releaseApprovalSession } = useQuery<{eligible:boolean}>({
    queryKey: ["release-approval-eligibility",user?.id],
    enabled: isReleaseApprovalDevHost && ["owner","admin"].includes(String(user?.role)),
    queryFn: async () => {
      const response = await fetch("/api/admin/release-approval/session-check",{headers:{Authorization:"Bearer "+getToken()},cache:"no-store"});
      if(!response.ok)return {eligible:false};
      const data=await response.json();
      return {eligible:data.eligible===true};
    },
    retry:false,
    staleTime:0,
  });
  const { data: healthData } = useQuery<HealthSummary>({
    queryKey: ["system-connections-health"],
    queryFn: fetchHealthSummary,
    enabled: !bookingQa && !!user && user?.role !== "admin_booking",
    staleTime: 5 * 60 * 1000,
    refetchInterval: 5 * 60 * 1000,
    refetchOnWindowFocus: false,
  });

  const { data: pendingApprovalData } = useQuery<PendingApprovalSummary>({
    queryKey: ["pending-admin-approvals"],
    queryFn: fetchPendingApprovals,
    enabled: !!user && user?.role !== "admin_booking",
    staleTime: 5_000,
    refetchInterval: 15_000,
    refetchOnWindowFocus: true,
  });

  const { data: portalSettings } = useQuery<any>({
    queryKey: ["admin-portal-settings"],
    queryFn: async () => {
      const response = await fetch("/api/settings", { credentials: "same-origin" });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return response.json();
    },
    enabled: !!user && user?.role !== "admin_booking",
    staleTime: 30_000,
    refetchOnWindowFocus: true,
  });

  const isBookingOperator = user?.role === "admin_booking";
  const pendingApprovalCount = isBookingOperator ? 0 : (pendingApprovalData?.total ?? 0);

  useEffect(() => {
    if (!user || pendingApprovalData == null) return;

    const previous = previousApprovalCount.current;
    if (previous !== null && pendingApprovalCount > previous) {
      const added = pendingApprovalCount - previous;
      toast({
        title: `🔔 ${added} approval booking baru`,
        description: `Total ${pendingApprovalCount} booking menunggu persetujuan admin.`,
        duration: 10_000,
      });

      if (typeof Notification !== "undefined" && Notification.permission === "granted") {
        new Notification("Sport Center — Approval Baru", {
          body: `${pendingApprovalCount} booking menunggu persetujuan admin.`,
        });
      }
    }
    previousApprovalCount.current = pendingApprovalCount;
  }, [pendingApprovalCount, pendingApprovalData, toast, user]);

  useEffect(() => {
    if (!user) return;
    const baseTitle = "Sport Center Admin";
    document.title = pendingApprovalCount > 0
      ? `(${pendingApprovalCount}) 🔔 ${baseTitle}`
      : baseTitle;
    return () => {
      document.title = baseTitle;
    };
  }, [pendingApprovalCount, user]);

  const connectionErrors = bookingQa ? 0 : (healthData?.summary.error ?? 0) + (healthData?.summary.changed ?? 0);
  const connectionWarnings = bookingQa ? 0 : healthData?.summary.warning ?? 0;

  const logoutMutation = useLogout({
    mutation: {
      onSuccess: () => {
        removeToken();
        queryClient.clear();
        setLocation("/");
      }
    }
  });

  useEffect(() => {
    if (isError && location !== "/admin/login") {
      setLocation("/admin/login");
    }
  }, [isError, location, setLocation]);

  useEffect(() => {
    if (user?.role !== "admin_booking") return;
    if (!isAdminBookingPathAllowed(location)) {
      setLocation("/admin/bookings");
    }
  }, [location, setLocation, user?.role]);

  const handleLogout = () => { logoutMutation.mutate(); };

  if (isLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-background">
        <div className="animate-pulse flex flex-col items-center">
          <div className="w-12 h-12 bg-primary/20 rounded-full mb-4"></div>
          <div className="text-muted-foreground font-medium">Memuat portal admin...</div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-[100dvh] flex flex-col md:flex-row bg-muted/20">
      {/* Mobile Header */}
      <header className="md:hidden flex items-center justify-between p-4 bg-background border-b z-20">
        <Link href="/admin" className="font-bold text-lg text-primary flex items-center gap-2">
          <div className="w-6 h-6 rounded bg-primary text-primary-foreground flex items-center justify-center text-xs">S</div>
          Admin Portal
          {(bookingQa || import.meta.env.DEV) && (
            <span className="text-[10px] font-black tracking-widest px-2 py-0.5 rounded-full bg-amber-400/15 text-amber-500 border border-amber-400/30 uppercase">
              DEV
            </span>
          )}
        </Link>
        <button onClick={() => setIsMobileOpen(!isMobileOpen)} className="p-2 -mr-2">
          {isMobileOpen ? <X /> : <Menu />}
        </button>
      </header>

      {/* Sidebar */}
      <aside className={`
        fixed inset-y-0 left-0 z-10 w-60 bg-sidebar text-sidebar-foreground border-r border-sidebar-border
        transform transition-transform duration-200 ease-in-out
        md:translate-x-0 md:static md:flex-shrink-0
        flex flex-col
        ${isMobileOpen ? 'translate-x-0' : '-translate-x-full'}
      `}>
        <div className="h-14 hidden md:flex items-center px-4 border-b border-sidebar-border bg-sidebar-primary text-sidebar-primary-foreground">
          <Link href="/admin" className="font-bold text-base flex items-center gap-2 flex-1 min-w-0">
            <img src={logoUrl} alt="Logo" className="w-7 h-7 rounded object-cover shrink-0" />
            <span className="truncate">Admin Portal</span>
          </Link>
          {(bookingQa || import.meta.env.DEV) && (
            <span className="ml-2 shrink-0 text-[10px] font-black tracking-widest px-2 py-0.5 rounded-full bg-amber-400/20 text-amber-300 border border-amber-400/30 uppercase">
              DEV
            </span>
          )}
        </div>

        <div className="flex-1 overflow-y-auto py-3">
          <nav className="px-2 space-y-4">
            {NAV_GROUPS.map((group) => ({
              ...group,
              items: isBookingOperator
                ? group.items.filter((item) =>
                    ADMIN_BOOKING_ALLOWED_PATHS.some((allowed) => item.href === allowed),
                  )
                : group.items,
            })).filter((group) => group.items.length > 0).map((group) => (
              <div key={group.label}>
                <div className="px-3 pb-1 text-[10px] font-semibold uppercase tracking-wider text-sidebar-foreground/40">
                  {group.label}
                </div>
                <div className="space-y-0.5">
                  {group.items.filter((item) =>
                    (!bookingQa || !["/admin/data-connections", "/admin/paylabs"].includes(item.href)) &&
                    (item.href !== "/admin/corporate-gym" || (import.meta.env.VITE_GYM_CORPORATE_DRAFT_ENABLED === "true" && ["owner","super_admin","admin"].includes(String(user?.role)))) &&
                    (item.href !== "/admin/user-roles" || String(user?.role) === "owner" || user?.role === "super_admin") &&
                    (item.href !== "/admin/release-approval" || (releaseApprovalSession?.eligible === true && isReleaseApprovalDevHost))
                  ).map((item) => {
                    const isActive = location === item.href || (location === "/admin" && item.href === "/admin/dashboard");
                    const Icon = item.icon;
                    const isDataConn = item.href === "/admin/data-connections";
                    const isApprovalNav =
                      item.href === "/admin/wa-bookings" || item.href === "/admin/bookings";
                    const showConnectionBadge = isDataConn && (connectionErrors > 0 || connectionWarnings > 0);
                    const showApprovalBadge = isApprovalNav && pendingApprovalCount > 0;
                    const showBadge = showConnectionBadge || showApprovalBadge;
                    const badgeColor = showApprovalBadge
                      ? "bg-red-500"
                      : isDataConn && connectionErrors > 0
                        ? "bg-red-500"
                        : "bg-amber-500";
                    const badgeCount = showApprovalBadge
                      ? pendingApprovalCount
                      : isDataConn
                        ? (connectionErrors || connectionWarnings)
                        : 0;
                    return (
                      <Link
                        key={item.href}
                        href={item.href}
                        className={`
                          flex items-center gap-2.5 px-3 py-2 rounded-md text-sm font-medium transition-colors
                          ${isActive 
                            ? 'bg-sidebar-accent text-sidebar-accent-foreground' 
                            : 'text-sidebar-foreground/70 hover:bg-sidebar-accent/60 hover:text-sidebar-accent-foreground'}
                        `}
                        onClick={() => setIsMobileOpen(false)}
                      >
                        <Icon size={16} className={isActive ? 'text-orange-400' : 'text-sidebar-foreground/40'} />
                        {item.label}
                        {showBadge && (
                          <span className={`ml-auto ${badgeColor} text-white text-[10px] font-bold px-1.5 py-0.5 rounded-full min-w-[18px] text-center`}>
                            {badgeCount}
                          </span>
                        )}
                      </Link>
                    );
                  })}
                </div>
              </div>
            ))}
          </nav>
        </div>

        <div className="p-3 border-t border-sidebar-border">
          {(bookingQa || import.meta.env.DEV) && (
            <div className="mb-2 flex items-center gap-2 px-3 py-2 rounded-md bg-amber-400/10 border border-amber-400/20">
              <span className="w-1.5 h-1.5 rounded-full bg-amber-400 shrink-0 animate-pulse" />
              <div className="min-w-0">
                <p className="text-[10px] font-bold text-amber-400 uppercase tracking-wider">Development DB</p>
                <p className="text-[9px] text-amber-400/60 truncate">Supabase CST DEV</p>
              </div>
            </div>
          )}
          <div className="flex items-center gap-2.5 px-3 py-2 mb-1">
            <div className="w-7 h-7 rounded-full bg-white/10 flex items-center justify-center text-white font-bold text-xs flex-shrink-0">
              {user?.name?.charAt(0) || 'A'}
            </div>
            <div className="flex-1 min-w-0">
              <p className="text-xs font-semibold truncate text-sidebar-foreground">{user?.name || 'Admin'}</p>
              <p className="text-[10px] text-sidebar-foreground/50 truncate">{user?.role ?? user?.email}</p>
            </div>
          </div>
          <Button 
            variant="ghost" 
            size="sm"
            className="w-full justify-start text-sidebar-foreground/60 hover:text-red-400 hover:bg-red-500/10"
            onClick={handleLogout}
            disabled={logoutMutation.isPending}
          >
            <LogOut size={16} className="mr-2" />
            Keluar
          </Button>
        </div>
      </aside>

      {/* Main Content */}
      <main className="flex-1 flex flex-col min-w-0 h-[100dvh] overflow-y-auto bg-background">
        {bookingQa && (
          <div role="status" className="border-b border-amber-200 bg-amber-50 px-4 py-2 text-xs text-amber-900">
            DEV — Uji booking. Monitoring koneksi dan konfigurasi gateway Paylabs tidak tersedia pada lingkungan ini.
          </div>
        )}
        {pendingApprovalCount > 0 && (
          <Link href="/admin/wa-bookings">
            <div className="flex items-center gap-3 px-4 py-3 bg-red-600 text-white text-sm font-semibold cursor-pointer hover:bg-red-700 transition-colors shadow-sm">
              <Bell size={17} className="shrink-0 animate-pulse" />
              <span>
                <span className="font-black">{pendingApprovalCount} booking menunggu persetujuan admin</span>
                {" — jangan sampai terlewat."}
              </span>
              <span className="ml-auto shrink-0 underline font-bold">Buka Approval →</span>
            </div>
          </Link>
        )}
        {connectionErrors > 0 && (
          <Link href="/admin/data-connections">
            <div className="flex items-center gap-3 px-4 py-2.5 bg-red-600 text-white text-xs font-medium cursor-pointer hover:bg-red-700 transition-colors">
              <XCircle size={14} className="shrink-0" />
              <span>
                <span className="font-bold">{connectionErrors} koneksi error</span>
                {" — "}
                {healthData?.connections
                  .filter((c) => c.status === "error" || c.status === "changed")
                  .slice(0, 2)
                  .map((c) => c.name)
                  .join(", ")}
                {(healthData?.connections.filter((c) => c.status === "error" || c.status === "changed").length ?? 0) > 2
                  ? ` +${(healthData?.connections.filter((c) => c.status === "error" || c.status === "changed").length ?? 0) - 2} lainnya`
                  : ""}
              </span>
              <span className="ml-auto shrink-0 underline">Lihat Detail →</span>
            </div>
          </Link>
        )}
        {connectionErrors === 0 && connectionWarnings > 0 && (
          <Link href="/admin/data-connections">
            <div className="flex items-center gap-3 px-4 py-2 bg-amber-500 text-white text-xs font-medium cursor-pointer hover:bg-amber-600 transition-colors">
              <AlertTriangle size={14} className="shrink-0" />
              <span>
                <span className="font-bold">{connectionWarnings} koneksi warning</span>
                {" — "}
                {healthData?.connections
                  .filter((c) => c.status === "warning")
                  .slice(0, 2)
                  .map((c) => c.name)
                  .join(", ")}
              </span>
              <span className="ml-auto shrink-0 underline">Lihat Detail →</span>
            </div>
          </Link>
        )}
        <div className="flex-1 p-4 md:p-8">
          {children}
        </div>
      </main>
      
      {user && !isBookingOperator && portalSettings?.aiAssistantWidgetEnabled !== false && <AiAsistenWidget />}

      {/* Mobile Backdrop */}
      {isMobileOpen && (
        <div 
          className="fixed inset-0 bg-background/80 backdrop-blur-sm z-0 md:hidden"
          onClick={() => setIsMobileOpen(false)}
        />
      )}
    </div>
  );
}
