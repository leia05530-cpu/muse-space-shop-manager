import { defineAction, z, type ActionsModule } from "@hatch/space-sdk";
import { asc, desc, eq } from "drizzle-orm";
import * as schema from "./schema";

const ok = z.object({ ok: z.literal(true) });
const idReq = z.object({ id: z.number().int().positive() });
const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "日期格式应为 YYYY-MM-DD");
const timeStr = z.string().regex(/^\d{2}:\d{2}$/, "时间格式应为 HH:MM");
const money = z.number().int().min(0).max(100_000_000);

const txnShape = z.object({
  id: z.number(), kind: z.enum(["income", "expense"]), category: z.string(),
  amountCents: z.number(), date: z.string(), payment: z.string(), note: z.string(),
  customerId: z.number().nullable(),
});
const productShape = z.object({
  id: z.number(), name: z.string(), category: z.string(), stock: z.number(), unit: z.string(),
  costCents: z.number(), priceCents: z.number(), threshold: z.number(), supplier: z.string(), note: z.string(),
});
const employeeShape = z.object({
  id: z.number(), name: z.string(), role: z.string(), hourlyCents: z.number(), phone: z.string(), active: z.boolean(),
});
const shiftShape = z.object({
  id: z.number(), employeeId: z.number(), date: z.string(), startTime: z.string(), endTime: z.string(),
  minutes: z.number(), paid: z.boolean(), note: z.string(),
});
const customerShape = z.object({
  id: z.number(), name: z.string(), phone: z.string(), preference: z.string(), note: z.string(),
  visits: z.number(), points: z.number(), balanceCents: z.number(), lastVisit: z.string().nullable(),
});

function shiftMinutes(start: string, end: string): number {
  const [sh = 0, sm = 0] = start.split(":").map(Number);
  const [eh = 0, em = 0] = end.split(":").map(Number);
  let mins = eh * 60 + em - (sh * 60 + sm);
  if (mins <= 0) mins += 24 * 60; // 跨夜班
  return mins;
}

