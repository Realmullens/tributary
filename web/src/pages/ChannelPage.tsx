import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import {
  api,
  type Channel,
  type ChannelMessage,
  type Session,
  type User,
} from "../lib/api";
import { Badge, Button, Card, Input, statusTone } from "../components/ui";

/**
 * A persistent, Discord-style channel: message history that survives sessions,
 * voice rooms started "in" the channel (their in-call chat persists here too),
 * and the list of sessions bound to it.
 */
export function ChannelPage() {
  const { studioId, channelId } = useParams<{ studioId: string; channelId: string }>();
  const navigate = useNavigate();
  const [me, setMe] = useState<User | null>(null);
  const [myRole, setMyRole] = useState<string>("editor");
  const [channel, setChannel] = useState<Channel | null>(null);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [messages, setMessages] = useState<ChannelMessage[]>([]);
  const [draft, setDraft] = useState("");
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const atBottomRef = useRef(true);

  const loadChannel = useCallback(async () => {
    const res = await api<{ channel: Channel; sessions: Session[] }>(
      `/api/channels/${channelId}`
    );
    setChannel(res.channel);
    setSessions(res.sessions);
  }, [channelId]);

  const loadMessages = useCallback(async () => {
    const res = await api<{ messages: ChannelMessage[] }>(
      `/api/channels/${channelId}/messages?limit=200`
    );
    setMessages(res.messages);
  }, [channelId]);

  useEffect(() => {
    void api<{ user: User | null }>("/api/auth/me")
      .then((r) => setMe(r.user))
      .catch(() => {});
    void api<{ role: string }>(`/api/studios/${studioId}`)
      .then((r) => setMyRole(r.role))
      .catch(() => {});
    void loadChannel();
    void loadMessages();
    // Poll: messages posted from live voice rooms land in the channel too.
    const id = setInterval(() => void loadMessages(), 5000);
    return () => clearInterval(id);
  }, [studioId, loadChannel, loadMessages]);

  // Keep the view pinned to the bottom only when the user is already there.
  useEffect(() => {
    const el = scrollRef.current;
    if (el && atBottomRef.current) el.scrollTop = el.scrollHeight;
  }, [messages]);

  const onScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    atBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
  };

  const send = async () => {
    const text = draft.trim();
    if (!text) return;
    setDraft("");
    setError(null);
    try {
      await api(`/api/channels/${channelId}/messages`, { body: { body: text } });
      atBottomRef.current = true;
      await loadMessages();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not send message");
    }
  };

  const createSession = async () => {
    if (!title.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await api(`/api/studios/${studioId}/sessions`, {
        body: { title: title.trim(), channel_id: channelId },
      });
      setTitle("");
      await loadChannel();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create session");
    } finally {
      setBusy(false);
    }
  };

  const removeChannel = async () => {
    if (!window.confirm(`Delete #${channel?.name}? Its messages go with it.`)) return;
    setError(null);
    try {
      await api(`/api/channels/${channelId}`, { method: "DELETE" });
      navigate(`/studios/${studioId}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not delete channel");
    }
  };

  if (!channel) {
    return <div className="min-h-screen bg-ink p-6 text-sm text-gray-400">Loading…</div>;
  }

  const canDelete = !!me && (channel.created_by === me.id || myRole === "owner");

  return (
    <div className="min-h-screen bg-ink">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-edge bg-panel px-6 py-3">
        <div className="flex items-center gap-3">
          <h1 className="text-xl font-bold tracking-tight">
            <span className="text-gray-500">#</span> {channel.name}
          </h1>
          {channel.topic && <span className="text-sm text-gray-400">{channel.topic}</span>}
        </div>
        <div className="flex items-center gap-3">
          {canDelete && (
            <Button variant="ghost" onClick={() => void removeChannel()}>
              Delete channel
            </Button>
          )}
          <Link to={`/studios/${studioId}`} className="text-sm text-gray-400 hover:text-white">
            ← {channel.name === "general" ? "Studio" : "Back"}
          </Link>
        </div>
      </header>

      <main className="mx-auto flex max-w-6xl flex-col gap-6 p-6 lg:flex-row">
        {/* Left: sessions bound to this channel + start one */}
        <div className="flex flex-col gap-4 lg:w-96 lg:shrink-0">
          <Card className="!rounded-2xl !border-0 !bg-panel ring-1 ring-edge">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-gray-500">
              Start a session in #{channel.name}
            </h3>
            <div className="mt-3 flex flex-col gap-3">
              <Input
                placeholder="Session title (e.g. Weekly sync)"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && void createSession()}
              />
              <Button onClick={() => void createSession()} disabled={busy || !title.trim()}>
                Create voice room
              </Button>
            </div>
            <p className="mt-2 text-xs text-gray-500">
              Chat sent inside the room is saved to this channel automatically.
            </p>
          </Card>

          <div className="flex flex-col gap-3">
            {sessions.map((session) => (
              <Card
                key={session.id}
                className="!rounded-2xl !border-0 !bg-panel ring-1 ring-edge"
              >
                <div className="flex items-center justify-between gap-2">
                  <Link
                    to={`/sessions/${session.id}`}
                    className="font-semibold hover:text-accent-2"
                  >
                    {session.title}
                  </Link>
                  <Badge tone={statusTone(session.status)}>{session.status}</Badge>
                </div>
                <div className="mt-2 flex items-center justify-between gap-2">
                  <span className="text-xs text-gray-500">
                    {new Date(session.created_at).toLocaleString()}
                  </span>
                  <div className="flex items-center gap-2">
                    <Button
                      variant="ghost"
                      className="!px-2 !py-1 text-xs"
                      onClick={() => {
                        void navigator.clipboard.writeText(
                          `${location.origin}/join/${session.invite_token}`
                        );
                      }}
                    >
                      Copy invite
                    </Button>
                    <Link to={`/sessions/${session.id}/room`}>
                      <Button className="!px-3 !py-1 text-xs">Enter</Button>
                    </Link>
                  </div>
                </div>
              </Card>
            ))}
            {sessions.length === 0 && (
              <p className="text-sm text-gray-500">
                No sessions here yet — start one above and the conversation history stays in
                #{channel.name}.
              </p>
            )}
          </div>
        </div>

        {/* Right: persistent chat */}
        <Card className="flex h-[70vh] flex-1 !rounded-2xl !border-0 !bg-panel ring-1 ring-edge !p-0">
          <div className="flex h-full w-full flex-col">
            <div className="flex items-center justify-between border-b border-edge px-4 py-3">
              <h2 className="text-sm font-semibold">
                <span className="text-gray-500">#</span> {channel.name}
              </h2>
              <span className="text-xs text-gray-500">
                {messages.length} message{messages.length === 1 ? "" : "s"}
              </span>
            </div>
            <div
              ref={scrollRef}
              onScroll={onScroll}
              className="flex-1 overflow-y-auto px-4 py-3"
            >
              {messages.length === 0 && (
                <p className="text-xs text-gray-500">
                  No messages yet — say something, or start a voice room above.
                </p>
              )}
              {messages.map((m) => {
                const mine = !!me && m.author_id === me.id;
                return (
                  <div key={m.id} className="mb-3">
                    <div className="text-xs text-gray-400">
                      <span className={mine ? "font-semibold text-accent-2" : "font-semibold text-gray-300"}>
                        {mine ? "You" : m.author_name}
                      </span>{" "}
                      <span className="text-gray-600">
                        {new Date(m.created_at).toLocaleString([], {
                          month: "short",
                          day: "numeric",
                          hour: "2-digit",
                          minute: "2-digit",
                        })}
                      </span>
                      {m.session_id && (
                        <span className="ml-2 rounded bg-panel-2 px-1.5 py-0.5 text-[10px] text-gray-500">
                          from a voice room
                        </span>
                      )}
                    </div>
                    <div className="mt-1 whitespace-pre-wrap rounded-2xl bg-panel-2 px-3 py-2 text-sm text-gray-100">
                      {m.body}
                    </div>
                  </div>
                );
              })}
            </div>
            <div className="flex gap-2 border-t border-edge p-3">
              <Input
                value={draft}
                placeholder={`Message #${channel.name}…`}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && void send()}
              />
              <Button onClick={() => void send()} disabled={!draft.trim()}>
                Send
              </Button>
            </div>
            {error && <p className="px-4 pb-3 text-sm text-rec">{error}</p>}
          </div>
        </Card>
      </main>
    </div>
  );
}