import { useCallback, useEffect, useRef, useState } from "react";
import type { Socket } from "socket.io-client";

export type CallType = "voice" | "video" | "screenshare";

interface UseCallSessionOpts {
  socket: Socket | null;
  userId: string | undefined;
  conversationId: string | null;
  canCall: boolean;
}

export function useCallSession({ socket, userId, conversationId, canCall }: UseCallSessionOpts) {
  const [activeCallId, setActiveCallId] = useState<string | null>(null);
  const [incoming, setIncoming] = useState<{ callId: string; callType: CallType; fromUserId: string } | null>(null);
  const [localStream, setLocalStream] = useState<MediaStream | null>(null);
  const [remoteStream, setRemoteStream] = useState<MediaStream | null>(null);
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const remoteUserRef = useRef<string | null>(null);

  const stopStreams = useCallback(() => {
    localStream?.getTracks().forEach((t) => t.stop());
    setLocalStream(null);
    setRemoteStream(null);
  }, [localStream]);

  const teardown = useCallback(() => {
    pcRef.current?.close();
    pcRef.current = null;
    stopStreams();
    setActiveCallId(null);
    setIncoming(null);
    remoteUserRef.current = null;
  }, [stopStreams]);

  const ensurePeer = useCallback(() => {
    if (pcRef.current) return pcRef.current;
    const pc = new RTCPeerConnection({ iceServers: [{ urls: "stun:stun.l.google.com:19302" }] });
    pc.ontrack = (event) => {
      const [stream] = event.streams;
      if (stream) setRemoteStream(stream);
    };
    pcRef.current = pc;
    return pc;
  }, []);

  const mediaFor = useCallback(async (callType: CallType) => {
    if (callType === "screenshare") {
      return navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
    }
    return navigator.mediaDevices.getUserMedia({ audio: true, video: callType === "video" });
  }, []);

  const bindIce = useCallback(
    (pc: RTCPeerConnection, callId: string) => {
      if (!socket || !conversationId) return;
      pc.onicecandidate = (event) => {
        if (!event.candidate) return;
        socket.emit("call:signal", {
          conversationId,
          callId,
          targetUserId: remoteUserRef.current ?? undefined,
          signal: event.candidate.toJSON(),
        });
      };
    },
    [conversationId, socket]
  );

  const startCall = useCallback(
    async (callType: CallType) => {
      if (!socket || !conversationId || !userId || !canCall) return;
      const callId = crypto.randomUUID();
      setActiveCallId(callId);
      const stream = await mediaFor(callType);
      setLocalStream(stream);
      const pc = ensurePeer();
      bindIce(pc, callId);
      stream.getTracks().forEach((track) => pc.addTrack(track, stream));
      socket.emit("call:invite", { conversationId, callId, callType });
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      socket.emit("call:signal", { conversationId, callId, signal: offer });
    },
    [bindIce, canCall, conversationId, ensurePeer, mediaFor, socket, userId]
  );

  const acceptCall = useCallback(async () => {
    if (!socket || !conversationId || !incoming) return;
    const { callId, callType, fromUserId } = incoming;
    remoteUserRef.current = fromUserId;
    setActiveCallId(callId);
    setIncoming(null);
    const stream = await mediaFor(callType);
    setLocalStream(stream);
    const pc = ensurePeer();
    bindIce(pc, callId);
    stream.getTracks().forEach((track) => pc.addTrack(track, stream));
    if (pc.remoteDescription?.type === "offer") {
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      socket.emit("call:signal", {
        conversationId,
        callId,
        targetUserId: fromUserId,
        signal: answer,
      });
    }
  }, [bindIce, conversationId, ensurePeer, incoming, mediaFor, socket]);

  const endCall = useCallback(() => {
    if (socket && conversationId && activeCallId) {
      socket.emit("call:end", { conversationId, callId: activeCallId });
    }
    teardown();
  }, [activeCallId, conversationId, socket, teardown]);

  useEffect(() => {
    if (!socket || !conversationId) return;

    const onIncoming = (payload: {
      conversationId: string;
      callId: string;
      callType?: CallType;
      fromUserId: string;
    }) => {
      if (payload.conversationId !== conversationId || payload.fromUserId === userId) return;
      setIncoming({
        callId: payload.callId,
        callType: payload.callType ?? "voice",
        fromUserId: payload.fromUserId,
      });
    };

    const onSignal = async (payload: {
      conversationId: string;
      callId: string;
      fromUserId: string;
      signal: RTCSessionDescriptionInit | RTCIceCandidateInit;
    }) => {
      if (payload.conversationId !== conversationId) return;
      if (payload.fromUserId === userId) return;
      remoteUserRef.current = payload.fromUserId;
      const pc = ensurePeer();
      if ("candidate" in payload.signal && payload.signal.candidate) {
        try {
          await pc.addIceCandidate(payload.signal);
        } catch {
          // ignore
        }
        return;
      }
      await pc.setRemoteDescription(payload.signal as RTCSessionDescriptionInit);
      if ((payload.signal as RTCSessionDescriptionInit).type === "offer") {
        return;
      }
    };

    const onEnded = (payload: { conversationId: string }) => {
      if (payload.conversationId !== conversationId) return;
      teardown();
    };

    socket.on("call:incoming", onIncoming);
    socket.on("call:signal", onSignal);
    socket.on("call:ended", onEnded);
    return () => {
      socket.off("call:incoming", onIncoming);
      socket.off("call:signal", onSignal);
      socket.off("call:ended", onEnded);
    };
  }, [conversationId, ensurePeer, socket, teardown, userId]);

  return { activeCallId, incoming, localStream, remoteStream, startCall, acceptCall, endCall };
}