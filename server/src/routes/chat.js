import { Router } from "express";
import mongoose from "mongoose";
import multer from "multer";
import path from "path";
import fs from "fs";
import { requireAuth } from "../middleware/auth.js";
import User from "../models/User.js";
import Conversation from "../models/Conversation.js";
import Message from "../models/Message.js";

const router = Router();
router.use(requireAuth);

const uploadDir = path.resolve("uploads");
fs.mkdirSync(uploadDir, { recursive: true });
const allowedTypes = new Set([
  "image/jpeg", "image/png", "image/gif", "image/webp",
  "application/pdf", "text/plain", "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "audio/webm", "audio/mp4", "audio/mpeg", "audio/ogg", "audio/wav", "audio/x-wav"
]);
const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, uploadDir),
  filename: (_req, file, cb) => {
    const safe = file.originalname.replace(/[^a-zA-Z0-9._-]/g, "_").slice(-100);
    cb(null, `${Date.now()}-${Math.round(Math.random() * 1e9)}-${safe}`);
  }
});
const upload = multer({
  storage, limits: { fileSize: 20 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => cb(null, allowedTypes.has((file.mimetype || "").split(";")[0]))
});

router.post("/upload", (req, res) => {
  upload.single("file")(req, res, err => {
    if (err) return res.status(400).json({ message: err.code === "LIMIT_FILE_SIZE" ? "File must be 20 MB or smaller" : "Upload failed or unsupported file type" });
    if (!req.file) return res.status(400).json({ message: "Unsupported file type" });
    res.status(201).json({ attachment: {
      url: `/uploads/${req.file.filename}`, name: req.file.originalname,
      mimeType: req.file.mimetype, size: req.file.size
    }});
  });
});

router.get("/users", async (req, res) => {
  const users = await User.find({ _id: { $ne: req.userId } })
    .select("name email avatar lastSeen").sort({ name: 1 });
  res.json(users.map(u => ({ id: u._id, name: u.name, email: u.email, avatar: u.avatar, lastSeen: u.lastSeen })));
});

router.get("/conversations", async (req, res) => {
  const conversations = await Conversation.find({ participants: req.userId })
    .populate("participants", "name email avatar lastSeen")
    .populate("admins", "name").sort({ updatedAt: -1 });
  const result = await Promise.all(conversations.map(async c => {
    const lastMessage = await Message.findOne({ conversation: c._id }).sort({ createdAt: -1 });
    const others = c.participants.filter(p => p._id.toString() !== req.userId);
    return {
      id: c._id, isGroup: c.isGroup, name: c.name, admins: c.admins,
      participants: others, memberCount: c.participants.length,
      lastMessage, updatedAt: c.updatedAt
    };
  }));
  res.json(result);
});

router.post("/conversations", async (req, res) => {
  const ids = Array.isArray(req.body.participantIds) ? [...new Set(req.body.participantIds.map(String))] : [String(req.body.userId || "")];
  const isGroup = ids.length > 1;
  if (!ids.length || ids.some(id => !mongoose.isValidObjectId(id)) || ids.includes(String(req.userId)))
    return res.status(400).json({ message: "Choose valid participants other than yourself" });
  const members = await User.find({ _id: { $in: ids } }).select("name email avatar lastSeen");
  if (members.length !== ids.length) return res.status(404).json({ message: "One or more users were not found" });
  let conversation;
  if (!isGroup) {
    conversation = await Conversation.findOne({ participants: { $all: [req.userId, ids[0]], $size: 2 }, isGroup: false });
  }
  if (!conversation) {
    const participants = [req.userId, ...ids];
    conversation = await Conversation.create({
      participants, isGroup, name: isGroup ? String(req.body.name || "New group").trim().slice(0, 80) : "",
      admins: isGroup ? [req.userId] : []
    });
  }
  conversation = await conversation.populate("participants", "name email avatar lastSeen");
  return res.status(200).json({
    id: conversation._id, isGroup: conversation.isGroup, name: conversation.name,
    admins: conversation.admins, participants: conversation.participants.filter(p => p._id.toString() !== req.userId),
    memberCount: conversation.participants.length
  });
});

router.get("/conversations/:id/messages", async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) return res.status(400).json({ message: "Invalid conversation" });
  const conversation = await Conversation.findOne({ _id: req.params.id, participants: req.userId });
  if (!conversation) return res.status(404).json({ message: "Conversation not found" });
  const messages = await Message.find({ conversation: conversation._id })
    .populate("sender", "name").populate("reactions.user", "name")
    .sort({ createdAt: 1 }).limit(300);
  res.json(messages);
});

export default router;
