import { Router } from "express";
import multer from "multer";
import { authMiddleware } from "../middleware/auth.js";
import { handleServiceError, requireWorkspacePerm } from "../middleware/workspaceAuth.js";
import { paramString, workspaceIdParam } from "../utils/params.js";
import * as chat from "../services/chatService.js";
import { emitChatMessage } from "../socket.js";

const voiceUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
});

const router = Router({ mergeParams: true });
router.use(authMiddleware);

router.get("/conversations", requireWorkspacePerm("message.view"), (req, res) => {
  try {
    const items = chat.listConversations(req.userId!, workspaceIdParam(req.params));
    res.json({ conversations: items });
  } catch (error) {
    handleServiceError(res, error, req);
  }
});

router.post("/conversations/group", requireWorkspacePerm("message.create_group"), (req, res) => {
  try {
    const conv = chat.createGroupConversation(req.userId!, workspaceIdParam(req.params), {
      title: req.body.title,
      member_user_ids: req.body.member_user_ids ?? [],
    });
    res.status(201).json({ conversation: conv });
  } catch (error) {
    handleServiceError(res, error, req);
  }
});

router.post("/conversations/direct", requireWorkspacePerm("message.send"), (req, res) => {
  try {
    const peer = typeof req.body.peer_user_id === "string" ? req.body.peer_user_id : "";
    const conv = chat.getOrCreateDirectConversation(req.userId!, workspaceIdParam(req.params), peer);
    res.json({ conversation: conv });
  } catch (error) {
    handleServiceError(res, error, req);
  }
});

router.post("/conversations/team/:teamId", requireWorkspacePerm("message.view"), (req, res) => {
  try {
    const conv = chat.ensureTeamConversation(
      req.userId!,
      workspaceIdParam(req.params),
      paramString(req.params.teamId)
    );
    res.json({ conversation: conv });
  } catch (error) {
    handleServiceError(res, error, req);
  }
});

router.get("/conversations/:conversationId/messages", requireWorkspacePerm("message.view"), (req, res) => {
  try {
    const messages = chat.listMessages(req.userId!, paramString(req.params.conversationId));
    res.json({ messages });
  } catch (error) {
    handleServiceError(res, error, req);
  }
});

router.post("/conversations/:conversationId/messages", requireWorkspacePerm("message.send"), (req, res) => {
  try {
    const message = chat.sendTextMessage(
      req.userId!,
      paramString(req.params.conversationId),
      typeof req.body.body === "string" ? req.body.body : ""
    );
    emitChatMessage(message.conversation_id, message);
    res.status(201).json({ message });
  } catch (error) {
    handleServiceError(res, error, req);
  }
});

router.post(
  "/conversations/:conversationId/voice",
  requireWorkspacePerm("message.send"),
  voiceUpload.single("audio"),
  (req, res) => {
    try {
      if (!req.file) {
        res.status(400).json({ error: "Audio file is required" });
        return;
      }
      const durationMs = Number.parseInt(String(req.body.duration_ms ?? ""), 10);
      const message = chat.sendVoiceMessage(req.userId!, paramString(req.params.conversationId), {
        buffer: req.file.buffer,
        mimeType: req.file.mimetype,
        durationMs: Number.isFinite(durationMs) ? durationMs : undefined,
        originalName: req.file.originalname,
      });
      emitChatMessage(message.conversation_id, message);
      res.status(201).json({ message });
    } catch (error) {
      handleServiceError(res, error, req);
    }
  }
);

router.get("/conversations/:conversationId/messages/:messageId/voice", requireWorkspacePerm("message.view"), (req, res) => {
  try {
    const voice = chat.readVoiceMessage(
      req.userId!,
      paramString(req.params.conversationId),
      paramString(req.params.messageId)
    );
    res.setHeader("Content-Type", voice.mimeType);
    res.setHeader("Content-Disposition", `inline; filename="${voice.filename}"`);
    res.send(voice.buffer);
  } catch (error) {
    handleServiceError(res, error, req);
  }
});

export default router;