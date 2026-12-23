import { useMemo, useState, type FormEvent, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { SafeAreaTopScrim } from "@hatch/space-sdk/client";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import type { Actions } from "../../server/src/actions";
import { api, type ApiResponse } from "./api";

const FIELDS = actionFields<typeof Actions>();

type State = ApiResponse<typeof api, "getState">;
type Txn = State["transactions"][number];
type Product = State["products"][number];
type Employee = State["employees"][number];
type Shift = State["shifts"][number];
type Customer = State["customers"][number];
type Tab = "home" | "ledger" | "stock" | "shift" | "customer";

const INCOME_CATS = ["商品销售", "服务收入", "外卖平台", "储值充值", "其他收入"];
const EXPENSE_CATS = ["进货", "房租", "水电燃气", "工资", "耗材包装", "平台佣金", "维修", "其他支出"];
const PAYMENTS = ["微信", "支付宝", "现金", "银行卡", "赊账", "其他"];

function pad(n: number) { return String(n).padStart(2, "0"); }
function dateStr(d: Date) { return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }
function today() { return dateStr(new Date()); }
function addDays(base: string, days: number) {
  const d = new Date(`${base}T00:00:00`);
  d.setDate(d.getDate() + days);
  return dateStr(d);
}
function fmtDate(s: string) {
  const d = new Date(`${s}T00:00:00`);
  const week = ["日", "一", "二", "三", "四", "五", "六"][d.getDay()] ?? "";
  return `${d.getMonth() + 1}月${d.getDate()}日 周${week}`;
}
function yuan(cents: number) {
  const sign = cents < 0 ? "-" : "";
  return `${sign}¥${(Math.abs(cents) / 100).toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}
function yuanShort(cents: number) {
  const v = cents / 100;
  return Number.isInteger(v) ? `¥${v.toLocaleString("zh-CN")}` : yuan(cents);
}
function parseYuan(s: string): number | null {
  const v = Number(s);
  if (!Number.isFinite(v) || v < 0) return null;
  return Math.round(v * 100);
}
function centsToInput(cents: number) { return cents === 0 ? "" : String(cents / 100); }
function wageOf(shift: Shift, emp: Employee | undefined) {
  return emp ? Math.round((shift.minutes / 60) * emp.hourlyCents) : 0;
}
function hoursLabel(minutes: number) {
  const h = minutes / 60;
  return `${Number.isInteger(h) ? h : h.toFixed(1)} 小时`;
}

const inputCls = "w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-base text-[var(--text)] outline-none focus:border-[var(--accent)]";
const labelCls = "block text-sm font-medium text-[var(--dim)] mb-1";

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="block">
      <span className={labelCls}>{label}</span>
      {children}
    </label>
  );
}

function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  return (
    <div className="fixed inset-0 z-40 flex items-end justify-center bg-black/45 sm:items-center" role="dialog" aria-label={title}>
      <div className="max-h-[92dvh] w-full max-w-lg overflow-y-auto rounded-t-2xl bg-[var(--surface)] p-5 pb-safe sm:rounded-2xl">
        <div className="mb-4 flex items-center justify-between">
          <h2 className="font-display text-xl font-bold text-[var(--text)]">{title}</h2>
          <button type="button" aria-label="关闭" onClick={onClose} className="rounded-full px-3 py-1 text-lg text-[var(--dim)]">✕</button>
        </div>
        {children}
      </div>
    </div>
  );
}

function ConfirmDelete({ label, onConfirm, pending }: { label: string; onConfirm: () => void; pending?: boolean }) {
  const [armed, setArmed] = useState(false);
  if (!armed) {
    return (
      <button type="button" aria-label={label} onClick={() => setArmed(true)} className="rounded-lg px-3 py-1.5 text-sm text-[var(--red)]">
        删除
      </button>
    );
  }
  return (
    <span className="inline-flex items-center gap-1">
      <button type="button" aria-label={`确认${label}`} disabled={pending} onClick={onConfirm} className="rounded-lg bg-[var(--red)] px-3 py-1.5 text-sm font-medium text-white">
        确认删除
      </button>
      <button type="button" aria-label="取消删除" onClick={() => setArmed(false)} className="rounded-lg px-2 py-1.5 text-sm text-[var(--dim)]">取消</button>
    </span>
  );
}

function Empty({ text, action }: { text: string; action?: ReactNode }) {
  return (
    <div className="rounded-2xl border border-dashed border-[var(--border)] px-4 py-10 text-center">
      <p className="text-[var(--dim)]">{text}</p>
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

type SheetState =
  | { type: "profile" }
  | { type: "txn"; txn?: Txn; presetKind?: "income" | "expense" }
  | { type: "product"; product?: Product }
  | { type: "adjust"; product: Product; mode: "in" | "out" }
  | { type: "employee"; employee?: Employee }
  | { type: "shift"; shift?: Shift }
  | { type: "customer"; customer?: Customer }
  | null;

export function App() {
  const queryClient = useQueryClient();
  const state = useQuery({ queryKey: ["state"], queryFn: () => api.getState({}) });
  const [tab, setTab] = useState<Tab>("home");
  const [sheet, setSheet] = useState<SheetState>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const invalidate = () => queryClient.invalidateQueries({ queryKey: ["state"] });
  const onError = (e: unknown) => setError(e instanceof Error ? e.message : "保存失败，请重试");
  const done = (msg: string) => () => { setSheet(null); setError(""); setNotice(msg); invalidate(); };

  const saveProfile = useMutation({ mutationFn: (a: { shopName: string; shopType: string }) => api.saveProfile(a), onSuccess: done("店名已保存"), onError });
  const saveTxn = useMutation({ mutationFn: (a: Parameters<typeof api.saveTransaction>[0]) => api.saveTransaction(a), onSuccess: done("账目已保存"), onError });
  const delTxn = useMutation({ mutationFn: (id: number) => api.deleteTransaction({ id }), onSuccess: done("账目已删除"), onError });
  const saveProduct = useMutation({ mutationFn: (a: Parameters<typeof api.saveProduct>[0]) => api.saveProduct(a), onSuccess: done("商品已保存"), onError });
  const delProduct = useMutation({ mutationFn: (id: number) => api.deleteProduct({ id }), onSuccess: done("商品已删除"), onError });
  const adjust = useMutation({ mutationFn: (a: Parameters<typeof api.adjustStock>[0]) => api.adjustStock(a), onSuccess: done("库存已更新"), onError });
  const saveEmployee = useMutation({ mutationFn: (a: Parameters<typeof api.saveEmployee>[0]) => api.saveEmployee(a), onSuccess: done("员工已保存"), onError });
  const delEmployee = useMutation({ mutationFn: (id: number) => api.deleteEmployee({ id }), onSuccess: done("员工已删除"), onError });
  const saveShift = useMutation({ mutationFn: (a: Parameters<typeof api.saveShift>[0]) => api.saveShift(a), onSuccess: done("排班已保存"), onError });
  const delShift = useMutation({ mutationFn: (id: number) => api.deleteShift({ id }), onSuccess: done("排班已删除"), onError });
  const setPaid = useMutation({ mutationFn: (a: { id: number; paid: boolean }) => api.setShiftPaid(a), onSuccess: () => { setNotice("工资状态已更新"); invalidate(); }, onError });
  const payEmployee = useMutation({
    mutationFn: (a: Parameters<typeof api.payEmployeeUnpaid>[0]) => api.payEmployeeUnpaid(a),
    onSuccess: (r) => { setNotice(`已结清 ${r.shiftCount} 个班次，共 ${yuan(r.amountCents)}`); invalidate(); },
    onError,
  });
  const saveCustomer = useMutation({ mutationFn: (a: Parameters<typeof api.saveCustomer>[0]) => api.saveCustomer(a), onSuccess: done("熟客档案已保存"), onError });
  const delCustomer = useMutation({ mutationFn: (id: number) => api.deleteCustomer({ id }), onSuccess: done("熟客已删除"), onError });
  const visit = useMutation({
    mutationFn: (customerId: number) => api.recordVisit({ customerId, date: today(), pointsAdd: 1 }),
    onSuccess: () => { setNotice("已记一次到店，积分 +1"); invalidate(); },
    onError,
  });

  const data = state.data;
  const stats = useMemo(() => {
    if (!data) return null;
    const t = today();
    const month = t.slice(0, 7);
    const sum = (list: Txn[], kind: string) => list.filter((x) => x.kind === kind).reduce((s, x) => s + x.amountCents, 0);
    const todayTxns = data.transactions.filter((x) => x.date === t);
    const monthTxns = data.transactions.filter((x) => x.date.startsWith(month));
    const lowStock = data.products.filter((p) => p.stock <= p.threshold);
    const empById = new Map(data.employees.map((e) => [e.id, e]));
    const unpaidShifts = data.shifts.filter((s) => !s.paid && s.date <= t);
    const unpaidWage = unpaidShifts.reduce((s, sh) => s + wageOf(sh, empById.get(sh.employeeId)), 0);
    const upcoming = data.shifts.filter((s) => s.date >= t).sort((a, b) => a.date.localeCompare(b.date) || a.startTime.localeCompare(b.startTime));
    const days = Array.from({ length: 7 }, (_, i) => {
      const d = addDays(t, i - 6);
      const list = data.transactions.filter((x) => x.date === d);
      return { date: d, income: sum(list, "income"), expense: sum(list, "expense") };
    });
    const catMap = new Map<string, number>();
    for (const x of monthTxns.filter((x) => x.kind === "expense")) catMap.set(x.category, (catMap.get(x.category) ?? 0) + x.amountCents);
    const expenseCats = [...catMap.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5);
    const stockValue = data.products.reduce((s, p) => s + p.stock * p.costCents, 0);
    return {
      todayIncome: sum(todayTxns, "income"), todayExpense: sum(todayTxns, "expense"),
      monthIncome: sum(monthTxns, "income"), monthExpense: sum(monthTxns, "expense"),
      lowStock, unpaidWage, unpaidCount: unpaidShifts.length, upcoming, days, expenseCats, stockValue, empById,
    };
  }, [data]);

  if (state.isPending) return <div className="min-h-screen bg-[var(--bg)] p-8 text-center text-[var(--dim)]">开店准备中…</div>;
  if (state.error || !data || !stats) {
    return (
      <div className="min-h-screen bg-[var(--bg)] p-8 text-center">
        <p className="text-[var(--red)]">数据没读出来</p>
        <button type="button" onClick={() => state.refetch()} className="mt-4 rounded-lg bg-[var(--accent)] px-4 py-2 text-[var(--on-accent)]">重试</button>
      </div>
    );
  }

  const tabs: { key: Tab; label: string; badge?: number }[] = [
    { key: "home", label: "总览" },
    { key: "ledger", label: "账本" },
    { key: "stock", label: "库存", badge: stats.lowStock.length },
    { key: "shift", label: "排班", badge: stats.unpaidCount },
    { key: "customer", label: "熟客" },
  ];

  return (
    <div className="min-h-screen bg-[var(--bg)] text-[var(--text)]">
      <SafeAreaTopScrim backgroundColor="var(--bg)" />
      <header className="sticky top-0 z-30 bg-[var(--bg)]/95 pt-safe backdrop-blur">
        <div className="mx-auto max-w-3xl px-4">
          <div className="flex items-center justify-between py-3">
            <button type="button" aria-label="编辑店名" onClick={() => setSheet({ type: "profile" })} className="text-left">
              <span className="font-display text-xl font-bold">{data.shopName || "我的小店"}</span>
              <span className="ml-2 text-sm text-[var(--dim)]">{data.shopType || "点这里填店名"}</span>
            </button>
            <span className="rounded-md border border-[var(--red)] px-2 py-0.5 text-sm font-medium text-[var(--red)]">{fmtDate(today())}</span>
          </div>
          <nav aria-label="经营台分区" className="flex gap-1 pb-2">
            {tabs.map((t) => (
              <button
                key={t.key} type="button" aria-label={`打开${t.label}`} aria-pressed={tab === t.key}
                onClick={() => setTab(t.key)}
                className={`relative flex-1 whitespace-nowrap rounded-full px-1 py-2 text-sm font-medium sm:text-base ${tab === t.key ? "bg-[var(--accent)] text-[var(--on-accent)]" : "bg-[var(--surface)] text-[var(--dim)]"}`}
              >
                {t.label}
                {!!t.badge && <span className="ml-1 rounded-full bg-[var(--red)] px-1.5 text-xs font-bold text-white">{t.badge}</span>}
              </button>
            ))}
          </nav>
        </div>
      </header>

      <main className="mx-auto max-w-3xl px-4 pb-28">
        {notice && (
          <p role="status" className="mb-3 rounded-lg bg-[var(--surface2)] px-3 py-2 text-sm">
            {notice}
            <button type="button" aria-label="关闭提示" onClick={() => setNotice("")} className="float-right px-1 text-[var(--dim)]">✕</button>
          </p>
        )}
        {error && !sheet && <p role="alert" className="mb-3 rounded-lg bg-[var(--surface)] px-3 py-2 text-sm text-[var(--red)]">{error}</p>}

        {tab === "home" && (
          <Home data={data} stats={stats} go={setTab} openSheet={setSheet} />
        )}
        {tab === "ledger" && (
          <Ledger data={data} openSheet={setSheet} onDelete={(id) => delTxn.mutate(id)} deleting={delTxn.isPending} />
        )}
        {tab === "stock" && (
          <Stock data={data} openSheet={setSheet} onDelete={(id) => delProduct.mutate(id)} deleting={delProduct.isPending} />
        )}
        {tab === "shift" && (
          <Shifts
            data={data} stats={stats} openSheet={setSheet}
            onDeleteEmployee={(id) => delEmployee.mutate(id)}
            onDeleteShift={(id) => delShift.mutate(id)}
            onTogglePaid={(id, paid) => setPaid.mutate({ id, paid })}
            onPay={(employeeId) => payEmployee.mutate({ employeeId, date: today(), recordMoney: true })}
            paying={payEmployee.isPending}
          />
        )}
        {tab === "customer" && (
          <Customers data={data} openSheet={setSheet} onDelete={(id) => delCustomer.mutate(id)} onVisit={(id) => visit.mutate(id)} visiting={visit.isPending} />
        )}
      </main>

      {sheet?.type === "profile" && (
        <Sheet title="店铺信息" onClose={() => setSheet(null)}>
          <ProfileForm shopName={data.shopName} shopType={data.shopType} error={error} pending={saveProfile.isPending}
            onSave={(shopName, shopType) => saveProfile.mutate({ shopName, shopType })} />
        </Sheet>
      )}
      {sheet?.type === "txn" && (
        <Sheet title={sheet.txn ? "修改账目" : "记一笔"} onClose={() => setSheet(null)}>
          <TxnForm txn={sheet.txn} presetKind={sheet.presetKind} customers={data.customers} error={error} pending={saveTxn.isPending}
            onSave={(a) => saveTxn.mutate(a)} />
        </Sheet>
      )}
      {sheet?.type === "product" && (
        <Sheet title={sheet.product ? "修改商品" : "新增商品"} onClose={() => setSheet(null)}>
          <ProductForm product={sheet.product} error={error} pending={saveProduct.isPending}
            onSave={(a) => saveProduct.mutate(a)} />
        </Sheet>
      )}
      {sheet?.type === "adjust" && (
        <Sheet title={sheet.mode === "in" ? `补货入库 · ${sheet.product.name}` : `售出出库 · ${sheet.product.name}`} onClose={() => setSheet(null)}>
          <AdjustForm product={sheet.product} mode={sheet.mode} error={error} pending={adjust.isPending}
            onSave={(qty, recordMoney) => adjust.mutate({ productId: sheet.product.id, delta: sheet.mode === "in" ? qty : -qty, date: today(), recordMoney })} />
        </Sheet>
      )}
      {sheet?.type === "employee" && (
        <Sheet title={sheet.employee ? "修改员工" : "新增员工"} onClose={() => setSheet(null)}>
          <EmployeeForm employee={sheet.employee} error={error} pending={saveEmployee.isPending}
            onSave={(a) => saveEmployee.mutate(a)} />
        </Sheet>
      )}
      {sheet?.type === "shift" && (
        <Sheet title={sheet.shift ? "修改排班" : "新增排班"} onClose={() => setSheet(null)}>
          <ShiftForm shift={sheet.shift} employees={data.employees.filter((e) => e.active)} error={error} pending={saveShift.isPending}
            onSave={(a) => saveShift.mutate(a)} />
        </Sheet>
      )}
      {sheet?.type === "customer" && (
        <Sheet title={sheet.customer ? "修改熟客" : "新增熟客"} onClose={() => setSheet(null)}>
          <CustomerForm customer={sheet.customer} error={error} pending={saveCustomer.isPending}
            onSave={(a) => saveCustomer.mutate(a)} />
        </Sheet>
      )}
    </div>
  );
}

type Stats = NonNullable<ReturnType<typeof useStatsShape>>;
function useStatsShape() { return null as null | {
  todayIncome: number; todayExpense: number; monthIncome: number; monthExpense: number;
  lowStock: Product[]; unpaidWage: number; unpaidCount: number; upcoming: Shift[];
  days: { date: string; income: number; expense: number }[];
  expenseCats: [string, number][]; stockValue: number; empById: Map<number, Employee>;
}; }

function SectionTitle({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className="mb-2 mt-6 flex items-center justify-between">
      <h2 className="font-display text-lg font-bold">{children}</h2>
      {action}
    </div>
  );
}

function Home({ data, stats, go, openSheet }: { data: State; stats: Stats; go: (t: Tab) => void; openSheet: (s: SheetState) => void }) {
  const net = stats.todayIncome - stats.todayExpense;
  const monthNet = stats.monthIncome - stats.monthExpense;
  const maxBar = Math.max(1, ...stats.days.flatMap((d) => [d.income, d.expense]));
  const isNew = data.transactions.length === 0 && data.products.length === 0 && data.employees.length === 0 && data.customers.length === 0;
  return (
    <div>
      <section aria-label="今日经营" className="rounded-2xl bg-[var(--accent)] p-5 text-[var(--on-accent)]">
        <p className="text-sm opacity-80">今日净额（收入 − 支出）</p>
        <p className="num mt-1 text-4xl font-bold">{yuan(net)}</p>
        <div className="mt-4 grid grid-cols-3 gap-3 border-t border-dashed border-current/30 pt-3 text-sm">
          <div><p className="opacity-80">今日收入</p><p className="num mt-0.5 text-base font-semibold">{yuanShort(stats.todayIncome)}</p></div>
          <div><p className="opacity-80">今日支出</p><p className="num mt-0.5 text-base font-semibold">{yuanShort(stats.todayExpense)}</p></div>
          <div><p className="opacity-80">本月净额</p><p className="num mt-0.5 text-base font-semibold">{yuanShort(monthNet)}</p></div>
        </div>
        <div className="mt-4 flex gap-2">
          <button type="button" aria-label="记一笔收入" onClick={() => openSheet({ type: "txn", presetKind: "income" })}
            className="flex-1 rounded-xl bg-[var(--on-accent)] py-2.5 font-semibold text-[var(--accent)]">＋ 记收入</button>
          <button type="button" aria-label="记一笔支出" onClick={() => openSheet({ type: "txn", presetKind: "expense" })}
            className="flex-1 rounded-xl border border-current py-2.5 font-semibold">－ 记支出</button>
        </div>
      </section>

      {isNew && (
        <div className="mt-4 rounded-2xl bg-[var(--surface)] p-5">
          <h2 className="font-display text-lg font-bold">开张三步</h2>
          <ol className="mt-2 list-decimal space-y-1 pl-5 text-[var(--dim)]">
            <li>点左上角填店名</li>
            <li>到「库存」把常卖的货录进来，设好预警线</li>
            <li>每天打烊记一笔收入，补货、排班、熟客都在各自页签</li>
          </ol>
        </div>
      )}

      {(stats.lowStock.length > 0 || stats.unpaidCount > 0) && (
        <>
          <SectionTitle>待办提醒</SectionTitle>
          <div className="space-y-2">
            {stats.lowStock.length > 0 && (
              <button type="button" aria-label="查看低库存商品" onClick={() => go("stock")} className="w-full rounded-2xl bg-[var(--surface)] p-4 text-left">
                <span className="font-semibold text-[var(--red)]">{stats.lowStock.length} 样货快断了</span>
                <span className="mt-1 block text-sm text-[var(--dim)]">
                  {stats.lowStock.slice(0, 4).map((p) => `${p.name} 剩 ${p.stock}${p.unit}`).join(" · ")}
                  {stats.lowStock.length > 4 ? " …" : ""}
                </span>
              </button>
            )}
            {stats.unpaidCount > 0 && (
              <button type="button" aria-label="查看未发工资" onClick={() => go("shift")} className="w-full rounded-2xl bg-[var(--surface)] p-4 text-left">
                <span className="font-semibold text-[var(--amber)]">未发工资 {yuan(stats.unpaidWage)}</span>
                <span className="mt-1 block text-sm text-[var(--dim)]">共 {stats.unpaidCount} 个已上完的班次还没结，去排班页一键结清</span>
              </button>
            )}
          </div>
        </>
      )}

      <SectionTitle>近 7 天收支</SectionTitle>
      <div className="rounded-2xl bg-[var(--surface)] p-4">
        <div className="flex h-32 items-end gap-2" role="img" aria-label={`近7天收入合计 ${yuan(stats.days.reduce((s, d) => s + d.income, 0))}，支出合计 ${yuan(stats.days.reduce((s, d) => s + d.expense, 0))}`}>
          {stats.days.map((d) => (
            <div key={d.date} className="flex flex-1 flex-col items-center gap-1">
              <div className="flex h-24 w-full items-end justify-center gap-0.5">
                <div className="w-2.5 rounded-t bg-[var(--green)]" style={{ height: `${Math.max(2, (d.income / maxBar) * 100)}%` }} />
                <div className="w-2.5 rounded-t bg-[var(--red)] opacity-70" style={{ height: `${Math.max(2, (d.expense / maxBar) * 100)}%` }} />
              </div>
              <span className="text-xs text-[var(--dim)]">{d.date === today() ? "今天" : `${Number(d.date.slice(8))}日`}</span>
            </div>
          ))}
        </div>
        <p className="mt-2 text-xs text-[var(--dim)]"><span className="text-[var(--green)]">■</span> 收入　<span className="text-[var(--red)]">■</span> 支出</p>
        {stats.expenseCats.length > 0 && (
          <div className="mt-3 border-t border-dashed border-[var(--border)] pt-3">
            <p className="text-sm font-medium">本月支出大头</p>
            <ul className="mt-1 space-y-1 text-sm text-[var(--dim)]">
              {stats.expenseCats.map(([cat, amt]) => (
                <li key={cat} className="flex justify-between"><span>{cat}</span><span className="num">{yuan(amt)}</span></li>
              ))}
            </ul>
          </div>
        )}
      </div>

      <div className="mt-4 grid grid-cols-2 gap-3">
        <button type="button" aria-label="查看库存总值" onClick={() => go("stock")} className="rounded-2xl bg-[var(--surface)] p-4 text-left">
          <p className="text-sm text-[var(--dim)]">库存总值（按进价）</p>
          <p className="num mt-1 text-xl font-bold">{yuanShort(stats.stockValue)}</p>
          <p className="text-sm text-[var(--dim)]">{data.products.length} 种商品</p>
        </button>
        <button type="button" aria-label="查看熟客" onClick={() => go("customer")} className="rounded-2xl bg-[var(--surface)] p-4 text-left">
          <p className="text-sm text-[var(--dim)]">熟客档案</p>
          <p className="num mt-1 text-xl font-bold">{data.customers.length} 位</p>
          <p className="text-sm text-[var(--dim)]">储值余额 {yuanShort(data.customers.reduce((s, c) => s + c.balanceCents, 0))}</p>
        </button>
      </div>

      <SectionTitle action={<button type="button" aria-label="去排班" onClick={() => go("shift")} className="text-sm text-[var(--dim)]">全部排班 →</button>}>
        接下来的班
      </SectionTitle>
      {stats.upcoming.length === 0 ? (
        <Empty text="还没有排班" action={<button type="button" aria-label="新增排班" onClick={() => go("shift")} className="rounded-lg bg-[var(--accent)] px-4 py-2 font-medium text-[var(--on-accent)]">去排班</button>} />
      ) : (
        <ul className="divide-y divide-dashed divide-[var(--border)] rounded-2xl bg-[var(--surface)] px-4">
          {stats.upcoming.slice(0, 5).map((s) => (
            <li key={s.id} className="flex items-center justify-between py-3">
              <span><span className="font-medium">{stats.empById.get(s.employeeId)?.name ?? "已删除员工"}</span>
                <span className="ml-2 text-sm text-[var(--dim)]">{s.date === today() ? "今天" : fmtDate(s.date)}</span></span>
              <span className="num text-sm">{s.startTime}–{s.endTime}</span>
            </li>
          ))}
        </ul>
      )}

      <SectionTitle action={<button type="button" aria-label="去账本" onClick={() => go("ledger")} className="text-sm text-[var(--dim)]">全部账目 →</button>}>
        最近账目
      </SectionTitle>
      {data.transactions.length === 0 ? (
        <Empty text="还没记过账，点上面「记收入」开始" />
      ) : (
        <ul className="divide-y divide-dashed divide-[var(--border)] rounded-2xl bg-[var(--surface)] px-4">
          {data.transactions.slice(0, 6).map((t) => <TxnRow key={t.id} txn={t} />)}
        </ul>
      )}
    </div>
  );
}

function TxnRow({ txn, customerName }: { txn: Txn; customerName?: string }) {
  return (
    <li className="flex items-center justify-between gap-3 py-3">
      <div className="min-w-0">
        <p className="truncate font-medium">{txn.category}{txn.note ? <span className="ml-2 text-sm font-normal text-[var(--dim)]">{txn.note}</span> : null}</p>
        <p className="text-xs text-[var(--dim)]">{fmtDate(txn.date)} · {txn.payment}{customerName ? ` · ${customerName}` : ""}</p>
      </div>
      <span className={`num shrink-0 font-semibold ${txn.kind === "income" ? "text-[var(--green)]" : "text-[var(--red)]"}`}>
        {txn.kind === "income" ? "+" : "−"}{yuan(txn.amountCents)}
      </span>
    </li>
  );
}

function Ledger({ data, openSheet, onDelete, deleting }: { data: State; openSheet: (s: SheetState) => void; onDelete: (id: number) => void; deleting: boolean }) {
  const [kind, setKind] = useState<"all" | "income" | "expense">("all");
  const [month, setMonth] = useState(today().slice(0, 7));
  const [query, setQuery] = useState("");
  const custName = new Map(data.customers.map((c) => [c.id, c.name]));
  const list = data.transactions.filter((t) =>
    (kind === "all" || t.kind === kind) &&
    (month === "all" || t.date.startsWith(month)) &&
    (!query || `${t.category}${t.note}${t.payment}`.includes(query)));
  const income = list.filter((t) => t.kind === "income").reduce((s, t) => s + t.amountCents, 0);
  const expense = list.filter((t) => t.kind === "expense").reduce((s, t) => s + t.amountCents, 0);
  const months = [...new Set(data.transactions.map((t) => t.date.slice(0, 7)))].sort().reverse();
  if (!months.includes(today().slice(0, 7))) months.unshift(today().slice(0, 7));

  return (
    <div>
      <div className="flex gap-2">
        <button type="button" aria-label="记一笔收入" onClick={() => openSheet({ type: "txn", presetKind: "income" })} className="flex-1 rounded-xl bg-[var(--accent)] py-2.5 font-semibold text-[var(--on-accent)]">＋ 记收入</button>
        <button type="button" aria-label="记一笔支出" onClick={() => openSheet({ type: "txn", presetKind: "expense" })} className="flex-1 rounded-xl bg-[var(--surface)] py-2.5 font-semibold text-[var(--red)]">－ 记支出</button>
      </div>
      <div className="mt-4 grid grid-cols-3 gap-2 text-center">
        <div className="rounded-xl bg-[var(--surface)] p-3"><p className="text-xs text-[var(--dim)]">收入</p><p className="num font-bold text-[var(--green)]">{yuanShort(income)}</p></div>
        <div className="rounded-xl bg-[var(--surface)] p-3"><p className="text-xs text-[var(--dim)]">支出</p><p className="num font-bold text-[var(--red)]">{yuanShort(expense)}</p></div>
        <div className="rounded-xl bg-[var(--surface)] p-3"><p className="text-xs text-[var(--dim)]">净额</p><p className="num font-bold">{yuanShort(income - expense)}</p></div>
      </div>
      <div className="mt-4 flex flex-wrap items-center gap-2">
        {([["all", "全部"], ["income", "收入"], ["expense", "支出"]] as const).map(([k, label]) => (
          <button key={k} type="button" aria-label={`只看${label}`} aria-pressed={kind === k} onClick={() => setKind(k)}
            className={`rounded-full px-3.5 py-1.5 text-sm font-medium ${kind === k ? "bg-[var(--accent)] text-[var(--on-accent)]" : "bg-[var(--surface)] text-[var(--dim)]"}`}>{label}</button>
        ))}
        <select aria-label="选择月份" value={month} onChange={(e) => setMonth(e.target.value)} className="rounded-full border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-sm">
          <option value="all">全部月份</option>
          {months.map((m) => <option key={m} value={m}>{m.slice(0, 4)}年{Number(m.slice(5))}月</option>)}
        </select>
        <input aria-label="搜索账目" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="搜分类/备注" className="min-w-28 flex-1 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-sm outline-none" />
      </div>
      <div className="mt-4">
        {list.length === 0 ? <Empty text="这个范围里没有账目" /> : (
          <ul className="divide-y divide-dashed divide-[var(--border)] rounded-2xl bg-[var(--surface)] px-4">
            {list.map((t) => (
              <li key={t.id} className="py-1">
                <TxnRow txn={t} customerName={t.customerId ? custName.get(t.customerId) : undefined} />
                <div className="-mt-1 flex justify-end gap-1 pb-1">
                  <button type="button" aria-label={`修改账目 ${t.category}`} onClick={() => openSheet({ type: "txn", txn: t })} className="rounded-lg px-3 py-1.5 text-sm text-[var(--dim)]">修改</button>
                  <ConfirmDelete label={`删除账目 ${t.category}`} pending={deleting} onConfirm={() => onDelete(t.id)} />
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

function Stock({ data, openSheet, onDelete, deleting }: { data: State; openSheet: (s: SheetState) => void; onDelete: (id: number) => void; deleting: boolean }) {
  const [query, setQuery] = useState("");
  const [lowOnly, setLowOnly] = useState(false);
  const low = data.products.filter((p) => p.stock <= p.threshold);
  const list = data.products.filter((p) =>
    (!lowOnly || p.stock <= p.threshold) &&
    (!query || `${p.name}${p.category}${p.supplier}`.includes(query)));
  return (
    <div>
      <button type="button" aria-label="新增商品" onClick={() => openSheet({ type: "product" })} className="w-full rounded-xl bg-[var(--accent)] py-2.5 font-semibold text-[var(--on-accent)]">＋ 新增商品</button>

      {low.length > 0 && (
        <>
          <SectionTitle>补货清单</SectionTitle>
          <ul className="space-y-2">
            {low.map((p) => {
              const suggest = Math.max(p.threshold * 2 - p.stock, 1);
              return (
                <li key={p.id} className="flex items-center justify-between gap-3 rounded-2xl bg-[var(--surface)] p-4">
                  <div className="min-w-0">
                    <p className="truncate font-medium">{p.name} <span className="text-sm text-[var(--red)]">剩 {p.stock}{p.unit}</span></p>
                    <p className="text-sm text-[var(--dim)]">建议补 {suggest}{p.unit}{p.costCents > 0 ? `，约 ${yuan(p.costCents * suggest)}` : ""}{p.supplier ? ` · ${p.supplier}` : ""}</p>
                  </div>
                  <button type="button" aria-label={`给${p.name}补货`} onClick={() => openSheet({ type: "adjust", product: p, mode: "in" })}
                    className="shrink-0 rounded-lg bg-[var(--red)] px-3.5 py-2 text-sm font-semibold text-white">补货</button>
                </li>
              );
            })}
          </ul>
        </>
      )}

      <SectionTitle>全部库存</SectionTitle>
      <div className="mb-3 flex items-center gap-2">
        <input aria-label="搜索商品" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="搜商品/分类/供应商" className="min-w-0 flex-1 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3.5 py-2 text-sm outline-none" />
        <button type="button" aria-label="只看低库存" aria-pressed={lowOnly} onClick={() => setLowOnly(!lowOnly)}
          className={`shrink-0 rounded-full px-3.5 py-2 text-sm font-medium ${lowOnly ? "bg-[var(--red)] text-white" : "bg-[var(--surface)] text-[var(--dim)]"}`}>只看快断货</button>
      </div>
      {list.length === 0 ? (
        <Empty text={data.products.length === 0 ? "还没录商品，把常卖的货加进来，库存低于预警线会自动提醒补货" : "没有符合的商品"} />
      ) : (
        <ul className="space-y-2">
          {list.map((p) => {
            const margin = p.priceCents > 0 ? Math.round(((p.priceCents - p.costCents) / p.priceCents) * 100) : null;
            return (
              <li key={p.id} className="rounded-2xl bg-[var(--surface)] p-4">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="truncate font-semibold">{p.name}{p.category && <span className="ml-2 text-sm font-normal text-[var(--dim)]">{p.category}</span>}</p>
                    <p className="num mt-0.5 text-sm text-[var(--dim)]">
                      进价 {yuanShort(p.costCents)} · 售价 {yuanShort(p.priceCents)}{margin !== null ? ` · 毛利 ${margin}%` : ""}
                    </p>
                    {(p.supplier || p.note) && <p className="mt-0.5 truncate text-sm text-[var(--dim)]">{[p.supplier, p.note].filter(Boolean).join(" · ")}</p>}
                  </div>
                  <div className="shrink-0 text-right">
                    <p className={`num text-2xl font-bold ${p.stock <= p.threshold ? "text-[var(--red)]" : ""}`}>{p.stock}<span className="text-sm font-normal text-[var(--dim)]"> {p.unit}</span></p>
                    <p className="text-xs text-[var(--dim)]">预警线 {p.threshold}</p>
                  </div>
                </div>
                <div className="mt-3 flex flex-wrap gap-1.5 border-t border-dashed border-[var(--border)] pt-2.5">
                  <button type="button" aria-label={`${p.name}补货入库`} onClick={() => openSheet({ type: "adjust", product: p, mode: "in" })} className="rounded-lg bg-[var(--surface2)] px-3 py-1.5 text-sm font-medium">＋ 入库</button>
                  <button type="button" aria-label={`${p.name}售出出库`} onClick={() => openSheet({ type: "adjust", product: p, mode: "out" })} className="rounded-lg bg-[var(--surface2)] px-3 py-1.5 text-sm font-medium">－ 出库</button>
                  <span className="flex-1" />
                  <button type="button" aria-label={`修改商品 ${p.name}`} onClick={() => openSheet({ type: "product", product: p })} className="rounded-lg px-3 py-1.5 text-sm text-[var(--dim)]">修改</button>
                  <ConfirmDelete label={`删除商品 ${p.name}`} pending={deleting} onConfirm={() => onDelete(p.id)} />
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

function Shifts({ data, stats, openSheet, onDeleteEmployee, onDeleteShift, onTogglePaid, onPay, paying }: {
  data: State; stats: Stats; openSheet: (s: SheetState) => void;
  onDeleteEmployee: (id: number) => void; onDeleteShift: (id: number) => void;
  onTogglePaid: (id: number, paid: boolean) => void; onPay: (employeeId: number) => void; paying: boolean;
}) {
  const t = today();
  const [showPast, setShowPast] = useState(false);
  const unpaidByEmp = new Map<number, { cents: number; count: number; minutes: number }>();
  for (const s of data.shifts) {
    if (s.paid || s.date > t) continue;
    const cur = unpaidByEmp.get(s.employeeId) ?? { cents: 0, count: 0, minutes: 0 };
    cur.cents += wageOf(s, stats.empById.get(s.employeeId));
    cur.count += 1; cur.minutes += s.minutes;
    unpaidByEmp.set(s.employeeId, cur);
  }
  const monthMinutes = new Map<number, number>();
  for (const s of data.shifts) {
    if (!s.date.startsWith(t.slice(0, 7))) continue;
    monthMinutes.set(s.employeeId, (monthMinutes.get(s.employeeId) ?? 0) + s.minutes);
  }
  const upcoming = data.shifts.filter((s) => s.date >= t).sort((a, b) => a.date.localeCompare(b.date) || a.startTime.localeCompare(b.startTime));
  const past = data.shifts.filter((s) => s.date < t);

  const shiftRow = (s: Shift) => {
    const emp = stats.empById.get(s.employeeId);
    return (
      <li key={s.id} className="py-3">
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="truncate font-medium">{emp?.name ?? "已删除员工"}<span className="ml-2 text-sm font-normal text-[var(--dim)]">{s.date === t ? "今天" : fmtDate(s.date)}</span></p>
            <p className="num text-sm text-[var(--dim)]">{s.startTime}–{s.endTime} · {hoursLabel(s.minutes)} · 应得 {yuan(wageOf(s, emp))}{s.note ? ` · ${s.note}` : ""}</p>
          </div>
          <button type="button" aria-label={`${emp?.name ?? ""}${s.date}班次${s.paid ? "改回未发" : "标记已发工资"}`}
            onClick={() => onTogglePaid(s.id, !s.paid)}
            className={`shrink-0 rounded-full px-3 py-1.5 text-sm font-medium ${s.paid ? "bg-[var(--surface2)] text-[var(--dim)]" : "bg-[var(--amber)] text-white"}`}>
            {s.paid ? "已发 ✓" : "未发"}
          </button>
        </div>
        <div className="flex justify-end gap-1">
          <button type="button" aria-label={`修改${emp?.name ?? ""}${s.date}排班`} onClick={() => openSheet({ type: "shift", shift: s })} className="rounded-lg px-3 py-1 text-sm text-[var(--dim)]">修改</button>
          <ConfirmDelete label={`删除${emp?.name ?? ""}${s.date}排班`} onConfirm={() => onDeleteShift(s.id)} />
        </div>
      </li>
    );
  };

  return (
    <div>
      <div className="flex gap-2">
        <button type="button" aria-label="新增排班" onClick={() => openSheet({ type: "shift" })} disabled={data.employees.filter((e) => e.active).length === 0}
          className="flex-1 rounded-xl bg-[var(--accent)] py-2.5 font-semibold text-[var(--on-accent)] disabled:opacity-40">＋ 新增排班</button>
        <button type="button" aria-label="新增员工" onClick={() => openSheet({ type: "employee" })} className="flex-1 rounded-xl bg-[var(--surface)] py-2.5 font-semibold">＋ 新增员工</button>
      </div>

      <SectionTitle>员工与工资</SectionTitle>
      {data.employees.length === 0 ? (
        <Empty text="先加员工（填时薪），再排班，工资会自动算" />
      ) : (
        <ul className="space-y-2">
          {data.employees.map((e) => {
            const unpaid = unpaidByEmp.get(e.id);
            return (
              <li key={e.id} className={`rounded-2xl bg-[var(--surface)] p-4 ${e.active ? "" : "opacity-55"}`}>
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="truncate font-semibold">{e.name}{e.role && <span className="ml-2 text-sm font-normal text-[var(--dim)]">{e.role}</span>}{!e.active && <span className="ml-2 text-sm text-[var(--dim)]">已离职</span>}</p>
                    <p className="num mt-0.5 text-sm text-[var(--dim)]">时薪 {yuanShort(e.hourlyCents)} · 本月已排 {hoursLabel(monthMinutes.get(e.id) ?? 0)}{e.phone ? ` · ${e.phone}` : ""}</p>
                  </div>
                  {unpaid && unpaid.cents > 0 ? (
                    <div className="shrink-0 text-right">
                      <p className="num font-bold text-[var(--amber)]">待发 {yuan(unpaid.cents)}</p>
                      <p className="text-xs text-[var(--dim)]">{unpaid.count} 个班次 · {hoursLabel(unpaid.minutes)}</p>
                    </div>
                  ) : (
                    <p className="shrink-0 text-sm text-[var(--dim)]">工资已结清</p>
                  )}
                </div>
                <div className="mt-3 flex flex-wrap gap-1.5 border-t border-dashed border-[var(--border)] pt-2.5">
                  {unpaid && unpaid.count > 0 && (
                    <button type="button" aria-label={`结清${e.name}工资并记支出`} disabled={paying} onClick={() => onPay(e.id)}
                      className="rounded-lg bg-[var(--amber)] px-3 py-1.5 text-sm font-semibold text-white disabled:opacity-50">结清工资（记支出）</button>
                  )}
                  {e.phone && <a href={`tel:${e.phone}`} aria-label={`打电话给${e.name}`} className="rounded-lg bg-[var(--surface2)] px-3 py-1.5 text-sm font-medium">打电话</a>}
                  <span className="flex-1" />
                  <button type="button" aria-label={`修改员工 ${e.name}`} onClick={() => openSheet({ type: "employee", employee: e })} className="rounded-lg px-3 py-1.5 text-sm text-[var(--dim)]">修改</button>
                  <ConfirmDelete label={`删除员工 ${e.name}`} onConfirm={() => onDeleteEmployee(e.id)} />
                </div>
              </li>
            );
          })}
        </ul>
      )}

      <SectionTitle>接下来的班</SectionTitle>
      {upcoming.length === 0 ? <Empty text="接下来没有排班" /> : (
        <ul className="divide-y divide-dashed divide-[var(--border)] rounded-2xl bg-[var(--surface)] px-4">{upcoming.map(shiftRow)}</ul>
      )}

      {past.length > 0 && (
        <>
          <SectionTitle action={
            <button type="button" aria-label={showPast ? "收起过往班次" : "展开过往班次"} onClick={() => setShowPast(!showPast)} className="text-sm text-[var(--dim)]">
              {showPast ? "收起" : `展开 ${past.length} 条`}
            </button>
          }>过往班次</SectionTitle>
          {showPast && <ul className="divide-y divide-dashed divide-[var(--border)] rounded-2xl bg-[var(--surface)] px-4">{past.slice(0, 60).map(shiftRow)}</ul>}
        </>
      )}
    </div>
  );
}

function Customers({ data, openSheet, onDelete, onVisit, visiting }: {
  data: State; openSheet: (s: SheetState) => void; onDelete: (id: number) => void;
  onVisit: (id: number) => void; visiting: boolean;
}) {
  const [query, setQuery] = useState("");
  const list = data.customers.filter((c) => !query || `${c.name}${c.phone}${c.preference}`.includes(query));
  const dormantCutoff = addDays(today(), -30);
  return (
    <div>
      <button type="button" aria-label="新增熟客" onClick={() => openSheet({ type: "customer" })} className="w-full rounded-xl bg-[var(--accent)] py-2.5 font-semibold text-[var(--on-accent)]">＋ 新增熟客</button>
      <input aria-label="搜索熟客" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="搜称呼/电话/喜好"
        className="mt-3 w-full rounded-full border border-[var(--border)] bg-[var(--surface)] px-3.5 py-2 text-sm outline-none" />
      <div className="mt-4">
        {list.length === 0 ? (
          <Empty text={data.customers.length === 0 ? "把常来的客人记下来：喜好、积分、储值，下次一开口就对味" : "没有符合的熟客"} />
        ) : (
          <ul className="space-y-2">
            {list.map((c) => {
              const dormant = c.visits > 0 && (!c.lastVisit || c.lastVisit < dormantCutoff);
              return (
                <li key={c.id} className="rounded-2xl bg-[var(--surface)] p-4">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="truncate font-semibold">{c.name}
                        {dormant && <span className="ml-2 rounded-md bg-[var(--surface2)] px-1.5 py-0.5 text-xs font-medium text-[var(--amber)]">好久没来</span>}
                      </p>
                      {c.preference && <p className="mt-0.5 text-sm text-[var(--dim)]">喜好：{c.preference}</p>}
                      {c.note && <p className="mt-0.5 text-sm text-[var(--dim)]">{c.note}</p>}
                      <p className="num mt-1 text-sm text-[var(--dim)]">
                        到店 {c.visits} 次 · 积分 {c.points} · 储值 {yuanShort(c.balanceCents)}
                        {c.lastVisit ? ` · 最近 ${fmtDate(c.lastVisit)}` : ""}
                      </p>
                    </div>
                    <button type="button" aria-label={`记录${c.name}到店`} disabled={visiting} onClick={() => onVisit(c.id)}
                      className="shrink-0 rounded-lg bg-[var(--accent)] px-3.5 py-2 text-sm font-semibold text-[var(--on-accent)] disabled:opacity-50">到店 +1</button>
                  </div>
                  <div className="mt-3 flex flex-wrap gap-1.5 border-t border-dashed border-[var(--border)] pt-2.5">
                    {c.phone && <a href={`tel:${c.phone}`} aria-label={`打电话给${c.name}`} className="rounded-lg bg-[var(--surface2)] px-3 py-1.5 text-sm font-medium">{c.phone}</a>}
                    <span className="flex-1" />
                    <button type="button" aria-label={`修改熟客 ${c.name}`} onClick={() => openSheet({ type: "customer", customer: c })} className="rounded-lg px-3 py-1.5 text-sm text-[var(--dim)]">修改</button>
                    <ConfirmDelete label={`删除熟客 ${c.name}`} onConfirm={() => onDelete(c.id)} />
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}

function FormShell({ error, pending, submitLabel, onSubmit, children }: {
  error: string; pending: boolean; submitLabel: string;
  onSubmit: (e: FormEvent) => void; children: ReactNode;
}) {
  return (
    <form onSubmit={onSubmit} className="space-y-3">
      {children}
      {error && <p role="alert" className="text-sm text-[var(--red)]">{error}</p>}
      <button type="submit" aria-label={submitLabel} disabled={pending}
        className="w-full rounded-xl bg-[var(--accent)] py-3 font-semibold text-[var(--on-accent)] disabled:opacity-50">
        {pending ? "保存中…" : submitLabel}
      </button>
    </form>
  );
}

function ProfileForm({ shopName, shopType, error, pending, onSave }: {
  shopName: string; shopType: string; error: string; pending: boolean;
  onSave: (name: string, type: string) => void;
}) {
  const [name, setName] = useState(shopName);
  const [type, setType] = useState(shopType);
  return (
    <FormShell error={error} pending={pending} submitLabel="保存店名" onSubmit={(e) => { e.preventDefault(); onSave(name.trim(), type.trim()); }}>
      <Field label="店名"><input {...FIELDS.saveProfile.shopName} aria-label="店名" value={name} onChange={(e) => setName(e.target.value)} placeholder="如：巷口便利店" className={inputCls} /></Field>
      <Field label="经营类型"><input {...FIELDS.saveProfile.shopType} aria-label="经营类型" value={type} onChange={(e) => setType(e.target.value)} placeholder="如：便利店 / 奶茶 / 面馆 / 花店" className={inputCls} /></Field>
    </FormShell>
  );
}

function TxnForm({ txn, presetKind, customers, error, pending, onSave }: {
  txn?: Txn; presetKind?: "income" | "expense"; customers: Customer[]; error: string; pending: boolean;
  onSave: (a: Parameters<typeof api.saveTransaction>[0]) => void;
}) {
  const [kind, setKind] = useState<"income" | "expense">(txn?.kind ?? presetKind ?? "income");
  const [category, setCategory] = useState(txn?.category ?? "");
  const [amount, setAmount] = useState(txn ? centsToInput(txn.amountCents) : "");
  const [date, setDate] = useState(txn?.date ?? today());
  const [payment, setPayment] = useState(txn?.payment ?? "微信");
  const [note, setNote] = useState(txn?.note ?? "");
  const [customerId, setCustomerId] = useState<string>(txn?.customerId ? String(txn.customerId) : "");
  const [localError, setLocalError] = useState("");
  const cats = kind === "income" ? INCOME_CATS : EXPENSE_CATS;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const cents = parseYuan(amount);
    if (!category.trim()) { setLocalError("请填分类"); return; }
    if (cents === null || cents <= 0) { setLocalError("金额要大于 0"); return; }
    onSave({
      ...(txn ? { id: txn.id } : {}), kind, category: category.trim(), amountCents: cents, date,
      payment, note: note.trim(), customerId: customerId ? Number(customerId) : null,
    });
  };
  return (
    <FormShell error={localError || error} pending={pending} submitLabel="保存账目" onSubmit={submit}>
      <div className="grid grid-cols-2 gap-2" role="group" aria-label="收支类型">
        {(["income", "expense"] as const).map((k) => (
          <button key={k} type="button" aria-label={k === "income" ? "收入" : "支出"} aria-pressed={kind === k}
            onClick={() => { setKind(k); if (!txn) setCategory(""); }}
            className={`rounded-xl py-2.5 font-semibold ${kind === k ? (k === "income" ? "bg-[var(--green)] text-white" : "bg-[var(--red)] text-white") : "bg-[var(--surface2)] text-[var(--dim)]"}`}>
            {k === "income" ? "收入" : "支出"}
          </button>
        ))}
      </div>
      <Field label="金额（元）">
        <input aria-label="金额（元）" value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" placeholder="0.00" className={`${inputCls} num text-xl font-semibold`} />
      </Field>
      <div>
        <span className={labelCls}>分类</span>
        <div className="flex flex-wrap gap-1.5">
          {cats.map((c) => (
            <button key={c} type="button" aria-label={`分类 ${c}`} aria-pressed={category === c} onClick={() => setCategory(c)}
              className={`rounded-full px-3 py-1.5 text-sm ${category === c ? "bg-[var(--accent)] text-[var(--on-accent)]" : "bg-[var(--surface2)] text-[var(--dim)]"}`}>{c}</button>
          ))}
        </div>
        <input {...FIELDS.saveTransaction.category} aria-label="自定义分类" value={category} onChange={(e) => setCategory(e.target.value)} placeholder="或自己写分类" className={`${inputCls} mt-2`} />
      </div>
      <div className="grid grid-cols-2 gap-3">
        <Field label="日期"><input aria-label="日期" type="date" value={date} onChange={(e) => setDate(e.target.value)} className={inputCls} /></Field>
        <Field label="收付方式">
          <select aria-label="收付方式" value={payment} onChange={(e) => setPayment(e.target.value)} className={inputCls}>
            {PAYMENTS.map((p) => <option key={p} value={p}>{p}</option>)}
          </select>
        </Field>
      </div>
      {customers.length > 0 && (
        <Field label="关联熟客（可选）">
          <select aria-label="关联熟客" value={customerId} onChange={(e) => setCustomerId(e.target.value)} className={inputCls}>
            <option value="">不关联</option>
            {customers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </Field>
      )}
      <Field label="备注"><input {...FIELDS.saveTransaction.note} aria-label="备注" value={note} onChange={(e) => setNote(e.target.value)} placeholder="如：午市套餐 / 补了牛奶" className={inputCls} /></Field>
    </FormShell>
  );
}

function ProductForm({ product, error, pending, onSave }: {
  product?: Product; error: string; pending: boolean;
  onSave: (a: Parameters<typeof api.saveProduct>[0]) => void;
}) {
  const [name, setName] = useState(product?.name ?? "");
  const [category, setCategory] = useState(product?.category ?? "");
  const [stock, setStock] = useState(product ? String(product.stock) : "");
  const [unit, setUnit] = useState(product?.unit ?? "件");
  const [cost, setCost] = useState(product ? centsToInput(product.costCents) : "");
  const [price, setPrice] = useState(product ? centsToInput(product.priceCents) : "");
  const [threshold, setThreshold] = useState(product ? String(product.threshold) : "5");
  const [supplier, setSupplier] = useState(product?.supplier ?? "");
  const [note, setNote] = useState(product?.note ?? "");
  const [localError, setLocalError] = useState("");
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) { setLocalError("请填商品名"); return; }
    const costCents = cost === "" ? 0 : parseYuan(cost);
    const priceCents = price === "" ? 0 : parseYuan(price);
    if (costCents === null || priceCents === null) { setLocalError("进价/售价要填数字"); return; }
    onSave({
      ...(product ? { id: product.id } : {}), name: name.trim(), category: category.trim(),
      stock: Math.max(0, Math.floor(Number(stock) || 0)), unit: unit.trim() || "件",
      costCents, priceCents, threshold: Math.max(0, Math.floor(Number(threshold) || 0)),
      supplier: supplier.trim(), note: note.trim(),
    });
  };
  return (
    <FormShell error={localError || error} pending={pending} submitLabel="保存商品" onSubmit={submit}>
      <Field label="商品名"><input {...FIELDS.saveProduct.name} aria-label="商品名" value={name} onChange={(e) => setName(e.target.value)} placeholder="如：鲜牛奶 950ml" className={inputCls} /></Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="分类"><input {...FIELDS.saveProduct.category} aria-label="商品分类" value={category} onChange={(e) => setCategory(e.target.value)} placeholder="如：乳品" className={inputCls} /></Field>
        <Field label="供应商"><input {...FIELDS.saveProduct.supplier} aria-label="供应商" value={supplier} onChange={(e) => setSupplier(e.target.value)} placeholder="如：城东批发" className={inputCls} /></Field>
      </div>
      <div className="grid grid-cols-3 gap-3">
        <Field label="当前库存"><input aria-label="当前库存" value={stock} onChange={(e) => setStock(e.target.value)} inputMode="numeric" placeholder="0" className={`${inputCls} num`} /></Field>
        <Field label="单位"><input {...FIELDS.saveProduct.unit} aria-label="单位" value={unit} onChange={(e) => setUnit(e.target.value)} placeholder="件/瓶/箱" className={inputCls} /></Field>
        <Field label="预警线"><input aria-label="预警线" value={threshold} onChange={(e) => setThreshold(e.target.value)} inputMode="numeric" className={`${inputCls} num`} /></Field>
      </div>
      <p className="-mt-1 text-xs text-[var(--dim)]">库存小于等于预警线时，会出现在补货清单里。</p>
      <div className="grid grid-cols-2 gap-3">
        <Field label="进价（元）"><input aria-label="进价（元）" value={cost} onChange={(e) => setCost(e.target.value)} inputMode="decimal" placeholder="0.00" className={`${inputCls} num`} /></Field>
        <Field label="售价（元）"><input aria-label="售价（元）" value={price} onChange={(e) => setPrice(e.target.value)} inputMode="decimal" placeholder="0.00" className={`${inputCls} num`} /></Field>
      </div>
      <Field label="备注"><input {...FIELDS.saveProduct.note} aria-label="商品备注" value={note} onChange={(e) => setNote(e.target.value)} placeholder="如：冷藏柜第二层" className={inputCls} /></Field>
    </FormShell>
  );
}

function AdjustForm({ product, mode, error, pending, onSave }: {
  product: Product; mode: "in" | "out"; error: string; pending: boolean;
  onSave: (qty: number, recordMoney: boolean) => void;
}) {
  const suggest = mode === "in" ? Math.max(product.threshold * 2 - product.stock, 1) : 1;
  const [qty, setQty] = useState(String(suggest));
  const [recordMoney, setRecordMoney] = useState(true);
  const [localError, setLocalError] = useState("");
  const n = Math.floor(Number(qty) || 0);
  const unitPrice = mode === "in" ? product.costCents : product.priceCents;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (n <= 0) { setLocalError("数量要大于 0"); return; }
    if (mode === "out" && n > product.stock) { setLocalError(`库存只有 ${product.stock}${product.unit}`); return; }
    onSave(n, recordMoney);
  };
  return (
    <FormShell error={localError || error} pending={pending} submitLabel={mode === "in" ? "确认入库" : "确认出库"} onSubmit={submit}>
      <p className="text-sm text-[var(--dim)]">当前库存 {product.stock}{product.unit}
        {mode === "in" ? `，补完变 ${product.stock + Math.max(n, 0)}${product.unit}` : `，出完剩 ${product.stock - Math.max(n, 0)}${product.unit}`}</p>
      <Field label={`数量（${product.unit}）`}>
        <input aria-label="数量" value={qty} onChange={(e) => setQty(e.target.value)} inputMode="numeric" className={`${inputCls} num text-xl font-semibold`} />
      </Field>
      {unitPrice > 0 ? (
        <label className="flex items-center gap-2.5 rounded-xl bg-[var(--surface2)] px-3.5 py-3">
          <input type="checkbox" aria-label="同时记账" checked={recordMoney} onChange={(e) => setRecordMoney(e.target.checked)} className="h-5 w-5" />
          <span className="text-sm">
            同时记一笔{mode === "in" ? "进货支出" : "销售收入"}：
            <span className="num font-semibold">{yuan(unitPrice * Math.max(n, 0))}</span>
            <span className="text-[var(--dim)]">（按{mode === "in" ? "进价" : "售价"} {yuanShort(unitPrice)}/{product.unit}）</span>
          </span>
        </label>
      ) : (
        <p className="text-sm text-[var(--dim)]">这个商品还没填{mode === "in" ? "进价" : "售价"}，只动库存、不记账。</p>
      )}
    </FormShell>
  );
}

function EmployeeForm({ employee, error, pending, onSave }: {
  employee?: Employee; error: string; pending: boolean;
  onSave: (a: Parameters<typeof api.saveEmployee>[0]) => void;
}) {
  const [name, setName] = useState(employee?.name ?? "");
  const [role, setRole] = useState(employee?.role ?? "");
  const [hourly, setHourly] = useState(employee ? centsToInput(employee.hourlyCents) : "");
  const [phone, setPhone] = useState(employee?.phone ?? "");
  const [active, setActive] = useState(employee?.active ?? true);
  const [localError, setLocalError] = useState("");
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) { setLocalError("请填姓名"); return; }
    const hourlyCents = hourly === "" ? 0 : parseYuan(hourly);
    if (hourlyCents === null) { setLocalError("时薪要填数字"); return; }
    onSave({ ...(employee ? { id: employee.id } : {}), name: name.trim(), role: role.trim(), hourlyCents, phone: phone.trim(), active });
  };
  return (
    <FormShell error={localError || error} pending={pending} submitLabel="保存员工" onSubmit={submit}>
      <Field label="姓名"><input {...FIELDS.saveEmployee.name} aria-label="员工姓名" value={name} onChange={(e) => setName(e.target.value)} placeholder="如：小林" className={inputCls} /></Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="岗位"><input {...FIELDS.saveEmployee.role} aria-label="岗位" value={role} onChange={(e) => setRole(e.target.value)} placeholder="如：收银 / 后厨" className={inputCls} /></Field>
        <Field label="时薪（元）"><input aria-label="时薪（元）" value={hourly} onChange={(e) => setHourly(e.target.value)} inputMode="decimal" placeholder="如：22" className={`${inputCls} num`} /></Field>
      </div>
      <Field label="电话"><input {...FIELDS.saveEmployee.phone} aria-label="员工电话" value={phone} onChange={(e) => setPhone(e.target.value)} inputMode="tel" placeholder="选填" className={inputCls} /></Field>
      <label className="flex items-center gap-2.5">
        <input type="checkbox" aria-label="在职" checked={active} onChange={(e) => setActive(e.target.checked)} className="h-5 w-5" />
        <span className="text-sm">在职（取消勾选 = 已离职，不再出现在排班选项里）</span>
      </label>
    </FormShell>
  );
}

function ShiftForm({ shift, employees, error, pending, onSave }: {
  shift?: Shift; employees: Employee[]; error: string; pending: boolean;
  onSave: (a: Parameters<typeof api.saveShift>[0]) => void;
}) {
  const [employeeId, setEmployeeId] = useState<string>(shift ? String(shift.employeeId) : employees[0] ? String(employees[0].id) : "");
  const [date, setDate] = useState(shift?.date ?? today());
  const [startTime, setStartTime] = useState(shift?.startTime ?? "09:00");
  const [endTime, setEndTime] = useState(shift?.endTime ?? "17:00");
  const [note, setNote] = useState(shift?.note ?? "");
  const [localError, setLocalError] = useState("");
  const emp = employees.find((e) => e.id === Number(employeeId));
  const [sh = 0, sm = 0] = startTime.split(":").map(Number);
  const [eh = 0, em = 0] = endTime.split(":").map(Number);
  let mins = eh * 60 + em - (sh * 60 + sm);
  if (mins <= 0) mins += 24 * 60;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!employeeId) { setLocalError("先加一位在职员工"); return; }
    onSave({ ...(shift ? { id: shift.id } : {}), employeeId: Number(employeeId), date, startTime, endTime, note: note.trim() });
  };
  return (
    <FormShell error={localError || error} pending={pending} submitLabel="保存排班" onSubmit={submit}>
      <Field label="员工">
        <select aria-label="排班员工" value={employeeId} onChange={(e) => setEmployeeId(e.target.value)} className={inputCls}>
          {employees.map((e) => <option key={e.id} value={e.id}>{e.name}{e.role ? `（${e.role}）` : ""}</option>)}
        </select>
      </Field>
      <Field label="日期"><input aria-label="排班日期" type="date" value={date} onChange={(e) => setDate(e.target.value)} className={inputCls} /></Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="上班时间"><input aria-label="上班时间" type="time" value={startTime} onChange={(e) => setStartTime(e.target.value)} className={`${inputCls} num`} /></Field>
        <Field label="下班时间"><input aria-label="下班时间" type="time" value={endTime} onChange={(e) => setEndTime(e.target.value)} className={`${inputCls} num`} /></Field>
      </div>
      <p className="num text-sm text-[var(--dim)]">
        工时 {hoursLabel(mins)}{mins >= 24 * 60 ? "" : ""}{eh * 60 + em <= sh * 60 + sm ? "（跨夜班）" : ""}
        {emp && emp.hourlyCents > 0 ? `，应得工资 ${yuan(Math.round((mins / 60) * emp.hourlyCents))}` : ""}
      </p>
      <Field label="备注"><input {...FIELDS.saveShift.note} aria-label="排班备注" value={note} onChange={(e) => setNote(e.target.value)} placeholder="如：晚班收尾" className={inputCls} /></Field>
    </FormShell>
  );
}

function CustomerForm({ customer, error, pending, onSave }: {
  customer?: Customer; error: string; pending: boolean;
  onSave: (a: Parameters<typeof api.saveCustomer>[0]) => void;
}) {
  const [name, setName] = useState(customer?.name ?? "");
  const [phone, setPhone] = useState(customer?.phone ?? "");
  const [preference, setPreference] = useState(customer?.preference ?? "");
  const [note, setNote] = useState(customer?.note ?? "");
  const [points, setPoints] = useState(customer ? String(customer.points) : "0");
  const [balance, setBalance] = useState(customer ? centsToInput(customer.balanceCents) : "");
  const [localError, setLocalError] = useState("");
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) { setLocalError("请填称呼"); return; }
    const balanceCents = balance === "" ? 0 : parseYuan(balance);
    if (balanceCents === null) { setLocalError("储值余额要填数字"); return; }
    onSave({
      ...(customer ? { id: customer.id } : {}), name: name.trim(), phone: phone.trim(),
      preference: preference.trim(), note: note.trim(),
      points: Math.max(0, Math.floor(Number(points) || 0)), balanceCents,
    });
  };
  return (
    <FormShell error={localError || error} pending={pending} submitLabel="保存熟客" onSubmit={submit}>
      <Field label="称呼"><input {...FIELDS.saveCustomer.name} aria-label="熟客称呼" value={name} onChange={(e) => setName(e.target.value)} placeholder="如：王姐 / 3号楼大爷" className={inputCls} /></Field>
      <Field label="电话"><input {...FIELDS.saveCustomer.phone} aria-label="熟客电话" value={phone} onChange={(e) => setPhone(e.target.value)} inputMode="tel" placeholder="选填" className={inputCls} /></Field>
      <Field label="喜好"><input {...FIELDS.saveCustomer.preference} aria-label="喜好" value={preference} onChange={(e) => setPreference(e.target.value)} placeholder="如：美式不加糖、少辣、多香菜" className={inputCls} /></Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="积分"><input aria-label="积分" value={points} onChange={(e) => setPoints(e.target.value)} inputMode="numeric" className={`${inputCls} num`} /></Field>
        <Field label="储值余额（元）"><input aria-label="储值余额（元）" value={balance} onChange={(e) => setBalance(e.target.value)} inputMode="decimal" placeholder="0.00" className={`${inputCls} num`} /></Field>
      </div>
      <Field label="备注"><input {...FIELDS.saveCustomer.note} aria-label="熟客备注" value={note} onChange={(e) => setNote(e.target.value)} placeholder="如：每周二来、生日 5 月" className={inputCls} /></Field>
    </FormShell>
  );
}
