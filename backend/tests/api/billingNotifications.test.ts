import { createApiAgent, authHeader } from "../helpers/apiAgent.js";
import { addWorkspaceMember, createWorkspaceFixture, type WorkspaceFixture } from "../setup/fixtures.js";
import { db } from "../../src/db.js";
import { listNotifications } from "../../src/services/notifications.js";

describe("billing notifications and activity", () => {
  const agent = createApiAgent();
  let fixture: WorkspaceFixture;
  let taskId: string;
  let developer: ReturnType<typeof addWorkspaceMember>;

  beforeEach(async () => {
    fixture = createWorkspaceFixture("billnotif");
    developer = addWorkspaceMember(fixture.id, "developer");
    const taskRes = await agent
      .post(`/api/workspaces/${fixture.id}/tasks`)
      .set(authHeader(fixture.owner.accessToken))
      .send({ title: "Billable work", workspace_id: fixture.id })
      .expect(201);
    taskId = taskRes.body.task.id as string;
  });

  async function logTime(userToken: string, hours = 2, date = "2026-05-01") {
    const res = await agent
      .post(`/api/workspaces/${fixture.id}/time-entries`)
      .set(authHeader(userToken))
      .send({
        entity_type: "task",
        entity_id: taskId,
        work_date: date,
        hours,
        description: "Work",
      })
      .expect(201);
    return res.body.entry.id as string;
  }

  it("notifies the logger when hours are accepted and logs invoice activity", async () => {
    const entryId = await logTime(developer.accessToken);
    await agent
      .post(`/api/workspaces/${fixture.id}/time-entries/review`)
      .set(authHeader(fixture.owner.accessToken))
      .send({ entry_ids: [entryId], status: "accepted" })
      .expect(200);

    const devNotifs = listNotifications(developer.id).filter((n) => n.title === "Hours accepted");
    expect(devNotifs.length).toBeGreaterThan(0);

    const clientRes = await agent
      .post(`/api/workspaces/${fixture.id}/clients`)
      .set(authHeader(fixture.owner.accessToken))
      .send({ name: "NotifyCo", email: "billing@notify.test", hourly_rate: 100 })
      .expect(201);
    const clientId = clientRes.body.client.id as string;
    const admin = addWorkspaceMember(fixture.id, "admin");

    const invoiceRes = await agent
      .post(`/api/workspaces/${fixture.id}/billing/invoices`)
      .set(authHeader(fixture.owner.accessToken))
      .send({ client_id: clientId, entry_ids: [entryId], hourly_rate: 100 })
      .expect(201);
    const invoiceId = invoiceRes.body.invoice.id as string;

    const staffNotifs = listNotifications(admin.id).filter((n) => n.title === "New invoice");
    expect(staffNotifs.length).toBeGreaterThan(0);

    const row = db.prepare(`
      SELECT entity_type, action FROM activity_logs
      WHERE entity_id = ? AND action = 'invoice_created'
    `).get(invoiceId) as { entity_type: string; action: string };
    expect(row.entity_type).toBe("invoice");
    expect(row.action).toBe("invoice_created");
  });

  it("sends one assignment notification per new assignee", async () => {
    const other = addWorkspaceMember(fixture.id, "developer");
    const taskRes = await agent
      .post(`/api/workspaces/${fixture.id}/tasks`)
      .set(authHeader(fixture.owner.accessToken))
      .send({
        title: "Multi assign",
        workspace_id: fixture.id,
        assignee_ids: [developer.id, other.id],
      })
      .expect(201);

    const assignNotifs = listNotifications(developer.id).filter(
      (n) => n.type === "assignment" && n.entity_id === taskRes.body.task.id
    );
    expect(assignNotifs).toHaveLength(1);
    const otherNotifs = listNotifications(other.id).filter(
      (n) => n.type === "assignment" && n.entity_id === taskRes.body.task.id
    );
    expect(otherNotifs).toHaveLength(1);
  });
});