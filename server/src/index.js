import "dotenv/config";
import express from "express";
import http from "http";
import cors from "cors";
import mongoose from "mongoose";
import path from "path";
import { Server } from "socket.io";
import authRoutes from "./routes/auth.js";
import chatRoutes from "./routes/chat.js";
import Conversation from "./models/Conversation.js";
import Message from "./models/Message.js";
import User from "./models/User.js";
import { verifyToken } from "./middleware/auth.js";

const app = express();
const server = http.createServer(app);
const allowedOrigin = process.env.CLIENT_ORIGIN || "http://localhost:5173";
app.use(cors({ origin: allowedOrigin }));
app.use(express.json({ limit: "20kb" }));
app.use("/uploads", express.static(path.resolve("uploads"), { dotfiles: "deny", maxAge: "1d" }));
app.get("/api/health", (_req, res) => res.json({ status: "ok" }));
app.use("/api/auth", authRoutes);
app.use("/api/chat", chatRoutes);

const io = new Server(server, { cors: { origin: allowedOrigin, methods: ["GET", "POST"] } });
const onlineUsers = new Map();

io.use((socket, next) => {
  try {
    const token = socket.handshake.auth?.token;
    if (!token) return next(new Error("Authentication required"));
    socket.userId = String(verifyToken(token).userId);
    next();
  } catch { next(new Error("Invalid token")); }
});

io.on("connection", socket => {
  const userId = socket.userId;
  socket.join(userId);
  onlineUsers.set(userId, (onlineUsers.get(userId) || 0) + 1);
  io.emit("presence", [...onlineUsers.keys()]);

  socket.on("join_conversation", async conversationId => {
    if (await Conversation.exists({ _id: conversationId, participants: userId }))
      socket.join(`conversation:${conversationId}`);
  });

  socket.on("send_message", async ({ conversationId, text, attachment }, ack = () => {}) => {
    try {
      const cleanText = typeof text === "string" ? text.trim() : "";
      const validAttachment = attachment && typeof attachment.url === "string" &&
        typeof attachment.name === "string" && typeof attachment.mimeType === "string";
      if ((!cleanText && !validAttachment) || cleanText.length > 5000)
        return ack({ error: "Add a message or attachment (text limit: 5000 characters)" });
      const conversation = await Conversation.findOne({ _id: conversationId, participants: userId });
      if (!conversation) return ack({ error: "Conversation not found" });
      const message = await Message.create({
        conversation: conversationId, sender: userId, text: cleanText,
        attachment: validAttachment ? attachment : null
      });
      await Conversation.updateOne({ _id: conversationId }, { $set: { updatedAt: new Date() } });
      const populated = await message.populate("sender", "name");
      io.to(`conversation:${conversationId}`).emit("new_message", populated);
      ack({ message: populated });
    } catch { ack({ error: "Message could not be sent" }); }
  });

  socket.on("mark_read", async conversationId => {
    const conversation = await Conversation.findOne({ _id: conversationId, participants: userId });
    if (!conversation) return;
    const now = new Date();
    await Message.updateMany(
      { conversation: conversationId, sender: { $ne: userId }, readAt: null },
      { $set: { deliveredAt: now, readAt: now } }
    );
    io.to(`conversation:${conversationId}`).emit("messages_read", {
      conversationId, readerId: userId, readAt: now
    });
  });

  socket.on("message_action", async ({ conversationId, messageId, action, value }, ack = () => {}) => {
    try {
      const conversation = await Conversation.findOne({ _id: conversationId, participants: userId });
      if (!conversation) return ack({ error: "Conversation not found" });
      const message = await Message.findOne({ _id: messageId, conversation: conversationId });
      if (!message) return ack({ error: "Message not found" });
      if (action === "edit") {
        if (String(message.sender) !== userId || message.deletedAt) return ack({ error: "You cannot edit this message" });
        const nextText = String(value || "").trim();
        if (!nextText || nextText.length > 5000) return ack({ error: "Message must be 1–5000 characters" });
        message.text = nextText;
        message.editedAt = new Date();
      } else if (action === "delete") {
        if (String(message.sender) !== userId) return ack({ error: "You can only delete your own messages" });
        message.text = "This message was deleted";
        message.attachment = null;
        message.deletedAt = new Date();
      } else if (action === "react") {
        const emoji = String(value || "");
        if (!["👍", "❤️", "😂", "😮", "😢", "🎉", "🔥"].includes(emoji)) return ack({ error: "Unsupported reaction" });
        const existing = message.reactions.findIndex(r => String(r.user) === userId && r.emoji === emoji);
        if (existing >= 0) message.reactions.splice(existing, 1);
        else message.reactions.push({ user: userId, emoji });
      } else return ack({ error: "Unknown action" });
      await message.save();
      const updated = await Message.findById(message._id).populate("sender", "name").populate("reactions.user", "name");
      io.to(`conversation:${conversationId}`).emit("message_updated", updated);
      ack({ message: updated });
    } catch { ack({ error: "Could not update message" }); }
  });

  socket.on("typing", async ({ conversationId, isTyping }) => {
    if (await Conversation.exists({ _id: conversationId, participants: userId }))
      socket.to(`conversation:${conversationId}`).emit("typing", { conversationId, userId, isTyping });
  });

  socket.on("disconnect", async () => {
    const count = (onlineUsers.get(userId) || 1) - 1;
    if (count <= 0) {
      onlineUsers.delete(userId);
      await User.updateOne({ _id: userId }, { $set: { lastSeen: new Date() } });
    } else onlineUsers.set(userId, count);
    io.emit("presence", [...onlineUsers.keys()]);
  });
});

const port = process.env.PORT || 5000;
await mongoose.connect(process.env.MONGO_URI);
server.listen(port, () => console.log(`API and Socket.IO running on ${port}`));
