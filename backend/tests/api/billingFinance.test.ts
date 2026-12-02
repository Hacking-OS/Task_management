import { createApiAgent, authHeader } from "../helpers/apiAgent.js";
import { addWorkspaceMember, createWorkspaceFixture } from "../setup/fixtures.js";

describe("billing finance (payments, reconciliation, reimbursements)", () => {
  const agent = createApiAgent();

  it("records partial and full payments, reconciles, and manages reimbursements", async () => {
    const fixture = createWorkspaceFixture("fin");
    const dev = addWorkspaceMember(fixture.id, "developer");

    const taskRes = await agent
      .post(`/api/workspaces/${fixture.id}/tasks`)
      .set(authHeader(fixture.owner.accessToken))
      .send({ title: "Expense work" })
      .expect(201);
    const taskId = taskRes.body.task.id as string;

    const entryRes = await agent
      .post(`/api/workspaces/${fixture.id}/time-entries`)
      .set(authHeader(fixture.owner.accessToken))
      .send({ entity_type: "task", entity_id: taskId, work_date: "2026-06-01", hours: 4, description: "Work" })
      .expect(201);
    const entryId = entryRes.body.entry.id as string;

    await agent
      .post(`/api/workspaces/${fixture.id}/time-entries/review`)
      .set(authHeader(fixture.owner.accessToken))
      .send({ entry_ids: [entryId], status: "accepted" })
      .expect(200);

    const clientRes = await agent
      .post(`/api/workspaces/${fixture.id}/clients`)
      .set(authHeader(fixture.owner.accessToken))
      .send({ name: "Finance Client", hourly_rate: 100 })
      .expect(201);
    const clientId = clientRes.body.client.id as string;

    const invoiceRes = await agent
      .post(`/api/workspaces/${fixture.id}/billing/invoices`)
      .set(authHeader(fixture.owner.accessToken))
      .send({ client_id: clientId, entry_ids: [entryId], hourly_rate: 100 })
      .expect(201);
    const invoiceId = invoiceRes.body.invoice.id as string;
    const total = invoiceRes.body.invoice.amount as number;

    const partial = await agent
      .post(`/api/workspaces/${fixture.id}/billing/invoices/${invoiceId}/pay`)
      .set(authHeader(fixture.owner.accessToken))
      .field("amount", String(total / 2))
      .field("method", "wire")
      .field("reference", "WIRE-100")
      .field("note", "Deposit")
      .expect(200);
    expect(partial.body.invoice.status).toBe("sent");
    expect(partial.body.invoice.amount_paid).toBeCloseTo(total / 2, 2);

    await agent
      .post(`/api/workspaces/${fixture.id}/billing/invoices/${invoiceId}/pay`)
      .set(authHeader(fixture.owner.accessToken))
      .field("amount", String(total / 2))
      .field("method", "ach")
      .expect(200);

    const paidInvoice = await agent
      .get(`/api/workspaces/${fixture.id}/billing/invoices/${invoiceId}`)
      .set(authHeader(fixture.owner.accessToken))
      .expect(200);
    expect(paidInvoice.body.invoice.status).toBe("paid");
    expect(paidInvoice.body.invoice.payments.length).toBe(2);

    const payments = await agent
      .get(`/api/workspaces/${fixture.id}/billing/payments`)
      .set(authHeader(fixture.owner.accessToken))
      .expect(200);
    expect(payments.body.payments.length).toBeGreaterThanOrEqual(2);

    const reconciliation = await agent
      .get(`/api/workspaces/${fixture.id}/billing/reconciliation`)
      .set(authHeader(fixture.owner.accessToken))
      .expect(200);
    expect(reconciliation.body.report.paymentsRecorded).toBeCloseTo(total, 2);

    const partialRefund = await agent
      .post(`/api/workspaces/${fixture.id}/billing/invoices/${invoiceId}/refund`)
      .set(authHeader(fixture.owner.accessToken))
      .send({ amount: total / 4, method: "wire", note: "Partial credit" })
      .expect(200);
    expect(partialRefund.body.invoice.amount_paid).toBeCloseTo(total - total / 4, 2);
    expect(partialRefund.body.invoice.status).toBe("sent");

    const ledgers = await agent
      .get(`/api/workspaces/${fixture.id}/billing/payments`)
      .set(authHeader(fixture.owner.accessToken))
      .expect(200);
    expect(ledgers.body.payments.some((p: { kind: string }) => p.kind === "refund")).toBe(true);

    const draft = await agent
      .post(`/api/workspaces/${fixture.id}/billing/reimbursements`)
      .set(authHeader(dev.accessToken))
      .field("title", "Team lunch")
      .field("category", "meals")
      .field("amount", "42.5")
      .field("expense_date", "2026-06-02")
      .expect(201);
    const reimbId = draft.body.reimbursement.id as string;

    await agent
      .post(`/api/workspaces/${fixture.id}/billing/reimbursements/${reimbId}/submit`)
      .set(authHeader(dev.accessToken))
      .expect(200);

    await agent
      .post(`/api/workspaces/${fixture.id}/billing/reimbursements/${reimbId}/review`)
      .set(authHeader(fixture.owner.accessToken))
      .send({ decision: "approved" })
      .expect(200);

    const paidReimb = await agent
      .post(`/api/workspaces/${fixture.id}/billing/reimbursements/${reimbId}/pay`)
      .set(authHeader(fixture.owner.accessToken))
      .expect(200);
    expect(paidReimb.body.reimbursement.status).toBe("paid");
  });
});