export const Actions = {
  getState: defineAction({
    description: "读取小店全部经营数据：店名、账本、库存、员工、排班与熟客。",
    request: z.object({}),
    response: z.object({
      shopName: z.string(), shopType: z.string(),
      transactions: z.array(txnShape), products: z.array(productShape),
      employees: z.array(employeeShape), shifts: z.array(shiftShape), customers: z.array(customerShape),
    }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const [prof] = await db.select().from(schema.profile).where(eq(schema.profile.id, 1));
      const txns = await db.select().from(schema.transactions).orderBy(desc(schema.transactions.date), desc(schema.transactions.id)).limit(2000);
      const prods = await db.select().from(schema.products).orderBy(asc(schema.products.name));
      const emps = await db.select().from(schema.employees).orderBy(asc(schema.employees.id));
      const shs = await db.select().from(schema.shifts).orderBy(desc(schema.shifts.date), asc(schema.shifts.startTime)).limit(2000);
      const custs = await db.select().from(schema.customers).orderBy(desc(schema.customers.visits), asc(schema.customers.name));
      return {
        shopName: prof?.shopName ?? "", shopType: prof?.shopType ?? "",
        transactions: txns.map((t) => ({ id: t.id, kind: t.kind, category: t.category, amountCents: t.amountCents, date: t.date, payment: t.payment, note: t.note, customerId: t.customerId })),
        products: prods.map((p) => ({ id: p.id, name: p.name, category: p.category, stock: p.stock, unit: p.unit, costCents: p.costCents, priceCents: p.priceCents, threshold: p.threshold, supplier: p.supplier, note: p.note })),
        employees: emps.map((e) => ({ id: e.id, name: e.name, role: e.role, hourlyCents: e.hourlyCents, phone: e.phone, active: e.active === 1 })),
        shifts: shs.map((s) => ({ id: s.id, employeeId: s.employeeId, date: s.date, startTime: s.startTime, endTime: s.endTime, minutes: s.minutes, paid: s.paid === 1, note: s.note })),
        customers: custs.map((c) => ({ id: c.id, name: c.name, phone: c.phone, preference: c.preference, note: c.note, visits: c.visits, points: c.points, balanceCents: c.balanceCents, lastVisit: c.lastVisit })),
      };
    },
  }),

  saveProfile: defineAction({
    description: "保存店名与经营类型。",
    request: z.object({ shopName: z.string().trim().max(40), shopType: z.string().trim().max(40) }),
    response: ok,
    async handler(ctx, args): Promise<z.infer<typeof ok>> {
      const db = ctx.db<typeof schema>();
      const [existing] = await db.select().from(schema.profile).where(eq(schema.profile.id, 1));
      if (existing) await db.update(schema.profile).set({ shopName: args.shopName, shopType: args.shopType }).where(eq(schema.profile.id, 1));
      else await db.insert(schema.profile).values({ id: 1, shopName: args.shopName, shopType: args.shopType });
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  saveTransaction: defineAction({
    description: "新增或修改一笔收入/支出账目。",
    request: z.object({
      id: z.number().int().positive().optional(),
      kind: z.enum(["income", "expense"]),
      category: z.string().trim().min(1, "请填分类").max(30),
      amountCents: money,
      date: dateStr,
      payment: z.string().trim().max(20),
      note: z.string().trim().max(200),
      customerId: z.number().int().positive().nullable(),
    }),
    response: ok,
    async handler(ctx, args): Promise<z.infer<typeof ok>> {
      if (args.amountCents <= 0) throw new Error("金额要大于 0");
      const db = ctx.db<typeof schema>();
      const values = { kind: args.kind, category: args.category, amountCents: args.amountCents, date: args.date, payment: args.payment || "微信", note: args.note, customerId: args.customerId };
      if (args.id) await db.update(schema.transactions).set(values).where(eq(schema.transactions.id, args.id));
      else await db.insert(schema.transactions).values(values);
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  deleteTransaction: defineAction({
    description: "删除一笔账目。",
    request: idReq, response: ok,
    async handler(ctx, args): Promise<z.infer<typeof ok>> {
      await ctx.db<typeof schema>().delete(schema.transactions).where(eq(schema.transactions.id, args.id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  saveProduct: defineAction({
    description: "新增或修改一个库存商品（库存、进价、售价、预警线、供应商）。",
    request: z.object({
      id: z.number().int().positive().optional(),
      name: z.string().trim().min(1, "请填商品名").max(60),
      category: z.string().trim().max(30),
      stock: z.number().int().min(0).max(1_000_000),
      unit: z.string().trim().min(1).max(10),
      costCents: money, priceCents: money,
      threshold: z.number().int().min(0).max(1_000_000),
      supplier: z.string().trim().max(60),
      note: z.string().trim().max(200),
    }),
    response: ok,
    async handler(ctx, args): Promise<z.infer<typeof ok>> {
      const db = ctx.db<typeof schema>();
      const { id, ...values } = args;
      if (id) await db.update(schema.products).set(values).where(eq(schema.products.id, id));
      else await db.insert(schema.products).values(values);
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  deleteProduct: defineAction({
    description: "删除一个库存商品。",
    request: idReq, response: ok,
    async handler(ctx, args): Promise<z.infer<typeof ok>> {
      await ctx.db<typeof schema>().delete(schema.products).where(eq(schema.products.id, args.id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  adjustStock: defineAction({
    description: "调整商品库存：补货入库（可同时记一笔进货支出）或售出出库（可同时记一笔销售收入）。",
    request: z.object({
      productId: z.number().int().positive(),
      delta: z.number().int().min(-100000).max(100000),
      date: dateStr,
      recordMoney: z.boolean(),
    }),
    response: ok,
    async handler(ctx, args): Promise<z.infer<typeof ok>> {
      if (args.delta === 0) throw new Error("数量不能为 0");
      const db = ctx.db<typeof schema>();
      const [p] = await db.select().from(schema.products).where(eq(schema.products.id, args.productId));
      if (!p) throw new Error("商品不存在");
      const next = p.stock + args.delta;
      if (next < 0) throw new Error(`库存只有 ${p.stock}${p.unit}，不够出库`);
      await db.update(schema.products).set({ stock: next }).where(eq(schema.products.id, p.id));
      if (args.recordMoney) {
        if (args.delta > 0 && p.costCents > 0) {
          await db.insert(schema.transactions).values({
            kind: "expense", category: "进货", amountCents: p.costCents * args.delta, date: args.date,
            payment: "微信", note: `补货 ${p.name} ×${args.delta}${p.unit}${p.supplier ? `（${p.supplier}）` : ""}`, customerId: null,
          });
        } else if (args.delta < 0 && p.priceCents > 0) {
          await db.insert(schema.transactions).values({
            kind: "income", category: "商品销售", amountCents: p.priceCents * -args.delta, date: args.date,
            payment: "微信", note: `售出 ${p.name} ×${-args.delta}${p.unit}`, customerId: null,
          });
        }
      }
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  saveEmployee: defineAction({
    description: "新增或修改员工（岗位、时薪、电话、在职状态）。",
    request: z.object({
      id: z.number().int().positive().optional(),
      name: z.string().trim().min(1, "请填姓名").max(30),
      role: z.string().trim().max(30),
      hourlyCents: money,
      phone: z.string().trim().max(30),
      active: z.boolean(),
    }),
    response: ok,
    async handler(ctx, args): Promise<z.infer<typeof ok>> {
      const db = ctx.db<typeof schema>();
      const values = { name: args.name, role: args.role, hourlyCents: args.hourlyCents, phone: args.phone, active: args.active ? 1 : 0 };
      if (args.id) await db.update(schema.employees).set(values).where(eq(schema.employees.id, args.id));
      else await db.insert(schema.employees).values(values);
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  deleteEmployee: defineAction({
    description: "删除员工及其全部排班记录。",
    request: idReq, response: ok,
    async handler(ctx, args): Promise<z.infer<typeof ok>> {
      const db = ctx.db<typeof schema>();
      await db.batch([
        db.delete(schema.shifts).where(eq(schema.shifts.employeeId, args.id)),
        db.delete(schema.employees).where(eq(schema.employees.id, args.id)),
      ]);
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  saveShift: defineAction({
    description: "新增或修改一条排班（员工、日期、起止时间，跨夜自动计算工时）。",
    request: z.object({
      id: z.number().int().positive().optional(),
      employeeId: z.number().int().positive(),
      date: dateStr, startTime: timeStr, endTime: timeStr,
      note: z.string().trim().max(200),
    }),
    response: ok,
    async handler(ctx, args): Promise<z.infer<typeof ok>> {
      const db = ctx.db<typeof schema>();
      const values = { employeeId: args.employeeId, date: args.date, startTime: args.startTime, endTime: args.endTime, minutes: shiftMinutes(args.startTime, args.endTime), note: args.note };
      if (args.id) await db.update(schema.shifts).set(values).where(eq(schema.shifts.id, args.id));
      else await db.insert(schema.shifts).values(values);
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  deleteShift: defineAction({
    description: "删除一条排班。",
    request: idReq, response: ok,
    async handler(ctx, args): Promise<z.infer<typeof ok>> {
      await ctx.db<typeof schema>().delete(schema.shifts).where(eq(schema.shifts.id, args.id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  setShiftPaid: defineAction({
    description: "把一条排班标记为已发/未发工资。",
    request: z.object({ id: z.number().int().positive(), paid: z.boolean() }),
    response: ok,
    async handler(ctx, args): Promise<z.infer<typeof ok>> {
      await ctx.db<typeof schema>().update(schema.shifts).set({ paid: args.paid ? 1 : 0 }).where(eq(schema.shifts.id, args.id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  payEmployeeUnpaid: defineAction({
    description: "给某位员工结清全部未发工资：相关排班标记已发，并可同时记一笔工资支出。",
    request: z.object({ employeeId: z.number().int().positive(), date: dateStr, recordMoney: z.boolean() }),
    response: z.object({ ok: z.literal(true), amountCents: z.number(), shiftCount: z.number() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [emp] = await db.select().from(schema.employees).where(eq(schema.employees.id, args.employeeId));
      if (!emp) throw new Error("员工不存在");
      const all = await db.select().from(schema.shifts).where(eq(schema.shifts.employeeId, args.employeeId));
      const unpaid = all.filter((s) => s.paid === 0);
      const amountCents = unpaid.reduce((sum, s) => sum + Math.round((s.minutes / 60) * emp.hourlyCents), 0);
      for (const s of unpaid) {
        await db.update(schema.shifts).set({ paid: 1 }).where(eq(schema.shifts.id, s.id));
      }
      if (args.recordMoney && amountCents > 0) {
        await db.insert(schema.transactions).values({
          kind: "expense", category: "工资", amountCents, date: args.date, payment: "微信",
          note: `结清 ${emp.name} 工资（${unpaid.length} 个班次）`, customerId: null,
        });
      }
      ctx.invalidateQueries();
      return { ok: true as const, amountCents, shiftCount: unpaid.length };
    },
  }),

  saveCustomer: defineAction({
    description: "新增或修改熟客档案（电话、喜好、备注、积分、储值余额）。",
    request: z.object({
      id: z.number().int().positive().optional(),
      name: z.string().trim().min(1, "请填称呼").max(30),
      phone: z.string().trim().max(30),
      preference: z.string().trim().max(200),
      note: z.string().trim().max(300),
      points: z.number().int().min(0).max(1_000_000),
      balanceCents: money,
    }),
    response: ok,
    async handler(ctx, args): Promise<z.infer<typeof ok>> {
      const db = ctx.db<typeof schema>();
      const { id, ...values } = args;
      if (id) await db.update(schema.customers).set(values).where(eq(schema.customers.id, id));
      else await db.insert(schema.customers).values(values);
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  deleteCustomer: defineAction({
    description: "删除一位熟客档案。",
    request: idReq, response: ok,
    async handler(ctx, args): Promise<z.infer<typeof ok>> {
      await ctx.db<typeof schema>().delete(schema.customers).where(eq(schema.customers.id, args.id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  recordVisit: defineAction({
    description: "记录熟客到店一次：到店次数 +1、积分增加、更新最近到店日期。",
    request: z.object({
      customerId: z.number().int().positive(),
      date: dateStr,
      pointsAdd: z.number().int().min(0).max(10000),
    }),
    response: ok,
    async handler(ctx, args): Promise<z.infer<typeof ok>> {
      const db = ctx.db<typeof schema>();
      const [c] = await db.select().from(schema.customers).where(eq(schema.customers.id, args.customerId));
      if (!c) throw new Error("熟客不存在");
      await db.update(schema.customers).set({
        visits: c.visits + 1, points: c.points + args.pointsAdd, lastVisit: args.date,
      }).where(eq(schema.customers.id, c.id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),
} satisfies ActionsModule;
