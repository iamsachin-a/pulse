import { useEffect, useMemo, useRef, useState } from "react";
import { io } from "socket.io-client";

const API = import.meta.env.VITE_API_URL || "";
const EMOJIS = ["👍", "❤️", "😂", "😮", "😢", "🎉", "🔥"];
async function request(path, token, options = {}) {
  const headers = { ...(options.body instanceof FormData ? {} : { "Content-Type": "application/json" }),
    ...(token ? { Authorization: `Bearer ${token}` } : {}), ...options.headers };
  const response = await fetch(`${API}/api${path}`, { ...options, headers });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.message || "Request failed");
  return data;
}
const initials = name => (name || "?").split(" ").map(x => x[0]).join("").slice(0, 2).toUpperCase();
const ago = date => {
  if (!date) return "Last seen recently";
  const mins = Math.max(0, Math.floor((Date.now() - new Date(date).getTime()) / 60000));
  if (mins < 1) return "Last seen just now";
  if (mins < 60) return `Last seen ${mins}m ago`;
  if (mins < 1440) return `Last seen ${Math.floor(mins / 60)}h ago`;
  return `Last seen ${new Date(date).toLocaleDateString()}`;
};
const sortRecent = list => [...list].sort((a,b) => new Date(b.updatedAt || 0) - new Date(a.updatedAt || 0));

