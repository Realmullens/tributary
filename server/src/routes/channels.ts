import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { db, type ChannelRow, type MessageRow } from "../lib/db.js";
import { newId, requireUser } from "../lib/auth.js";
import { studioRole } from "../lib/access.js";

const channelSchema = z.object({
  name: z.string().min(1).max(120),
  topic: z.string().max(500).optional().default(""),
});

const patchSchema = z.object({
  name: z.string().min(1).max(120).optional(),
  topic: z.string().max(500).optional(),
});

const messageSchema = z.object({
  body: z.string().min(1).max(4000),
});

/** Channel visible to the caller through studio membership, or null. */
function channelForMember(channelId: string, userId: string): ChannelRow | null {
  const row = db
    .prepare(
      `SELECT c.* FROM channels c
       JOIN studio_members m ON m.studio_id = c.studio_id AND m.user_id = ?
       WHERE c.id = ?`
    )
    .get(userId, channelId) as ChannelRow | undefined;
  return row ?? null;
}

export function registerChannelRoutes(app: FastifyInstance): void {
  // Channel list for a studio, with last-activity metadata for a Discord-style sidebar.
  app.get("/api/studios/:studioId/channels", async (req, reply) => {
    const user = requireUser(req, reply);
    if (!user) return;
    const { studioId } = req.params as { studioId: string };
    if (!studioRole(studioId, user.id)) return reply.code(404).send({ error: "Studio not found" });
    const channels = db
      .prepare(
        `SELECT c.*,
           (SELECT COUNT(*) FROM messages m WHERE m.channel_id = c.id) AS message_count,
           (SELECT m.body FROM messages m WHERE m.channel_id = c.id ORDER BY m.created_at DESC LIMIT 1) AS last_message,
           (SELECT m.created_at FROM messages m WHERE m.channel_id = c.id ORDER BY m.created_at DESC LIMIT 1) AS last_message_at
         FROM channels c WHERE c.studio_id = ? ORDER BY c.created_at ASC`
      )
      .all(studioId);
    return { channels };
  });

  app.post("/api/studios/:studioId/channels", async (req, reply) => {
    const user = requireUser(req, reply);
    if (!user) return;
    const { studioId } = req.params as { studioId: string };
    if (!studioRole(studioId, user.id)) return reply.code(404).send({ error: "Studio not found" });
    const parsed = channelSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "Channel name is required" });
    const name = parsed.data.name.trim();
    if (!name) return reply.code(400).send({ error: "Channel name is required" });
    const channel: ChannelRow = {
      id: newId(),
      studio_id: studioId,
      name,
      topic: parsed.data.topic ?? "",
      created_by: user.id,
      created_at: Date.now(),
    };
    db.prepare(
      `INSERT INTO channels (id, studio_id, name, topic, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)`
    ).run(channel.id, channel.studio_id, channel.name, channel.topic, channel.created_by, channel.created_at);
    return { channel };
  });

  // One channel + its bound sessions (e.g. to show "voice rooms" under a channel).
  app.get("/api/channels/:channelId", async (req, reply) => {
    const user = requireUser(req, reply);
    if (!user) return;
    const { channelId } = req.params as { channelId: string };
    const channel = channelForMember(channelId, user.id);
    if (!channel) return reply.code(404).send({ error: "Channel not found" });
    const sessions = db
      .prepare("SELECT id, title, status, channel_id, created_at FROM sessions WHERE channel_id = ? ORDER BY created_at DESC")
      .all(channelId);
    return { channel, sessions };
  });

  app.patch("/api/channels/:channelId", async (req, reply) => {
    const user = requireUser(req, reply);
    if (!user) return;
    const { channelId } = req.params as { channelId: string };
    const channel = channelForMember(channelId, user.id);
    if (!channel) return reply.code(404).send({ error: "Channel not found" });
    const parsed = patchSchema.safeParse(req.body);
    if (!parsed.success || (parsed.data.name === undefined && parsed.data.topic === undefined)) {
      return reply.code(400).send({ error: "Nothing to update" });
    }
    if (parsed.data.name !== undefined) {
      db.prepare("UPDATE channels SET name = ? WHERE id = ?").run(parsed.data.name.trim(), channelId);
    }
    if (parsed.data.topic !== undefined) {
      db.prepare("UPDATE channels SET topic = ? WHERE id = ?").run(parsed.data.topic, channelId);
    }
    return { ok: true };
  });

  app.delete("/api/channels/:channelId", async (req, reply) => {
    const user = requireUser(req, reply);
    if (!user) return;
    const { channelId } = req.params as { channelId: string };
    const channel = channelForMember(channelId, user.id);
    if (!channel) return reply.code(404).send({ error: "Channel not found" });
    const membership = db
      .prepare("SELECT role FROM studio_members WHERE studio_id = ? AND user_id = ?")
      .get(channel.studio_id, user.id) as { role: string } | undefined;
    // Creator or studio owner may delete; messages cascade with the channel.
    if (channel.created_by !== user.id && membership?.role !== "owner") {
      return reply.code(403).send({ error: "Only the creator or a studio owner can delete this channel" });
    }
    db.prepare("DELETE FROM channels WHERE id = ?").run(channelId);
    return { ok: true };
  });

  // ---- Messages ----
  // History with cursor pagination: `before`/`after` are created_at cursors.
  app.get("/api/channels/:channelId/messages", async (req, reply) => {
    const user = requireUser(req, reply);
    if (!user) return;
    const { channelId } = req.params as { channelId: string };
    const channel = channelForMember(channelId, user.id);
    if (!channel) return reply.code(404).send({ error: "Channel not found" });
    const q = req.query as { before?: string; after?: string; limit?: string };
    const limit = Math.min(Math.max(Number(q.limit ?? 50) || 50, 1), 200);
    let messages: MessageRow[];
    if (q.after) {
      messages = db
        .prepare("SELECT * FROM messages WHERE channel_id = ? AND created_at > ? ORDER BY created_at ASC LIMIT ?")
        .all(channelId, Number(q.after) || 0, limit) as MessageRow[];
    } else if (q.before) {
      messages = db
        .prepare("SELECT * FROM messages WHERE channel_id = ? AND created_at < ? ORDER BY created_at DESC LIMIT ?")
        .all(channelId, Number(q.before), limit) as MessageRow[];
      messages.reverse();
    } else {
      messages = db
        .prepare("SELECT * FROM messages WHERE channel_id = ? ORDER BY created_at ASC LIMIT ?")
        .all(channelId, limit) as MessageRow[];
    }
    return { messages };
  });

  // Post directly to a channel (Discord-style text posting, no live room needed).
  app.post("/api/channels/:channelId/messages", async (req, reply) => {
    const user = requireUser(req, reply);
    if (!user) return;
    const { channelId } = req.params as { channelId: string };
    const channel = channelForMember(channelId, user.id);
    if (!channel) return reply.code(404).send({ error: "Channel not found" });
    const parsed = messageSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "Message body is required" });
    const message: MessageRow = {
      id: newId(),
      channel_id: channelId,
      author_id: user.id,
      author_name: user.name,
      body: parsed.data.body.trim(),
      session_id: null,
      created_at: Date.now(),
    };
    db.prepare(
      `INSERT INTO messages (id, channel_id, author_id, author_name, body, session_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(
      message.id,
      message.channel_id,
      message.author_id,
      message.author_name,
      message.body,
      message.session_id,
      message.created_at
    );
    return { message };
  });
}