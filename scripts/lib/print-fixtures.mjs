// Creates, through the API, one of everything a printed form shows: a payment request
// taken through every approval and paid by the Central Bank sandbox, a commitment with
// the controller's visa, an approved release warrant, an awarded procurement (purchase
// order), a revenue receipt, and an approved payroll run. Used by the print rehearsal.
export async function printFixtures(base, password = process.env.DEMO_PASSWORD ?? "Demo@2027") {
  const tokens = {};
  async function as(user) {
    if (!tokens[user]) {
      const r = await fetch(`${base}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username: user, password }) });
      tokens[user] = (await r.json()).token;
    }
    const call = async (method, path, body) => {
      const r = await fetch(base + path, { method, headers: { "content-type": "application/json", authorization: `Bearer ${tokens[user]}` }, body: body ? JSON.stringify(body) : undefined });
      const j = await r.json().catch(() => null);
      if (r.status >= 400) throw new Error(`${user} ${method} ${path} -> ${r.status} ${JSON.stringify(j)}`);
      return j;
    };
    return { get: p => call("GET", p), post: (p, b) => call("POST", p, b ?? {}) };
  }
  const today = new Date().toISOString().slice(0, 10);
  const su = await as("su.health");
  const supplier = (await (await as("proc.health")).get("/api/suppliers")).find(s => s.name === "Barada Medical Equipment") ?? (await (await as("proc.health")).get("/api/suppliers"))[0];

  // payment request, every step, paid
  const doc = await su.post("/api/documents", { budgetLineId: "0203-01-2221", supplierName: supplier.name, supplierIban: supplier.iban, description: "أدوية ومستلزمات طبية لقسم الإسعاف – الدفعة الثالثة (Emergency department supplies, batch 3)", amount: 1_250_000 });
  await su.post(`/api/documents/${doc.id}/submit`, { version: 1 });
  await (await as("min.health")).post(`/api/documents/${doc.id}/actions/approve`, {});
  await (await as("fc.health")).post(`/api/documents/${doc.id}/actions/grant_visa`, {});
  await (await as("rto.damascus")).post(`/api/documents/${doc.id}/actions/approve`, {});
  const hq = await as("treasury.hq");
  await hq.post(`/api/documents/${doc.id}/actions/authorise`, {});
  const full = await hq.get(`/api/documents/${doc.id}`);
  await hq.post(`/api/payment-orders/${full.paymentOrder.id}/send`, {});

  // commitment with the controller's visa
  const k = await su.post("/api/commitments", { budgetLineId: "0203-01-3121", supplierId: supplier.id, description: "عقد صيانة سنوي لأجهزة التصوير الطبي (Annual maintenance of imaging equipment)", amount: 800_000 });
  await (await as("fc.health")).post(`/api/commitments/${k.id}/visa`, { decision: "grant" });

  // release warrant, approved
  const quarter = Math.floor(new Date().getMonth() / 3) + 1;
  const w = await (await as("budget.mof")).post("/api/warrants", { ministryId: "MIN-0203", quarter, note: "إطلاق اعتمادات الربع للمستلزمات الطبية والتجهيزات", lines: [{ lineId: "0203-01-3121", amount: 2_000_000 }] });
  await hq.post(`/api/warrants/${w.id}/decision`, { decision: "approve" });

  // procurement through to award (the purchase order)
  const p = await su.post("/api/procurements", { budgetLineId: "0203-01-3121", title: "أجهزة مراقبة المرضى لوحدة العناية المركزة (ICU patient monitors)", estimate: 2_400_000 });
  const po = await as("proc.health");
  const sups = await po.get("/api/suppliers");
  await po.post(`/api/procurements/${p.id}/open`, { closingDate: today });
  const bids = [];
  for (const [i, s] of sups.slice(0, 3).entries()) bids.push(await po.post(`/api/procurements/${p.id}/bids`, { supplierId: s.id, amount: 2_150_000 + i * 90_000, compliant: true }));
  const detail = await po.get(`/api/procurements/${p.id}`);
  const lowest = [...detail.bids].sort((a, b) => a.amount - b.amount)[0];
  await po.post(`/api/procurements/${p.id}/propose`, { bidId: lowest.id });
  await (await as("min.health")).post(`/api/procurements/${p.id}/award`, { decision: "approve" });

  // revenue receipt
  const rc = await (await as("cashier.damascus")).post("/api/receipts", { revenueCode: "1401", payerName: "شركة بردى للتجارة (Barada Trading Co.)", amount: 300_000, method: "CASH" });

  // payroll: the demonstration data has an approved run
  const runs = await (await as("hr.mof")).get("/api/payroll/runs");
  const run = runs.find(r => r.status === "APPROVED") ?? runs[0];
  const runDetail = await (await as("hr.mof")).get(`/api/payroll/runs/${run.id}`);
  const employee = runDetail.lines.find(l => l.included).employee_no;

  return { documentId: doc.id, commitmentId: k.id, warrantId: w.id, procurementId: p.id, receiptId: rc.id, runId: run.id, employeeNo: employee, as };
}
