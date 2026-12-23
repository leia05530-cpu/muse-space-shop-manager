import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const profile = sqliteTable("profile", {
  id: integer("id").primaryKey(),
  shopName: text("shop_name").notNull().default(""),
  shopType: text("shop_type").notNull().default(""),
});

export const transactions = sqliteTable("transactions", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  kind: text("kind", { enum: ["income", "expense"] }).notNull(),
  category: text("category").notNull(),
  amountCents: integer("amount_cents").notNull(),
  date: text("date").notNull(),
  payment: text("payment").notNull().default("微信"),
  note: text("note").notNull().default(""),
  customerId: integer("customer_id"),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
});

export const products = sqliteTable("products", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  category: text("category").notNull().default(""),
  stock: integer("stock").notNull().default(0),
  unit: text("unit").notNull().default("件"),
  costCents: integer("cost_cents").notNull().default(0),
  priceCents: integer("price_cents").notNull().default(0),
  threshold: integer("threshold").notNull().default(5),
  supplier: text("supplier").notNull().default(""),
  note: text("note").notNull().default(""),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
});

export const employees = sqliteTable("employees", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  role: text("role").notNull().default(""),
  hourlyCents: integer("hourly_cents").notNull().default(0),
  phone: text("phone").notNull().default(""),
  active: integer("active").notNull().default(1),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
});

export const shifts = sqliteTable("shifts", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  employeeId: integer("employee_id").notNull(),
  date: text("date").notNull(),
  startTime: text("start_time").notNull(),
  endTime: text("end_time").notNull(),
  minutes: integer("minutes").notNull(),
  paid: integer("paid").notNull().default(0),
  note: text("note").notNull().default(""),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
});

export const customers = sqliteTable("customers", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  phone: text("phone").notNull().default(""),
  preference: text("preference").notNull().default(""),
  note: text("note").notNull().default(""),
  visits: integer("visits").notNull().default(0),
  points: integer("points").notNull().default(0),
  balanceCents: integer("balance_cents").notNull().default(0),
  lastVisit: text("last_visit"),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
});
