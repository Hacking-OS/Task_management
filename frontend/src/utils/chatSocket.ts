import type { Socket } from "socket.io-client";

export function subscribeChat(socket: Socket, conversationId: string): Promise<{ ok: boolean; error?: string }> {
  return new Promise((resolve) => {
    socket.emit("chat:subscribe", conversationId, (ack: { ok?: boolean; error?: string } | undefined) => {
      resolve({ ok: Boolean(ack?.ok), error: ack?.error });
    });
  });
}

export function unsubscribeChat(socket: Socket, conversationId: string): void {
  socket.emit("chat:unsubscribe", conversationId);
}

export function emitChatTyping(socket: Socket, conversationId: string, typing: boolean): void {
  socket.emit("chat:typing", { conversationId, typing });
}