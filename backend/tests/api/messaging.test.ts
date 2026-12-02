import { createApiAgent, authHeader } from "../helpers/apiAgent.js";
import { addWorkspaceMember, createWorkspaceFixture } from "../setup/fixtures.js";

function wsPath(workspaceId: string, suffix: string): string {
  return `/api/workspaces/${workspaceId}${suffix}`;
}

describe("messaging", () => {
  const agent = createApiAgent();

  it("supports team channel, direct chat, text messages, and voice upload", async () => {
    const fixture = createWorkspaceFixture("msg");
    const peer = addWorkspaceMember(fixture.id, "developer");

    const membersRes = await agent
      .get(wsPath(fixture.id, "/members"))
      .set(authHeader(fixture.owner.accessToken))
      .expect(200);
    const ownerMemberRow = membersRes.body.members.find(
      (m: { user_id: string }) => m.user_id === fixture.owner.id
    );
    const peerMemberRow = membersRes.body.members.find((m: { user_id: string }) => m.user_id === peer.id);

    const teamRes = await agent
      .post(wsPath(fixture.id, "/teams"))
      .set(authHeader(fixture.owner.accessToken))
      .send({ name: "Chat Team" })
      .expect(201);
    const teamId = teamRes.body.team.id as string;

    await agent
      .post(wsPath(fixture.id, `/teams/${teamId}/members`))
      .set(authHeader(fixture.owner.accessToken))
      .send({ member_id: ownerMemberRow.id })
      .expect(200);

    const teamChatRes = await agent
      .post(wsPath(fixture.id, `/messaging/conversations/team/${teamId}`))
      .set(authHeader(fixture.owner.accessToken))
      .expect(200);
    const teamConvId = teamChatRes.body.conversation.id as string;

    const directRes = await agent
      .post(wsPath(fixture.id, "/messaging/conversations/direct"))
      .set(authHeader(fixture.owner.accessToken))
      .send({ peer_user_id: peer.id })
      .expect(200);
    const directConvId = directRes.body.conversation.id as string;

    await agent
      .post(wsPath(fixture.id, `/messaging/conversations/${teamConvId}/messages`))
      .set(authHeader(fixture.owner.accessToken))
      .send({ body: "Hello team" })
      .expect(201);

    const peerTeamMsg = await agent
      .post(wsPath(fixture.id, `/messaging/conversations/team/${teamId}`))
      .set(authHeader(peer.accessToken))
      .expect(400);
    expect(peerTeamMsg.body.error).toMatch(/Join the team/i);

    await agent
      .post(wsPath(fixture.id, `/teams/${teamId}/members`))
      .set(authHeader(fixture.owner.accessToken))
      .send({ member_id: peerMemberRow.id })
      .expect(200);

    const groupRes = await agent
      .post(wsPath(fixture.id, "/messaging/conversations/group"))
      .set(authHeader(fixture.owner.accessToken))
      .send({ title: "Project sync", member_user_ids: [peer.id] })
      .expect(201);
    const groupConvId = groupRes.body.conversation.id as string;

    const listRes = await agent
      .get(wsPath(fixture.id, "/messaging/conversations"))
      .set(authHeader(peer.accessToken))
      .expect(200);
    const ids = (listRes.body.conversations as { id: string }[]).map((c) => c.id);
    expect(ids).toEqual(expect.arrayContaining([teamConvId, directConvId, groupConvId]));

    const dmRes = await agent
      .post(wsPath(fixture.id, `/messaging/conversations/${directConvId}/messages`))
      .set(authHeader(peer.accessToken))
      .send({ body: "Hi there" })
      .expect(201);
    expect(dmRes.body.message.body).toBe("Hi there");

    const historyRes = await agent
      .get(wsPath(fixture.id, `/messaging/conversations/${directConvId}/messages`))
      .set(authHeader(fixture.owner.accessToken))
      .expect(200);
    expect(historyRes.body.messages.length).toBeGreaterThanOrEqual(1);

    const voiceRes = await agent
      .post(wsPath(fixture.id, `/messaging/conversations/${directConvId}/voice`))
      .set(authHeader(fixture.owner.accessToken))
      .attach("audio", Buffer.from("fake-audio-bytes"), {
        filename: "note.webm",
        contentType: "audio/webm",
      })
      .field("duration_ms", "1200")
      .expect(201);
    const voiceMsgId = voiceRes.body.message.id as string;

    const voiceGet = await agent
      .get(wsPath(fixture.id, `/messaging/conversations/${directConvId}/messages/${voiceMsgId}/voice`))
      .set(authHeader(peer.accessToken))
      .expect(200);
    expect(voiceGet.headers["content-type"]).toMatch(/audio/i);
  });
});