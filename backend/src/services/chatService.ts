import fs from "fs";
import path from "path";
import { db } from "../db.js";
import { getMembership, isWorkspaceOwner, requirePermission } from "./authorization.js";
import { getWorkspaceStorageDir } from "./workspacePaths.js";
import { validateDescription, validateTitle } from "../validation/common.js";
import { assertValid } from "../validation/errors.js";

export type ChatConversationKind = "team" | "group" | "direct";
export type ChatMessageKind = "text" | "voice" | "system";

export interface ChatConversation {
  id: string;
  workspace_id: string;
  kind: ChatConversationKind;
  team_id: string | null;
  title: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
}

export interface ChatConversationListItem extends ChatConversation {
  display_title: string;
  member_count: number;
  last_message_body: string | null;
  last_message_at: string | null;
}

export interface ChatMessage {
  id: string;
  conversation_id: string;
  sender_id: string;
  kind: ChatMessageKind;
  body: string;
  voice_path: string | null;
  voice_mime: string | null;
  voice_duration_ms: number | null;
  created_at: string;
  username?: string;
}

const VOICE_MAX_BYTES = 10 * 1024 * 1024;
const VOICE_MIMES = new Set(["audio/webm", "audio/ogg", "audio/mpeg", "audio/mp4", "audio/wav", "audio/x-wav"]);

function conversationRow(id: string): ChatConversation | undefined {
  return db.prepare("SELECT * FROM chat_conversations WHERE id = ?").get(id) as ChatConversation | undefined;
}

export function isUserInTeam(userId: string, teamId: string): boolean {
  const row = db.prepare(`
    SELECT 1 FROM team_members tm
    INNER JOIN workspace_members m ON m.id = tm.member_id
    WHERE tm.team_id = ? AND m.user_id = ?
  `).get(teamId, userId);
  return Boolean(row);
}

export function assertConversationAccess(userId: string, conversationId: string): ChatConversation {
  const conv = conversationRow(conversationId);
  if (!conv) throw new Error("Conversation not found");
  requirePermission(userId, conv.workspace_id, "message.view");

  if (conv.kind === "team" && conv.team_id) {
    if (!isUserInTeam(userId, conv.team_id) && !isWorkspaceOwner(userId, conv.workspace_id)) {
      throw new Error("You are not a member of this team channel");
    }
    return conv;
  }

  const member = db.prepare(`
    SELECT 1 FROM chat_conversation_members WHERE conversation_id = ? AND user_id = ?
  `).get(conversationId, userId);
  if (!member) throw new Error("You are not a member of this conversation");
  return conv;
}

function syncTeamChannelMembers(conversationId: string, teamId: string): void {
  const users = db.prepare(`
    SELECT m.user_id FROM team_members tm
    INNER JOIN workspace_members m ON m.id = tm.member_id
    WHERE tm.team_id = ?
  `).all(teamId) as { user_id: string }[];

  const insert = db.prepare(`
    INSERT OR IGNORE INTO chat_conversation_members (conversation_id, user_id) VALUES (?, ?)
  `);
  for (const { user_id } of users) {
    insert.run(conversationId, user_id);
  }
}

export function ensureTeamConversation(
  userId: string,
  workspaceId: string,
  teamId: string
): ChatConversation {
  requirePermission(userId, workspaceId, "message.view");
  if (!isUserInTeam(userId, teamId)) throw new Error("Join the team to open its channel");

  const team = db.prepare(`
    SELECT id, name FROM workspace_teams WHERE id = ? AND workspace_id = ?
  `).get(teamId, workspaceId) as { id: string; name: string } | undefined;
  if (!team) throw new Error("Team not found");

  const existing = db.prepare(`
    SELECT * FROM chat_conversations WHERE workspace_id = ? AND team_id = ?
  `).get(workspaceId, teamId) as ChatConversation | undefined;

  if (existing) {
    syncTeamChannelMembers(existing.id, teamId);
    return existing;
  }

  const id = crypto.randomUUID();
  db.prepare(`
    INSERT INTO chat_conversations (id, workspace_id, kind, team_id, title, created_by)
    VALUES (?, ?, 'team', ?, ?, ?)
  `).run(id, workspaceId, teamId, team.name, userId);

  syncTeamChannelMembers(id, teamId);
  db.prepare(`
    INSERT INTO chat_messages (id, conversation_id, sender_id, kind, body)
    VALUES (?, ?, ?, 'system', ?)
  `).run(crypto.randomUUID(), id, userId, `Team channel for ${team.name} is ready.`);

  return conversationRow(id)!;
}