export default function App() {
  const [token, setToken] = useState(localStorage.getItem("chat-token") || "");
  const [me, setMe] = useState(null);
  const [authMode, setAuthMode] = useState("login");
  const [auth, setAuth] = useState({ name: "", email: "", password: "" });
  const [error, setError] = useState("");
  const [users, setUsers] = useState([]);
  const [conversations, setConversations] = useState([]);
  const [active, setActive] = useState(null);
  const [messages, setMessages] = useState([]);
  const [text, setText] = useState("");
  const [online, setOnline] = useState([]);
  const [typing, setTyping] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [search, setSearch] = useState("");
  const [showPeople, setShowPeople] = useState(false);
  const [showGroup, setShowGroup] = useState(false);
  const [groupName, setGroupName] = useState("");
  const [selectedMembers, setSelectedMembers] = useState([]);
  const [editing, setEditing] = useState(null);
  const [editText, setEditText] = useState("");
  const [recording, setRecording] = useState(false);
  const [recordingError, setRecordingError] = useState("");
  const socketRef = useRef(null);
  const bottomRef = useRef(null);
  const activeRef = useRef(null);
  const fileRef = useRef(null);
  const recorderRef = useRef(null);
  const chunksRef = useRef([]);
  useEffect(() => { activeRef.current = active; }, [active]);

  const activePeople = useMemo(() => active?.participants || [], [active]);
  const activeTitle = active?.isGroup ? active.name : (activePeople[0]?.name || "Conversation");
  const activeOnline = active?.isGroup ? activePeople.some(p => online.includes(p._id)) : !!activePeople[0] && online.includes(activePeople[0]._id);

  async function refreshLists(authToken = token) {
    const [u,c] = await Promise.all([request("/chat/users", authToken), request("/chat/conversations", authToken)]);
    setUsers(u); setConversations(c);
  }

  useEffect(() => {
    if (!token) return;
    let alive = true;
    request("/auth/me", token).then(async user => {
      if (!alive) return;
      setMe(user);
      await refreshLists(token);
    }).catch(() => {
      localStorage.removeItem("chat-token"); setToken(""); setMe(null);
    });
    return () => { alive = false; };
  }, [token]);

  useEffect(() => {
    if (!token || !me) return;
    const socket = io(API || window.location.origin, { auth: { token } });
    socketRef.current = socket;
    socket.on("presence", ids => {
      setOnline(ids);
      request("/chat/users", token).then(setUsers).catch(() => {});
    });
    socket.on("new_message", message => {
      const convId = String(message.conversation);
      if (convId === String(activeRef.current?.id)) {
        setMessages(prev => prev.some(m => m._id === message._id) ? prev : [...prev, message]);
        if (String(message.sender?._id || message.sender) !== String(me.id)) socket.emit("mark_read", convId);
      }
      setConversations(prev => sortRecent(prev.map(c => c.id === convId ? { ...c, lastMessage: message, updatedAt: message.createdAt } : c)));
    });
    socket.on("message_updated", updated => setMessages(prev => prev.map(m => m._id === updated._id ? updated : m)));
    socket.on("messages_read", event => {
      if (event.conversationId === activeRef.current?.id && event.readerId !== me.id)
        setMessages(prev => prev.map(m => String(m.sender?._id || m.sender) === String(me.id) ? { ...m, readAt: event.readAt } : m));
    });
    socket.on("typing", event => { if (event.conversationId === activeRef.current?.id) setTyping(event.isTyping); });
    return () => { socket.disconnect(); socketRef.current = null; };
  }, [token, me]);

  useEffect(() => {
    if (!active || !token) return;
    let alive = true;
    setMessages([]); setTyping(false);
    request(`/chat/conversations/${active.id}/messages`, token)
      .then(list => { if (alive) setMessages(list); })
      .catch(e => setError(e.message));
    socketRef.current?.emit("join_conversation", active.id);
    socketRef.current?.emit("mark_read", active.id);
    return () => { alive = false; };
  }, [active, token]);

  useEffect(() => { bottomRef.current?.scrollIntoView({ behavior: "smooth" }); }, [messages]);

  function logout() {
    localStorage.removeItem("chat-token"); setToken(""); setMe(null);
    setActive(null); setMessages([]); setConversations([]); setUsers([]);
  }
  async function submitAuth(e) {
    e.preventDefault(); setError("");
    try {
      const data = await request(`/auth/${authMode}`, "", { method: "POST", body: JSON.stringify(auth) });
      localStorage.setItem("chat-token", data.token); setToken(data.token); setMe(data.user);
    } catch (e) { setError(e.message); }
  }
  async function openDirect(user) {
    setError("");
    try {
      const c = await request("/chat/conversations", token, { method:"POST", body:JSON.stringify({ userId:user.id }) });
      const item = { ...c, participants: c.participants.filter(p => String(p._id) !== String(me.id)) };
      setConversations(prev => sortRecent([item, ...prev.filter(x => x.id !== item.id)]));
      setActive(item); setShowPeople(false);
    } catch(e) { setError(e.message); }
  }
  async function createGroup(e) {
    e.preventDefault();
    if (selectedMembers.length < 2) { setError("Choose at least two people for a group."); return; }
    try {
      const c = await request("/chat/conversations", token, { method:"POST", body:JSON.stringify({ participantIds:selectedMembers, name:groupName.trim() || "New group" }) });
      const item = { ...c, participants: c.participants.filter(p => String(p._id) !== String(me.id)) };
      setConversations(prev => sortRecent([item, ...prev.filter(x => x.id !== item.id)]));
      setActive(item); setShowGroup(false); setSelectedMembers([]); setGroupName("");
    } catch(e) { setError(e.message); }
  }
  function sendPayload(messageText, attachment = null) {
    if ((!messageText.trim() && !attachment) || !active || !socketRef.current) return;
    const original = messageText;
    setText("");
    socketRef.current.emit("send_message", { conversationId:active.id, text:original.trim(), attachment }, result => {
      if (result?.error) { setError(result.error); setText(original); }
      else if (result?.message) setMessages(prev => prev.some(m => m._id === result.message._id) ? prev : [...prev,result.message]);
    });
  }
  function sendMessage(e) { e.preventDefault(); if (editing) return; sendPayload(text); }
  async function uploadFile(file) {
    if (!file || !active) return;
    setError(""); setUploading(true);
    try {
      const form = new FormData(); form.append("file", file);
      const data = await request("/chat/upload", token, { method:"POST", body:form });
      sendPayload("", data.attachment);
    } catch(e) { setError(e.message); }
    finally { setUploading(false); if (fileRef.current) fileRef.current.value = ""; }
  }
  function messageAction(message, action, value) {
    socketRef.current?.emit("message_action", { conversationId:active.id, messageId:message._id, action, value }, result => {
      if (result?.error) setError(result.error);
      else if (result?.message) setMessages(prev => prev.map(m => m._id === result.message._id ? result.message : m));
    });
  }
  function startEdit(message) { setEditing(message._id); setEditText(message.text); }
  function saveEdit(message) { messageAction(message, "edit", editText); setEditing(null); }
  async function startRecording() {
    setRecordingError("");
    if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) {
      setRecordingError("Voice recording is not supported in this browser."); return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio:true });
      const recorder = new MediaRecorder(stream);
      recorderRef.current = recorder; chunksRef.current = [];
      recorder.ondataavailable = e => { if (e.data.size) chunksRef.current.push(e.data); };
      recorder.onstop = async () => {
        stream.getTracks().forEach(t => t.stop());
        const blob = new Blob(chunksRef.current, { type:recorder.mimeType || "audio/webm" });
        if (blob.size) {
          const ext = (blob.type.split("/")[1] || "webm").split(";")[0];
          await uploadFile(new File([blob], `voice-message.${ext}`, { type:blob.type }));
        }
      };
      recorder.start(); setRecording(true);
    } catch { setRecordingError("Microphone permission was denied or unavailable."); }
  }
  function stopRecording() {
    if (recorderRef.current?.state === "recording") { recorderRef.current.stop(); setRecording(false); }
  }

  if (!token || !me) return <main className="auth-page"><form className="auth-card" onSubmit={submitAuth}>
    <div className="logo-mark">p</div><div className="kicker">A calmer way to connect</div>
    <h1>{authMode === "login" ? "Welcome back" : "Create your account"}</h1>
    <p className="auth-sub">Thoughtful conversations, all in one place.</p>
    {authMode === "register" && <label>Your name<input required value={auth.name} onChange={e=>setAuth({...auth,name:e.target.value})} placeholder="Alex Morgan"/></label>}
    <label>Email address<input required type="email" value={auth.email} onChange={e=>setAuth({...auth,email:e.target.value})} placeholder="you@example.com"/></label>
    <label>Password<input required minLength="8" type="password" value={auth.password} onChange={e=>setAuth({...auth,password:e.target.value})} placeholder="At least 8 characters"/></label>
    {error && <p className="error">{error}</p>}
    <button className="primary full">{authMode === "login" ? "Sign in" : "Create account"}</button>
    <p className="auth-switch">{authMode === "login" ? "New to Pulse?" : "Already have an account?"} <button type="button" onClick={()=>{setAuthMode(authMode==="login"?"register":"login");setError("");}}>{authMode==="login"?"Create an account":"Sign in"}</button></p>
  </form></main>;

  const filteredConversations = conversations.filter(c => (c.isGroup ? c.name : c.participants?.[0]?.name || "").toLowerCase().includes(search.toLowerCase()));
  const filteredUsers = users.filter(u => `${u.name} ${u.email}`.toLowerCase().includes(search.toLowerCase()));

  return <main className="app">
    <aside className="sidebar">
      <div className="brand-row"><div className="logo-mark small">p</div><span>pulse<span className="brand-dot">.</span></span><button className="icon-btn add-group" title="Create group" onClick={()=>setShowGroup(true)}>＋</button></div>
      <div className="self-card"><div className="avatar self-avatar">{initials(me.name)}</div><div className="self-meta"><strong>{me.name}</strong><span><i className="presence-dot"/> Active now</span></div><button className="icon-btn" onClick={logout} title="Sign out">↗</button></div>
      <div className="search-wrap"><span>⌕</span><input value={search} onChange={e=>setSearch(e.target.value)} placeholder="Search chats or people"/></div>
      <div className="side-tabs"><button className={!showPeople?"active":""} onClick={()=>setShowPeople(false)}>Chats <b>{conversations.length}</b></button><button className={showPeople?"active":""} onClick={()=>setShowPeople(true)}>People <b>{users.length}</b></button></div>
      {!showPeople ? <div className="list-area">
        {filteredConversations.map(c => {
          const person=c.participants?.[0]; const title=c.isGroup?c.name:(person?.name||"Chat");
          const isOnline=c.isGroup?c.participants?.some(p=>online.includes(p._id)):online.includes(person?._id);
          return <button key={c.id} className={`chat-item ${active?.id===c.id?"chosen":""}`} onClick={()=>setActive(c)}>
            <div className={`avatar ${c.isGroup?"group-avatar":""}`}>{c.isGroup?"✦":initials(title)}{isOnline&&<i className="avatar-dot"/>}</div>
            <div className="chat-item-copy"><div className="chat-item-top"><strong>{title}</strong><time>{c.lastMessage?.createdAt?new Date(c.lastMessage.createdAt).toLocaleTimeString([],{hour:"2-digit",minute:"2-digit"}):""}</time></div><p>{c.lastMessage?.text || (c.isGroup?`${c.memberCount||c.participants.length+1} members`:"Start a conversation")}</p></div>
          </button>;
        })}
        {!filteredConversations.length&&<div className="empty-list">No conversations yet.<br/>Choose someone in People or create a group.</div>}
      </div> : <div className="list-area">
        {filteredUsers.map(u=><button key={u.id} className="person-item" onClick={()=>openDirect(u)}>
          <div className="avatar">{initials(u.name)}{online.includes(u.id)&&<i className="avatar-dot"/>}</div><div className="person-copy"><strong>{u.name}</strong><small>{online.includes(u.id)?"Online":ago(u.lastSeen)}</small></div><span className="person-arrow">↗</span>
        </button>)}
        {!filteredUsers.length&&<div className="empty-list">No people found.</div>}
      </div>}
      <div className="sidebar-bottom"><span>Signed in as</span><strong>{me.email}</strong></div>
    </aside>

    <section className="main-panel">
      {active ? <>
        <header className="chat-header">
          <div className={`avatar header-avatar ${active.isGroup?"group-avatar":""}`}>{active.isGroup?"✦":initials(activeTitle)}</div>
          <div className="header-info"><h2>{activeTitle}</h2><p>{active.isGroup?`${activePeople.length+1} members · Group conversation`:activeOnline?"Online":ago(activePeople[0]?.lastSeen)}{typing?" · typing…":""}</p></div>
          <div className="header-actions"><span className="secure-label">PRIVATE CONVERSATION</span><button className="icon-btn" title="Create group" onClick={()=>setShowGroup(true)}>＋</button></div>
        </header>
        <div className="message-area">
          <div className="conversation-intro"><span className="intro-line"/><span>{active.isGroup?"GROUP CHAT":"YOUR CONVERSATION"}</span><span className="intro-line"/></div>
          {messages.map((m,i)=>{
            const mine=String(m.sender?._id||m.sender)===String(me.id);
            const myReactions=(m.reactions||[]).filter(r=>String(r.user?._id||r.user)===String(me.id)).map(r=>r.emoji);
            return <div key={m._id||i} className={`message-row ${mine?"mine":""}`}>
              {!mine&&<div className="avatar message-avatar">{initials(m.sender?.name||activeTitle)}</div>}
              <div className="message-content">
                {!mine&&active.isGroup&&<span className="sender-name">{m.sender?.name}</span>}
                <div className="message-bubble">
                  {editing===m._id?<div className="edit-box"><textarea value={editText} onChange={e=>setEditText(e.target.value)}/><div><button onClick={()=>setEditing(null)}>Cancel</button><button className="save-edit" onClick={()=>saveEdit(m)}>Save</button></div></div>:<>
                    {m.text&&<div>{m.text}</div>}
                    {m.attachment&&<div className="attachment">
                      {m.attachment.mimeType?.startsWith("image/")?<a href={`${API}${m.attachment.url}`} target="_blank" rel="noreferrer"><img src={`${API}${m.attachment.url}`} alt={m.attachment.name}/></a>:
                      m.attachment.mimeType?.startsWith("audio/")?<audio controls src={`${API}${m.attachment.url}`}/>:<a className="file-card" href={`${API}${m.attachment.url}`} target="_blank" rel="noreferrer">↧ <span>{m.attachment.name}</span></a>}
                      <small>{(m.attachment.size/1024).toFixed(0)} KB</small>
                    </div>}
                  </>}
                  {!m.deletedAt&&<div className="message-tools">
                    <div className="reaction-picker">{EMOJIS.map(emoji=><button key={emoji} title={`React ${emoji}`} onClick={()=>messageAction(m,"react",emoji)}>{emoji}</button>)}</div>
                    {mine&&<><button title="Edit message" onClick={()=>startEdit(m)}>Edit</button><button title="Delete message" onClick={()=>{if(window.confirm("Delete this message?"))messageAction(m,"delete");}}>Delete</button></>}
                  </div>}
                </div>
                {!!m.reactions?.length&&<div className="reactions">{EMOJIS.filter(e=>m.reactions.some(r=>r.emoji===e)).map(e=><button className={myReactions.includes(e)?"reacted":""} key={e} onClick={()=>messageAction(m,"react",e)}>{e} {m.reactions.filter(r=>r.emoji===e).length}</button>)}</div>}
                <div className="message-meta"><time>{new Date(m.createdAt).toLocaleTimeString([],{hour:"2-digit",minute:"2-digit"})}</time>{m.editedAt&&<span>Edited</span>}{mine&&<span className="read-state">{m.readAt?"Seen ✓✓":"Sent ✓"}</span>}</div>
              </div>
            </div>;
          })}
          {typing&&<div className="typing-label">Someone is typing…</div>}
          {!messages.length&&<div className="first-message">This is the beginning of your conversation.<br/>Say hello 👋</div>}
          <div ref={bottomRef}/>
        </div>
        <div className="composer-area">
          {recordingError&&<div className="composer-error">{recordingError}</div>}
          <form className="composer" onSubmit={sendMessage}>
            <input ref={fileRef} type="file" hidden accept="image/*,.pdf,.txt,.doc,.docx,audio/*" onChange={e=>uploadFile(e.target.files?.[0])}/>
            <button type="button" className="tool-btn" title="Attach a file" disabled={uploading} onClick={()=>fileRef.current?.click()}>{uploading?"…":"＋"}</button>
            <input className="message-input" value={text} onChange={e=>{setText(e.target.value);socketRef.current?.emit("typing",{conversationId:active.id,isTyping:!!e.target.value});}} placeholder="Write a message…" maxLength="5000"/>
            <button type="button" className={`tool-btn mic-btn ${recording?"recording":""}`} title={recording?"Stop recording":"Record voice message"} onClick={recording?stopRecording:startRecording}>{recording?"■":"◖"}</button>
            <button className="send-btn" disabled={!text.trim()||!!editing} aria-label="Send message">↑</button>
          </form>
          <div className="composer-foot">{recording?<span className="recording-label">● Recording… press ■ to send</span>:<span>Enter to send · Attachments up to 20 MB</span>}<span>End-to-end style private chats</span></div>
        </div>
        {error&&<div className="toast-error" onClick={()=>setError("")}>{error} <b>×</b></div>}
      </>:<div className="welcome-panel"><div className="welcome-symbol">p.</div><span className="kicker">A LITTLE MORE HUMAN</span><h1>Make space for<br/><em>good conversations.</em></h1><p>Pick a chat or find someone new.<br/>Your next conversation starts here.</p><div className="welcome-actions"><button className="primary" onClick={()=>setShowPeople(true)}>Find people</button><button className="secondary" onClick={()=>setShowGroup(true)}>＋ Create a group</button></div></div>}
    </section>

    {showGroup&&<div className="modal-backdrop" onClick={()=>setShowGroup(false)}><form className="group-modal" onSubmit={createGroup} onClick={e=>e.stopPropagation()}>
      <button type="button" className="modal-close" onClick={()=>setShowGroup(false)}>×</button><span className="kicker">BRING PEOPLE TOGETHER</span><h2>Create a group</h2><label>Group name<input value={groupName} onChange={e=>setGroupName(e.target.value)} placeholder="Weekend plans"/></label>
      <div className="member-heading">Choose members <small>{selectedMembers.length} selected · at least 2</small></div>
      <div className="member-list">{users.map(u=><label className="member-option" key={u.id}><input type="checkbox" checked={selectedMembers.includes(u.id)} onChange={e=>setSelectedMembers(prev=>e.target.checked?[...prev,u.id]:prev.filter(id=>id!==u.id))}/><span className="avatar">{initials(u.name)}</span><span>{u.name}<small>{u.email}</small></span></label>)}</div>
      <button className="primary full" disabled={selectedMembers.length<2}>Create group</button>
    </form></div>}
  </main>;
}
