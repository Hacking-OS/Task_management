import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useAuth } from "../../context/AuthContext";
import { useMembers } from "../../context/MembersContext";
import { usePermissions } from "../../context/PermissionsContext";
import { useSocket } from "../../context/SocketContext";
import { useToast } from "../../context/ToastContext";
import { useWorkspace } from "../../context/WorkspaceContext";
import { useCallSession, type CallType } from "../../hooks/useCallSession";
import { api } from "../../services/api";
import type { ChatConversation, ChatMessage } from "../../models/types";
import { PageHeader } from "../../shared/PageHeader";
import { EmptyState, ErrorState } from "../../shared/StateBox";
import { TablePageSkeleton } from "../../shared/Skeleton";
import { emitChatTyping, subscribeChat, unsubscribeChat } from "../../utils/chatSocket";

function kindLabel(kind: ChatConversation["kind"]): string {
  if (kind === "team") return "Team";
  if (kind === "group") return "Group";
  return "Direct";
}

export function MessagesPage() {
  const { token, user } = useAuth();
  const { activeWorkspace } = useWorkspace();
  const { members } = useMembers();
  const { hasPermission } = usePermissions();
  const { socket, connected } = useSocket();
  const toast = useToast();
  const [searchParams, setSearchParams] = useSearchParams();

  const wsId = activeWorkspace?.id;
  const canSend = hasPermission("message.send");
  const canCall = hasPermission("message.call");
  const canCreateGroup = hasPermission("message.create_group");

  const [conversations, setConversations] = useState<ChatConversation[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [draft, setDraft] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [typingUser, setTypingUser] = useState<string | null>(null);
  const [recording, setRecording] = useState(false);
  const [groupOpen, setGroupOpen] = useState(false);
  const [groupTitle, setGroupTitle] = useState("");
  const [groupMemberIds, setGroupMemberIds] = useState<string[]>([]);
  const [peerPick, setPeerPick] = useState("");

  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const recordStartedRef = useRef<number>(0);
  const listEndRef = useRef<HTMLDivElement | null>(null);

  const activeConversation = useMemo(
    () => conversations.find((c) => c.id === activeId) ?? null,
    [conversations, activeId]
  );

  const {
    incoming,
    localStream,
    remoteStream,
    startCall,
    acceptCall,
    endCall,
    activeCallId,
  } = useCallSession({
    socket,
    userId: user?.id,
    conversationId: activeId,
    canCall,
  });

  const loadConversations = useCallback(async () => {
    if (!token || !wsId) return;
    setLoading(true);
    setError("");
    try {
      const { conversations: items } = await api.listChatConversations(token, wsId);
      setConversations(items);
      if (!activeId && items.length > 0) setActiveId(items[0].id);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, [token, wsId, activeId]);

  const loadMessages = useCallback(async () => {
    if (!token || !wsId || !activeId) return;
    try {
      const { messages: items } = await api.listChatMessages(token, wsId, activeId);
      setMessages(items);
    } catch (err) {
      toast.fromError(err, "Could not load messages");
    }
  }, [activeId, toast, token, wsId]);

  useEffect(() => {
    void loadConversations();
  }, [loadConversations]);

  useEffect(() => {
    const teamId = searchParams.get("team");
    if (!token || !wsId || !teamId) return;
    let cancelled = false;
    void api.openTeamChat(token, wsId, teamId).then(({ conversation }) => {
      if (cancelled) return;
      setConversations((prev) => [conversation, ...prev.filter((c) => c.id !== conversation.id)]);
      setActiveId(conversation.id);
      setSearchParams({}, { replace: true });
    }).catch((err) => toast.fromError(err, "Could not open team chat"));
    return () => {
      cancelled = true;
    };
  }, [searchParams, setSearchParams, token, toast, wsId]);

  useEffect(() => {
    void loadMessages();
  }, [loadMessages]);

  useEffect(() => {
    listEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages.length]);

  useEffect(() => {
    if (!socket || !connected || !activeId) return;
    let cancelled = false;
    void subscribeChat(socket, activeId).then((ack) => {
      if (!ack.ok && !cancelled) toast.error(ack.error ?? "Could not join chat channel");
    });
    const onMessage = (payload: { conversationId: string; message: ChatMessage }) => {
      if (payload.conversationId !== activeId) return;
      setMessages((prev) => [...prev, payload.message]);
      setConversations((prev) =>
        prev.map((c) =>
          c.id === payload.conversationId
            ? {
                ...c,
                last_message_body: payload.message.body,
                last_message_at: payload.message.created_at,
              }
            : c
        )
      );
    };
    const onTyping = (payload: { conversationId: string; userId: string; typing: boolean }) => {
      if (payload.conversationId !== activeId || payload.userId === user?.id) return;
      setTypingUser(payload.typing ? payload.userId : null);
    };
    socket.on("chat:message", onMessage);
    socket.on("chat:typing", onTyping);
    return () => {
      cancelled = true;
      unsubscribeChat(socket, activeId);
      socket.off("chat:message", onMessage);
      socket.off("chat:typing", onTyping);
    };
  }, [activeId, connected, socket, toast, user?.id]);

  const sendText = async () => {
    if (!token || !wsId || !activeId || !draft.trim()) return;
    try {
      const { message } = await api.sendChatMessage(token, wsId, activeId, draft.trim());
      setMessages((prev) => [...prev, message]);
      setDraft("");
    } catch (err) {
      toast.fromError(err, "Could not send message");
    }
  };

  const onDraftChange = (value: string) => {
    setDraft(value);
    if (socket && activeId && canSend) emitChatTyping(socket, activeId, value.length > 0);
  };

  const startVoiceNote = async () => {
    if (!canSend || recording) return;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const recorder = new MediaRecorder(stream);
      chunksRef.current = [];
      recorderRef.current = recorder;
      recordStartedRef.current = Date.now();
      recorder.ondataavailable = (e) => {
        if (e.data.size > 0) chunksRef.current.push(e.data);
      };
      recorder.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        if (!token || !wsId || !activeId) return;
        const blob = new Blob(chunksRef.current, { type: recorder.mimeType || "audio/webm" });
        const durationMs = Date.now() - recordStartedRef.current;
        try {
          const { message } = await api.sendChatVoiceNote(token, wsId, activeId, blob, durationMs);
          setMessages((prev) => [...prev, message]);
        } catch (err) {
          toast.fromError(err, "Could not send voice note");
        }
      };
      recorder.start();
      setRecording(true);
    } catch {
      toast.error("Microphone access is required for voice notes");
    }
  };

  const stopVoiceNote = () => {
    recorderRef.current?.stop();
    setRecording(false);
  };

  const playVoice = async (message: ChatMessage) => {
    if (!token || !wsId || !activeId) return;
    try {
      const blob = await api.fetchChatVoiceNote(token, wsId, activeId, message.id);
      const url = URL.createObjectURL(blob);
      const audio = new Audio(url);
      await audio.play();
      audio.onended = () => URL.revokeObjectURL(url);
    } catch (err) {
      toast.fromError(err, "Could not play voice note");
    }
  };

  const openDirect = async () => {
    if (!token || !wsId || !peerPick) return;
    try {
      const { conversation } = await api.openDirectChat(token, wsId, peerPick);
      setConversations((prev) => [conversation, ...prev.filter((c) => c.id !== conversation.id)]);
      setActiveId(conversation.id);
      setPeerPick("");
    } catch (err) {
      toast.fromError(err, "Could not open direct chat");
    }
  };

  const createGroup = async () => {
    if (!token || !wsId || !groupTitle.trim() || groupMemberIds.length < 1) return;
    try {
      const { conversation } = await api.createGroupChat(token, wsId, {
        title: groupTitle.trim(),
        member_user_ids: groupMemberIds,
      });
      setConversations((prev) => [conversation, ...prev]);
      setActiveId(conversation.id);
      setGroupOpen(false);
      setGroupTitle("");
      setGroupMemberIds([]);
    } catch (err) {
      toast.fromError(err, "Could not create group");
    }
  };

  if (!wsId) return <EmptyState message="Select a workspace to open messages." />;
  if (loading) return <TablePageSkeleton cols={3} filters={1} />;
  if (error) return <ErrorState message={error} />;

  return (
    <div className="messages-page">
      <PageHeader title="Messages" subtitle="Team channels, groups, and direct chats with calls and voice notes." />

      <div className="messages-layout card">
        <aside className="messages-sidebar">
          <div className="messages-sidebar-actions">
            <select className="select" value={peerPick} onChange={(e) => setPeerPick(e.target.value)}>
              <option value="">Direct message…</option>
              {members
                .filter((m) => m.user_id !== user?.id)
                .map((m) => (
                  <option key={m.user_id} value={m.user_id}>
                    {m.username}
                  </option>
                ))}
            </select>
            <button type="button" className="btn btn-sm btn-secondary" disabled={!peerPick} onClick={() => void openDirect()}>
              Open
            </button>
            {canCreateGroup ? (
              <button type="button" className="btn btn-sm btn-secondary" onClick={() => setGroupOpen((v) => !v)}>
                New group
              </button>
            ) : null}
          </div>

          {groupOpen && canCreateGroup ? (
            <div className="messages-group-form">
              <input
                className="input"
                placeholder="Group name"
                value={groupTitle}
                onChange={(e) => setGroupTitle(e.target.value)}
              />
              <select
                className="select"
                multiple
                value={groupMemberIds}
                onChange={(e) =>
                  setGroupMemberIds(Array.from(e.target.selectedOptions).map((o) => o.value))
                }
              >
                {members
                  .filter((m) => m.user_id !== user?.id)
                  .map((m) => (
                    <option key={m.user_id} value={m.user_id}>
                      {m.username}
                    </option>
                  ))}
              </select>
              <button type="button" className="btn btn-sm btn-primary" onClick={() => void createGroup()}>
                Create
              </button>
            </div>
          ) : null}

          <ul className="messages-conv-list">
            {conversations.map((conv) => (
              <li key={conv.id}>
                <button
                  type="button"
                  className={`messages-conv-item${conv.id === activeId ? " is-active" : ""}`}
                  onClick={() => setActiveId(conv.id)}
                >
                  <strong>{conv.display_title ?? conv.title ?? "Chat"}</strong>
                  <span className="muted">
                    {kindLabel(conv.kind)}
                    {conv.last_message_at ? ` · ${new Date(conv.last_message_at).toLocaleString()}` : ""}
                  </span>
                  {conv.last_message_body ? <span className="messages-conv-preview">{conv.last_message_body}</span> : null}
                </button>
              </li>
            ))}
          </ul>
          {conversations.length === 0 ? <p className="muted">Join a team or start a direct chat.</p> : null}
        </aside>

        <section className="messages-thread">
          {!activeConversation ? (
            <EmptyState message="Choose a conversation." />
          ) : (
            <>
              <div className="messages-thread-header">
                <h3>{activeConversation.display_title ?? activeConversation.title}</h3>
                {canCall ? (
                  <div className="messages-call-actions">
                    {(["voice", "video", "screenshare"] as CallType[]).map((type) => (
                      <button
                        key={type}
                        type="button"
                        className="btn btn-sm btn-secondary"
                        disabled={Boolean(activeCallId)}
                        onClick={() => void startCall(type)}
                      >
                        {type === "voice" ? "Call" : type === "video" ? "Video" : "Share screen"}
                      </button>
                    ))}
                    {activeCallId ? (
                      <button type="button" className="btn btn-sm btn-danger" onClick={endCall}>
                        End
                      </button>
                    ) : null}
                  </div>
                ) : null}
              </div>

              {incoming ? (
                <div className="messages-incoming-call card">
                  <p>Incoming {incoming.callType} call</p>
                  <button type="button" className="btn btn-primary btn-sm" onClick={() => void acceptCall()}>
                    Accept
                  </button>
                  <button type="button" className="btn btn-secondary btn-sm" onClick={endCall}>
                    Decline
                  </button>
                </div>
              ) : null}

              {(localStream || remoteStream) && (
                <div className="messages-call-media">
                  {localStream ? <video autoPlay muted playsInline ref={(el) => { if (el) el.srcObject = localStream; }} /> : null}
                  {remoteStream ? <video autoPlay playsInline ref={(el) => { if (el) el.srcObject = remoteStream; }} /> : null}
                </div>
              )}

              <ul className="messages-list">
                {messages.map((m) => (
                  <li key={m.id} className={m.sender_id === user?.id ? "is-own" : ""}>
                    <span className="messages-author">{m.username ?? m.sender_id.slice(0, 8)}</span>
                    {m.kind === "voice" ? (
                      <button type="button" className="btn btn-sm btn-secondary" onClick={() => void playVoice(m)}>
                        ▶ {m.body}
                      </button>
                    ) : (
                      <p>{m.body}</p>
                    )}
                    <time className="muted">{new Date(m.created_at).toLocaleString()}</time>
                  </li>
                ))}
                <div ref={listEndRef} />
              </ul>
              {typingUser ? <p className="muted messages-typing">Someone is typing…</p> : null}

              {canSend ? (
                <form
                  className="messages-composer"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void sendText();
                  }}
                >
                  <textarea
                    className="input"
                    rows={2}
                    value={draft}
                    onChange={(e) => onDraftChange(e.target.value)}
                    placeholder="Write a message…"
                  />
                  <div className="messages-composer-actions">
                    <button type="submit" className="btn btn-primary" disabled={!draft.trim()}>
                      Send
                    </button>
                    {!recording ? (
                      <button type="button" className="btn btn-secondary" onClick={() => void startVoiceNote()}>
                        Voice note
                      </button>
                    ) : (
                      <button type="button" className="btn btn-danger" onClick={stopVoiceNote}>
                        Stop & send
                      </button>
                    )}
                  </div>
                </form>
              ) : null}
            </>
          )}
        </section>
      </div>
    </div>
  );
}