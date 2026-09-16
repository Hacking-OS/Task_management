import { createApiAgent, authHeader } from "../helpers/apiAgent.js";
import { addWorkspaceMember, createWorkspaceFixture, type WorkspaceFixture } from "../setup/fixtures.js";

describe("billing API", () => {
  const agent = createApiAgent();
  let fixture: WorkspaceFixture;
  let taskId: string;

  beforeEach(async () => {
    fixture = createWorkspaceFixture("bill");
    const taskRes = await agent
      .post(`/api/workspaces/${fixture.id}/tasks`)
      .set(authHeader(fixture.owner.accessToken))
      .send({ title: "Billable work" })
      .expect(201);
    taskId = taskRes.body.task.id as string;
  });

  async function logTime(hours = 2, date = "2026-04-01", description = "Implementation") {
    const res = await agent
      .post(`/api/workspaces/${fixture.id}/time-entries`)
      .set(authHeader(fixture.owner.accessToken))
      .send({
        entity_type: "task",
        entity_id: taskId,
        work_date: date,
        hours,
        description,
      })
      .expect(201);
    return res.body.entry as { id: string; hours: number; billing_status: string };
  }

  async function createClient(name = "Northwind", hourlyRate = 100) {
    const res = await agent
      .post(`/api/workspaces/${fixture.id}/clients`)
      .set(authHeader(fixture.owner.accessToken))
      .send({ name, email: "ap@client.test", company: `${name} Ltd`, hourly_rate: hourlyRate })
      .expect(201);
    return res.body.client as { id: string; name: string; hourly_rate: number };
  }

  it("reviews accepted timesheets and invoices them for a client", async () => {
    const entryA = await logTime(2.5, "2026-04-01");
    const entryB = await logTime(1.5, "2026-04-02");
    expect(entryA.billing_status).toBe("pending");

    const reviewRes = await agent
      .post(`/api/workspaces/${fixture.id}/time-entries/review`)
      .set(authHeader(fixture.owner.accessToken))
      .send({ entry_ids: [entryA.id, entryB.id], status: "accepted" })
      .expect(200);
    expect(reviewRes.body.entries).toHaveLength(2);
    expect(reviewRes.body.entries.every((e: { billing_status: string }) => e.billing_status === "accepted")).toBe(true);

    const client = await createClient();
    const unbilled = await agent
      .get(`/api/workspaces/${fixture.id}/billing/unbilled`)
      .set(authHeader(fixture.owner.accessToken))
      .expect(200);
    expect(unbilled.body.entries).toHaveLength(2);

    const invoiceRes = await agent
      .post(`/api/workspaces/${fixture.id}/billing/invoices`)
      .set(authHeader(fixture.owner.accessToken))
      .send({
        client_id: client.id,
        entry_ids: [entryA.id, entryB.id],
        hourly_rate: 125,
        discount_amount: 10,
        due_at: "2026-04-30",
        notes: "April product work",
      })
      .expect(201);

    const invoice = invoiceRes.body.invoice;
    expect(invoice.billable_hours).toBe(4);
    expect(invoice.subtotal).toBe(500);
    expect(invoice.amount).toBe(490);
    expect(invoice.status).toBe("sent");
    expect(invoice.lines).toHaveLength(2);
    expect(invoice.number).toMatch(/^INV-\d{6}-\d{4}$/);

    const paid = await agent
      .patch(`/api/workspaces/${fixture.id}/billing/invoices/${invoice.id}`)
      .set(authHeader(fixture.owner.accessToken))
      .send({ status: "paid" })
      .expect(200);
    expect(paid.body.invoice.status).toBe("paid");

    const reopened = await agent
      .patch(`/api/workspaces/${fixture.id}/billing/invoices/${invoice.id}`)
      .set(authHeader(fixture.owner.accessToken))
      .send({ status: "sent" })
      .expect(200);
    expect(reopened.body.invoice.status).toBe("sent");

    const listedInvoices = await agent
      .get(`/api/workspaces/${fixture.id}/billing/invoices`)
      .set(authHeader(fixture.owner.accessToken))
      .expect(200);
    expect(listedInvoices.body.invoices.some((row: { id: string }) => row.id === invoice.id)).toBe(true);

    const detail = await agent
      .get(`/api/workspaces/${fixture.id}/billing/invoices/${invoice.id}`)
      .set(authHeader(fixture.owner.accessToken))
      .expect(200);
    expect(detail.body.invoice.number).toBe(invoice.number);

    const unbilledAfter = await agent
      .get(`/api/workspaces/${fixture.id}/billing/unbilled`)
      .set(authHeader(fixture.owner.accessToken))
      .expect(200);
    expect(unbilledAfter.body.entries).toHaveLength(0);

    const duplicate = await agent
      .post(`/api/workspaces/${fixture.id}/billing/invoices`)
      .set(authHeader(fixture.owner.accessToken))
      .send({ client_id: client.id, entry_ids: [entryA.id], hourly_rate: 125 })
      .expect(409);
    expect(duplicate.body.error).toMatch(/already billed/i);

    await agent
      .post(`/api/workspaces/${fixture.id}/time-entries/${entryA.id}/review`)
      .set(authHeader(fixture.owner.accessToken))
      .send({ status: "pending" })
      .expect(409);

    await agent
      .delete(`/api/workspaces/${fixture.id}/time-entries/${entryA.id}`)
      .set(authHeader(fixture.owner.accessToken))
      .expect(409);

    await agent
      .patch(`/api/workspaces/${fixture.id}/time-entries/${entryA.id}`)
      .set(authHeader(fixture.owner.accessToken))
      .send({ hours: 8 })
      .expect(409);

    const paidAgain = await agent
      .patch(`/api/workspaces/${fixture.id}/billing/invoices/${invoice.id}`)
      .set(authHeader(fixture.owner.accessToken))
      .send({ status: "paid" })
      .expect(200);
    expect(paidAgain.body.invoice.status).toBe("paid");

    const paidIdempotent = await agent
      .patch(`/api/workspaces/${fixture.id}/billing/invoices/${invoice.id}`)
      .set(authHeader(fixture.owner.accessToken))
      .send({ status: "paid" })
      .expect(200);
    expect(paidIdempotent.body.invoice.status).toBe("paid");

    const voided = await agent
      .patch(`/api/workspaces/${fixture.id}/billing/invoices/${invoice.id}`)
      .set(authHeader(fixture.owner.accessToken))
      .send({ status: "void" })
      .expect(200);
    expect(voided.body.invoice.status).toBe("void");

    await agent
      .patch(`/api/workspaces/${fixture.id}/billing/invoices/${invoice.id}`)
      .set(authHeader(fixture.owner.accessToken))
      .send({ status: "paid" })
      .expect(400);

    const unbilledRestored = await agent
      .get(`/api/workspaces/${fixture.id}/billing/unbilled`)
      .set(authHeader(fixture.owner.accessToken))
      .expect(200);
    expect(unbilledRestored.body.entries).toHaveLength(2);
  });

  it("rejects pending entries, resets review, and keeps rejected hours off invoices", async () => {
    const entry = await logTime(3, "2026-04-03");
    await agent
      .post(`/api/workspaces/${fixture.id}/time-entries/${entry.id}/review`)
      .set(authHeader(fixture.owner.accessToken))
      .send({ status: "rejected" })
      .expect(200);

    const client = await createClient("Harbor");
    const unbilled = await agent
      .get(`/api/workspaces/${fixture.id}/billing/unbilled`)
      .set(authHeader(fixture.owner.accessToken))
      .expect(200);
    expect(unbilled.body.entries).toHaveLength(0);

    await agent
      .post(`/api/workspaces/${fixture.id}/billing/invoices`)
      .set(authHeader(fixture.owner.accessToken))
      .send({ client_id: client.id, entry_ids: [entry.id], hourly_rate: 90 })
      .expect(400);

    await agent
      .post(`/api/workspaces/${fixture.id}/time-entries/${entry.id}/review`)
      .set(authHeader(fixture.owner.accessToken))
      .send({ status: "pending" })
      .expect(200);

    const list = await agent
      .get(`/api/workspaces/${fixture.id}/time-entries`)
      .query({ billing_status: "pending" })
      .set(authHeader(fixture.owner.accessToken))
      .expect(200);
    expect(list.body.entries.some((e: { id: string }) => e.id === entry.id)).toBe(true);
  });

  it("resets accepted review when hours change", async () => {
    const entry = await logTime(2, "2026-04-04");
    await agent
      .post(`/api/workspaces/${fixture.id}/time-entries/${entry.id}/review`)
      .set(authHeader(fixture.owner.accessToken))
      .send({ status: "accepted" })
      .expect(200);

    const patched = await agent
      .patch(`/api/workspaces/${fixture.id}/time-entries/${entry.id}`)
      .set(authHeader(fixture.owner.accessToken))
      .send({ hours: 4 })
      .expect(200);
    expect(patched.body.entry.hours).toBe(4);
    expect(patched.body.entry.billing_status).toBe("pending");
  });

  it("manages clients and billing summary", async () => {
    const created = await createClient("Contoso", 140);
    const listed = await agent
      .get(`/api/workspaces/${fixture.id}/clients`)
      .set(authHeader(fixture.owner.accessToken))
      .expect(200);
    expect(listed.body.clients.some((c: { id: string }) => c.id === created.id)).toBe(true);

    const updated = await agent
      .patch(`/api/workspaces/${fixture.id}/clients/${created.id}`)
      .set(authHeader(fixture.owner.accessToken))
      .send({ company: "Contoso Corp", hourly_rate: 150 })
      .expect(200);
    expect(updated.body.client.hourly_rate).toBe(150);

    const summary = await agent
      .get(`/api/workspaces/${fixture.id}/billing/summary`)
      .set(authHeader(fixture.owner.accessToken))
      .expect(200);
    expect(summary.body.summary.invoiceCount).toBe(0);

    await agent
      .delete(`/api/workspaces/${fixture.id}/clients/${created.id}`)
      .set(authHeader(fixture.owner.accessToken))
      .expect(204);
  });

  it("restricts client management to workspace owner and admin", async () => {
    const admin = addWorkspaceMember(fixture.id, "admin");
    const lead = addWorkspaceMember(fixture.id, "tech-lead");

    const adminCreated = await agent
      .post(`/api/workspaces/${fixture.id}/clients`)
      .set(authHeader(admin.accessToken))
      .send({ name: "Admin Client", hourly_rate: 110 })
      .expect(201);
    expect(adminCreated.body.client.name).toBe("Admin Client");

    await agent
      .patch(`/api/workspaces/${fixture.id}/clients/${adminCreated.body.client.id}`)
      .set(authHeader(admin.accessToken))
      .send({ company: "Admin Co" })
      .expect(200);

    await agent
      .post(`/api/workspaces/${fixture.id}/clients`)
      .set(authHeader(lead.accessToken))
      .send({ name: "Lead Client", hourly_rate: 90 })
      .expect(403);

    await agent
      .patch(`/api/workspaces/${fixture.id}/clients/${adminCreated.body.client.id}`)
      .set(authHeader(lead.accessToken))
      .send({ status: "archived" })
      .expect(403);

    await agent
      .delete(`/api/workspaces/${fixture.id}/clients/${adminCreated.body.client.id}`)
      .set(authHeader(lead.accessToken))
      .expect(403);

    await agent
      .delete(`/api/workspaces/${fixture.id}/clients/${adminCreated.body.client.id}`)
      .set(authHeader(admin.accessToken))
      .expect(204);
  });

  it("blocks developers from billing and review", async () => {
    const developer = addWorkspaceMember(fixture.id, "developer");
    await agent
      .get(`/api/workspaces/${fixture.id}/billing/invoices`)
      .set(authHeader(developer.accessToken))
      .expect(403);
    await agent
      .post(`/api/workspaces/${fixture.id}/time-entries/review`)
      .set(authHeader(developer.accessToken))
      .send({ entry_ids: ["x"], status: "accepted" })
      .expect(403);
  });

  it("cannot delete a client that has invoices", async () => {
    const entry = await logTime(2, "2026-04-05");
    await agent
      .post(`/api/workspaces/${fixture.id}/time-entries/${entry.id}/review`)
      .set(authHeader(fixture.owner.accessToken))
      .send({ status: "accepted" })
      .expect(200);
    const client = await createClient("Kept Client");
    await agent
      .post(`/api/workspaces/${fixture.id}/billing/invoices`)
      .set(authHeader(fixture.owner.accessToken))
      .send({ client_id: client.id, entry_ids: [entry.id], hourly_rate: 80 })
      .expect(201);

    await agent
      .delete(`/api/workspaces/${fixture.id}/clients/${client.id}`)
      .set(authHeader(fixture.owner.accessToken))
      .expect(400);

    const archived = await agent
      .patch(`/api/workspaces/${fixture.id}/clients/${client.id}`)
      .set(authHeader(fixture.owner.accessToken))
      .send({ status: "archived" })
      .expect(200);
    expect(archived.body.client.status).toBe("archived");
  });

  it("rejects unauthenticated billing access", async () => {
    await agent.get(`/api/workspaces/${fixture.id}/clients`).expect(401);
    await agent.get(`/api/workspaces/${fixture.id}/billing/invoices`).expect(401);
  });

  it("validates invoice and client edge cases", async () => {
    await agent
      .get(`/api/workspaces/${fixture.id}/billing/invoices/00000000-0000-4000-8000-000000000099`)
      .set(authHeader(fixture.owner.accessToken))
      .expect(404);

    await agent
      .post(`/api/workspaces/${fixture.id}/billing/invoices`)
      .set(authHeader(fixture.owner.accessToken))
      .send({ client_id: "missing", entry_ids: [] })
      .expect(400);

    const client = await createClient("Unique Co");
    await agent
      .post(`/api/workspaces/${fixture.id}/clients`)
      .set(authHeader(fixture.owner.accessToken))
      .send({ name: "Unique Co" })
      .expect(400);

    const allClients = await agent
      .get(`/api/workspaces/${fixture.id}/clients`)
      .query({ status: "all" })
      .set(authHeader(fixture.owner.accessToken))
      .expect(200);
    expect(allClients.body.clients.some((c: { id: string }) => c.id === client.id)).toBe(true);

    const entry = await logTime(1, "2026-04-06");
    await agent
      .post(`/api/workspaces/${fixture.id}/time-entries/${entry.id}/review`)
      .set(authHeader(fixture.owner.accessToken))
      .send({ status: "accepted" })
      .expect(200);

    const ranged = await agent
      .get(`/api/workspaces/${fixture.id}/billing/unbilled`)
      .query({ from: "2026-04-06", to: "2026-04-06" })
      .set(authHeader(fixture.owner.accessToken))
      .expect(200);
    expect(ranged.body.entries).toHaveLength(1);

    await agent
      .post(`/api/workspaces/${fixture.id}/time-entries/00000000-0000-4000-8000-000000000099/review`)
      .set(authHeader(fixture.owner.accessToken))
      .send({ status: "accepted" })
      .expect(404);
  });

  it("requires an active client and accepted hours to invoice", async () => {
    const entry = await logTime(2, "2026-04-07");
    await agent
      .post(`/api/workspaces/${fixture.id}/time-entries/${entry.id}/review`)
      .set(authHeader(fixture.owner.accessToken))
      .send({ status: "accepted" })
      .expect(200);

    const missingClient = await agent
      .post(`/api/workspaces/${fixture.id}/billing/invoices`)
      .set(authHeader(fixture.owner.accessToken))
      .send({ client_id: "", entry_ids: [entry.id], hourly_rate: 80 })
      .expect(400);
    expect(missingClient.body.error).toMatch(/client is required/i);

    const archived = await createClient("Archived Co");
    await agent
      .patch(`/api/workspaces/${fixture.id}/clients/${archived.id}`)
      .set(authHeader(fixture.owner.accessToken))
      .send({ status: "archived" })
      .expect(200);

    const archivedInvoice = await agent
      .post(`/api/workspaces/${fixture.id}/billing/invoices`)
      .set(authHeader(fixture.owner.accessToken))
      .send({ client_id: archived.id, entry_ids: [entry.id], hourly_rate: 80 })
      .expect(400);
    expect(archivedInvoice.body.error).toMatch(/archived client/i);
  });

  it("records payment with proof of payment", async () => {
    const entry = await logTime(2, "2026-04-08");
    await agent
      .post(`/api/workspaces/${fixture.id}/time-entries/${entry.id}/review`)
      .set(authHeader(fixture.owner.accessToken))
      .send({ status: "accepted" })
      .expect(200);
    const client = await createClient("Proof Client", 90);
    const created = await agent
      .post(`/api/workspaces/${fixture.id}/billing/invoices`)
      .set(authHeader(fixture.owner.accessToken))
      .send({ client_id: client.id, entry_ids: [entry.id], hourly_rate: 90 })
      .expect(201);
    const invoiceId = created.body.invoice.id as string;

    await agent
      .get(`/api/workspaces/${fixture.id}/billing/invoices/${invoiceId}/proof`)
      .set(authHeader(fixture.owner.accessToken))
      .expect(404);

    const invalidProof = await agent
      .post(`/api/workspaces/${fixture.id}/billing/invoices/${invoiceId}/pay`)
      .set(authHeader(fixture.owner.accessToken))
      .field("note", "bad file")
      .attach("proof", Buffer.from("not-an-image"), { filename: "notes.txt", contentType: "text/plain" })
      .expect(400);
    expect(invalidProof.body.error).toMatch(/PDF or image/i);

    const paid = await agent
      .post(`/api/workspaces/${fixture.id}/billing/invoices/${invoiceId}/pay`)
      .set(authHeader(fixture.owner.accessToken))
      .field("note", "Wire 4401")
      .attach("proof", Buffer.from("%PDF-1.4 receipt"), { filename: "receipt.pdf", contentType: "application/pdf" })
      .expect(200);
    expect(paid.body.invoice.status).toBe("paid");
    expect(paid.body.invoice.payment_note).toBe("Wire 4401");
    expect(paid.body.invoice.payment_proof).toEqual({
      filename: "receipt.pdf",
      mime_type: "application/pdf",
      size: Buffer.from("%PDF-1.4 receipt").length,
    });
    expect(paid.body.invoice.payment_proof_path).toBeUndefined();

    const proof = await agent
      .get(`/api/workspaces/${fixture.id}/billing/invoices/${invoiceId}/proof`)
      .set(authHeader(fixture.owner.accessToken))
      .buffer(true)
      .expect(200);
    expect(proof.headers["content-type"]).toMatch(/pdf/);
    expect(Buffer.from(proof.body).toString()).toContain("%PDF-1.4");

    const updated = await agent
      .post(`/api/workspaces/${fixture.id}/billing/invoices/${invoiceId}/pay`)
      .set(authHeader(fixture.owner.accessToken))
      .field("note", "Updated receipt")
      .attach("proof", Buffer.from("fake-png"), { filename: "slip.png", contentType: "image/png" })
      .expect(200);
    expect(updated.body.invoice.payment_note).toBe("Updated receipt");
    expect(updated.body.invoice.payment_proof.filename).toBe("slip.png");

    await agent
      .patch(`/api/workspaces/${fixture.id}/billing/invoices/${invoiceId}`)
      .set(authHeader(fixture.owner.accessToken))
      .send({ status: "void" })
      .expect(200);

    await agent
      .post(`/api/workspaces/${fixture.id}/billing/invoices/${invoiceId}/pay`)
      .set(authHeader(fixture.owner.accessToken))
      .field("note", "too late")
      .expect(400);

    await agent
      .post(`/api/workspaces/${fixture.id}/billing/invoices/00000000-0000-4000-8000-000000000099/pay`)
      .set(authHeader(fixture.owner.accessToken))
      .field("note", "missing")
      .expect(404);
  });
});