export function createGroupConversation(
  userId: string,
  workspaceId: string,
  data: { title: string; member_user_ids: string[] }
): ChatConversation {
  requirePermission(userId, workspaceId, "message.create_group");
  const title = validateTitle(data.title, "Group name");
  const memberIds = [...new Set(data.member_user_ids.filter(Boolean))];
  if (!memberIds.includes(userId)) memberIds.push(userId);
  assertValid(memberIds.length >= 2, "A group needs at least two members");

  for (const memberId of memberIds) {
    if (!getMembership(memberId, workspaceId)) throw new Error("All members must be in the workspace");
  }

  const id = crypto.randomUUID();
  db.prepare(`
    INSERT INTO chat_conversations (id, workspace_id, kind, title, created_by)
    VALUES (?, ?, 'group', ?, ?)
  `).run(id, workspaceId, title, userId);

  const insert = db.prepare(`
    INSERT INTO chat_conversation_members (conversation_id, user_id) VALUES (?, ?)
  `);
  for (const memberId of memberIds) insert.run(id, memberId);

  return conversationRow(id)!;
}

export function getOrCreateDirectConversation(
  userId: string,
  workspaceId: string,
  peerUserId: string
): ChatConversation {
  requirePermission(userId, workspaceId, "message.send");
  if (userId === peerUserId) throw new Error("Cannot message yourself");
  if (!getMembership(peerUserId, workspaceId)) throw new Error("User is not in this workspace");

  const pair = [userId, peerUserId].sort();
  const rows = db.prepare(`
    SELECT c.* FROM chat_conversations c
    INNER JOIN chat_conversation_members a ON a.conversation_id = c.id AND a.user_id = ?
    INNER JOIN chat_conversation_members b ON b.conversation_id = c.id AND b.user_id = ?
    WHERE c.workspace_id = ? AND c.kind = 'direct'
  `).all(pair[0], pair[1], workspaceId) as ChatConversation[];

  const match = rows.find((conv) => {
    const members = db.prepare(`
      SELECT user_id FROM chat_conversation_members WHERE conversation_id = ?
    `).all(conv.id) as { user_id: string }[];
    return members.length === 2 && members.every((m) => pair.includes(m.user_id));
  });

  if (match) return match;

  const id = crypto.randomUUID();
  db.prepare(`
    INSERT INTO chat_conversations (id, workspace_id, kind, created_by)
    VALUES (?, ?, 'direct', ?)
  `).run(id, workspaceId, userId);

  const insert = db.prepare(`INSERT INTO chat_conversation_members (conversation_id, user_id) VALUES (?, ?)`);
  insert.run(id, pair[0]);
  insert.run(id, pair[1]);

  return conversationRow(id)!;
}

export function listConversations(userId: string, workspaceId: string): ChatConversationListItem[] {
  requirePermission(userId, workspaceId, "message.view");

  const teams = db.prepare(`
    SELECT t.id, t.name FROM workspace_teams t
    INNER JOIN team_members tm ON tm.team_id = t.id
    INNER JOIN workspace_members m ON m.id = tm.member_id AND m.user_id = ?
    WHERE t.workspace_id = ?
  `).all(userId, workspaceId) as { id: string; name: string }[];

  for (const team of teams) {
    try {
      ensureTeamConversation(userId, workspaceId, team.id);
    } catch {
      // skip inaccessible teams
    }
  }

  const conversations = db.prepare(`
    SELECT DISTINCT c.*
    FROM chat_conversations c
    INNER JOIN chat_conversation_members cm ON cm.conversation_id = c.id
    WHERE c.workspace_id = ? AND cm.user_id = ?
    ORDER BY c.updated_at DESC
  `).all(workspaceId, userId) as ChatConversation[];

  return conversations.map((conv) => {
    const memberCount = (
      db.prepare(`SELECT COUNT(*) AS c FROM chat_conversation_members WHERE conversation_id = ?`).get(conv.id) as {
        c: number;
      }
    ).c;

    const last = db.prepare(`
      SELECT body, created_at FROM chat_messages
      WHERE conversation_id = ? ORDER BY created_at DESC LIMIT 1
    `).get(conv.id) as { body: string; created_at: string } | undefined;

    let displayTitle = conv.title ?? "Conversation";
    if (conv.kind === "direct") {
      const other = db.prepare(`
        SELECT u.username FROM chat_conversation_members cm
        INNER JOIN users u ON u.id = cm.user_id
        WHERE cm.conversation_id = ? AND cm.user_id != ?
        LIMIT 1
      `).get(conv.id, userId) as { username: string } | undefined;
      displayTitle = other?.username ?? "Direct message";
    } else if (conv.kind === "team" && conv.team_id) {
      const team = db.prepare(`SELECT name FROM workspace_teams WHERE id = ?`).get(conv.team_id) as
        | { name: string }
        | undefined;
      displayTitle = team?.name ? `${team.name} (team)` : "Team channel";
    }

    return {
      ...conv,
      display_title: displayTitle,
      member_count: memberCount,
      last_message_body: last?.body ?? null,
      last_message_at: last?.created_at ?? null,
    };
  });
}

