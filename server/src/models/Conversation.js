import mongoose from "mongoose";

const conversationSchema = new mongoose.Schema({
  participants: [{ type: mongoose.Schema.Types.ObjectId, ref: "User", required: true }],
  isGroup: { type: Boolean, default: false },
  name: { type: String, trim: true, maxlength: 80, default: "" },
  admins: [{ type: mongoose.Schema.Types.ObjectId, ref: "User" }]
}, { timestamps: true });

conversationSchema.index({ participants: 1 });
export default mongoose.model("Conversation", conversationSchema);
