import { createApiAgent, authHeader } from "../helpers/apiAgent.js";
import { addWorkspaceMember, createTestUser, createWorkspaceFixture, type WorkspaceFixture } from "../setup/fixtures.js";

describe("client portal API", () => {
  const agent = createApiAgent();
  let fixture: WorkspaceFixture;
  let taskId: string;
  let clientId: string;
  let otherClientId: string;
  let invoiceId: string;
  let otherInvoiceId: string;
  let entryId: string;

  beforeEach(async () => {
    fixture = createWorkspaceFixture("portal");
    const taskRes = await agent
      .post(`/api/workspaces/${fixture.id}/tasks`)
      .set(authHeader(fixture.owner.accessToken))
      .send({ title: "Portal billable work" })
      .expect(201);
    taskId = taskRes.body.task.id as string;

    const entryRes = await agent
      .post(`/api/workspaces/${fixture.id}/time-entries`)
      .set(authHeader(fixture.owner.accessToken))
      .send({
        entity_type: "task",
        entity_id: taskId,
        work_date: "2026-05-01",
        hours: 2,
        description: "Client work",
      })
      .expect(201);
    entryId = entryRes.body.entry.id as string;

    await agent
      .post(`/api/workspaces/${fixture.id}/time-entries/review`)
      .set(authHeader(fixture.owner.accessToken))
      .send({ entry_ids: [entryId], status: "accepted" })
      .expect(200);

    const clientRes = await agent
      .post(`/api/workspaces/${fixture.id}/clients`)
      .set(authHeader(fixture.owner.accessToken))
      .send({ name: "Northwind Portal", email: "ap@northwind.test", hourly_rate: 100 })
      .expect(201);
    clientId = clientRes.body.client.id as string;

    const otherClientRes = await agent
      .post(`/api/workspaces/${fixture.id}/clients`)
      .set(authHeader(fixture.owner.accessToken))
      .send({ name: "Harbor Portal", email: "ap@harbor.test", hourly_rate: 90 })
      .expect(201);
    otherClientId = otherClientRes.body.client.id as string;

    const invoiceRes = await agent
      .post(`/api/workspaces/${fixture.id}/billing/invoices`)
      .set(authHeader(fixture.owner.accessToken))
      .send({ client_id: clientId, entry_ids: [entryId], hourly_rate: 100 })
      .expect(201);
    invoiceId = invoiceRes.body.invoice.id as string;

    const extraTask = await agent
      .post(`/api/workspaces/${fixture.id}/tasks`)
      .set(authHeader(fixture.owner.accessToken))
      .send({ title: "Other client work" })
      .expect(201);
    const extraEntry = await agent
      .post(`/api/workspaces/${fixture.id}/time-entries`)
      .set(authHeader(fixture.owner.accessToken))
      .send({
        entity_type: "task",
        entity_id: extraTask.body.task.id,
        work_date: "2026-05-02",
        hours: 1,
        description: "Harbor work",
      })
      .expect(201);
    await agent
      .post(`/api/workspaces/${fixture.id}/time-entries/review`)
      .set(authHeader(fixture.owner.accessToken))
      .send({ entry_ids: [extraEntry.body.entry.id], status: "accepted" })
      .expect(200);
    const otherInvoice = await agent
      .post(`/api/workspaces/${fixture.id}/billing/invoices`)
      .set(authHeader(fixture.owner.accessToken))
      .send({ client_id: otherClientId, entry_ids: [extraEntry.body.entry.id], hourly_rate: 90 })
      .expect(201);
    otherInvoiceId = otherInvoice.body.invoice.id as string;
  });

  it("lets owners grant portal access and scopes the client to their tasks, invoices, and timesheets", async () => {
    const portalUser = createTestUser("pat");
    const link = await agent
      .post(`/api/workspaces/${fixture.id}/clients/${clientId}/portal-access`)
      .set(authHeader(fixture.owner.accessToken))
      .send({ email: portalUser.email })
      .expect(201);
    expect(link.body.contact.user_id).toBe(portalUser.id);
    expect(link.body.contact.client_id).toBe(clientId);

    const profile = await agent
      .get(`/api/workspaces/${fixture.id}/portal`)
      .set(authHeader(portalUser.accessToken))
      .expect(200);
    expect(profile.body.portal.is_client).toBe(true);
    expect(profile.body.portal.clients).toHaveLength(1);
    expect(profile.body.portal.clients[0].id).toBe(clientId);

    const tasks = await agent
      .get(`/api/workspaces/${fixture.id}/tasks`)
      .set(authHeader(portalUser.accessToken))
      .expect(200);
    expect(tasks.body.tasks).toHaveLength(0);

    const created = await agent
      .post(`/api/workspaces/${fixture.id}/tasks`)
      .set(authHeader(portalUser.accessToken))
      .send({ title: "Need a status update" })
      .expect(201);
    expect(created.body.task.title).toBe("Need a status update");

    const hidden = await agent
      .get(`/api/tasks/${taskId}`)
      .set(authHeader(portalUser.accessToken))
      .expect(404);
    expect(hidden.body.error).toBeDefined();

    const invoices = await agent
      .get(`/api/workspaces/${fixture.id}/billing/invoices`)
      .set(authHeader(portalUser.accessToken))
      .expect(200);
    expect(invoices.body.invoices).toHaveLength(1);
    expect(invoices.body.invoices[0].id).toBe(invoiceId);

    await agent
      .get(`/api/workspaces/${fixture.id}/billing/invoices/${otherInvoiceId}`)
      .set(authHeader(portalUser.accessToken))
      .expect(403);

    const unbilled = await agent
      .get(`/api/workspaces/${fixture.id}/billing/unbilled`)
      .set(authHeader(portalUser.accessToken))
      .expect(200);
    expect(unbilled.body.entries).toHaveLength(0);

    const timesheets = await agent
      .get(`/api/workspaces/${fixture.id}/time-entries`)
      .set(authHeader(portalUser.accessToken))
      .expect(200);
    expect(timesheets.body.entries.some((row: { id: string }) => row.id === entryId)).toBe(true);

    const paid = await agent
      .post(`/api/workspaces/${fixture.id}/billing/invoices/${invoiceId}/pay`)
      .set(authHeader(portalUser.accessToken))
      .field("note", "Paid by bank transfer")
      .expect(200);
    expect(paid.body.invoice.status).toBe("paid");
    expect(paid.body.invoice.payment_note).toBe("Paid by bank transfer");
  });

  it("blocks developers from granting portal access and blocks clients from creating invoices", async () => {
    const developer = addWorkspaceMember(fixture.id, "developer");
    const portalUser = createTestUser("guestc");

    await agent
      .post(`/api/workspaces/${fixture.id}/clients/${clientId}/portal-access`)
      .set(authHeader(developer.accessToken))
      .send({ email: portalUser.email })
      .expect(403);

    await agent
      .post(`/api/workspaces/${fixture.id}/clients/${clientId}/portal-access`)
      .set(authHeader(fixture.owner.accessToken))
      .send({ email: portalUser.email })
      .expect(201);

    await agent
      .post(`/api/workspaces/${fixture.id}/billing/invoices`)
      .set(authHeader(portalUser.accessToken))
      .send({ client_id: clientId, entry_ids: [entryId], hourly_rate: 100 })
      .expect(403);
  });
});