export function listMessages(
  userId: string,
  conversationId: string,
  limit = 100
): ChatMessage[] {
  const conv = assertConversationAccess(userId, conversationId);
  requirePermission(userId, conv.workspace_id, "message.view");

  return db.prepare(`
    SELECT m.*, u.username
    FROM chat_messages m
    INNER JOIN users u ON u.id = m.sender_id
    WHERE m.conversation_id = ?
    ORDER BY m.created_at ASC
    LIMIT ?
  `).all(conversationId, limit) as ChatMessage[];
}

export function sendTextMessage(userId: string, conversationId: string, body: string): ChatMessage {
  const conv = assertConversationAccess(userId, conversationId);
  requirePermission(userId, conv.workspace_id, "message.send");
  const text = validateDescription(body, 8000);
  assertValid(text.trim().length > 0, "Message cannot be empty");

  const id = crypto.randomUUID();
  db.prepare(`
    INSERT INTO chat_messages (id, conversation_id, sender_id, kind, body)
    VALUES (?, ?, ?, 'text', ?)
  `).run(id, conversationId, userId, text.trim());

  db.prepare(`UPDATE chat_conversations SET updated_at = datetime('now') WHERE id = ?`).run(conversationId);

  return db.prepare(`
    SELECT m.*, u.username FROM chat_messages m
    INNER JOIN users u ON u.id = m.sender_id WHERE m.id = ?
  `).get(id) as ChatMessage;
}

export function sendVoiceMessage(
  userId: string,
  conversationId: string,
  data: { buffer: Buffer; mimeType: string; durationMs?: number; originalName?: string }
): ChatMessage {
  const conv = assertConversationAccess(userId, conversationId);
  requirePermission(userId, conv.workspace_id, "message.send");
  if (data.buffer.length > VOICE_MAX_BYTES) throw new Error("Voice note must be at most 10 MB");
  const mime = data.mimeType.split(";")[0].trim().toLowerCase();
  if (!VOICE_MIMES.has(mime)) throw new Error("Unsupported audio format");

  const dir = path.join(getWorkspaceStorageDir(conv.workspace_id), "chat-voice", conversationId);
  fs.mkdirSync(dir, { recursive: true });
  const ext = mime.includes("webm") ? "webm" : mime.includes("ogg") ? "ogg" : mime.includes("mpeg") ? "mp3" : "audio";
  const fileName = `${crypto.randomUUID()}.${ext}`;
  const stored = path.join(dir, fileName);
  fs.writeFileSync(stored, data.buffer);

  const id = crypto.randomUUID();
  const label = data.durationMs ? `Voice note (${Math.round(data.durationMs / 1000)}s)` : "Voice note";
  db.prepare(`
    INSERT INTO chat_messages (id, conversation_id, sender_id, kind, body, voice_path, voice_mime, voice_duration_ms)
    VALUES (?, ?, ?, 'voice', ?, ?, ?, ?)
  `).run(id, conversationId, userId, label, stored, mime, data.durationMs ?? null);

  db.prepare(`UPDATE chat_conversations SET updated_at = datetime('now') WHERE id = ?`).run(conversationId);

  return db.prepare(`
    SELECT m.*, u.username FROM chat_messages m
    INNER JOIN users u ON u.id = m.sender_id WHERE m.id = ?
  `).get(id) as ChatMessage;
}

export function readVoiceMessage(
  userId: string,
  conversationId: string,
  messageId: string
): { buffer: Buffer; mimeType: string; filename: string } {
  const conv = assertConversationAccess(userId, conversationId);
  const row = db.prepare(`
    SELECT * FROM chat_messages WHERE id = ? AND conversation_id = ? AND kind = 'voice'
  `).get(messageId, conversationId) as ChatMessage | undefined;
  if (!row?.voice_path) throw new Error("Voice message not found");
  if (!fs.existsSync(row.voice_path)) throw new Error("Voice file missing on disk");
  return {
    buffer: fs.readFileSync(row.voice_path),
    mimeType: row.voice_mime || "audio/webm",
    filename: path.basename(row.voice_path),
  };
}

export function listConversationMemberUserIds(conversationId: string): string[] {
  const conv = conversationRow(conversationId);
  if (!conv) return [];
  if (conv.kind === "team" && conv.team_id) {
    syncTeamChannelMembers(conversationId, conv.team_id);
  }
  const rows = db.prepare(`
    SELECT user_id FROM chat_conversation_members WHERE conversation_id = ?
  `).all(conversationId) as { user_id: string }[];
  return rows.map((r) => r.user_id);
}