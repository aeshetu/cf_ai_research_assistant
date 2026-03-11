// ============================================================
// AI Research Assistant — Cloudflare Workers + Durable Objects
// ============================================================
// Architecture overview:
//   - Worker (export default): The front door. Every HTTP request
//     hits this first. It either routes API calls to the Durable
//     Object, or serves the HTML chat UI.
//
//   - ResearchAgent (DurableObject): The brain. One persistent
//     instance that handles all chat, note, and session storage.
//     Durable Objects give us a single-threaded, stateful server
//     with built-in SQLite-backed key-value storage — perfect for
//     memory and conversation history.
//
//   - getHTML(): Returns the entire frontend as a string. No
//     separate hosting needed — the Worker serves it directly.
// ============================================================

import { DurableObject } from "cloudflare:workers";

// ---- Environment Bindings ----
// These are the Cloudflare resources our Worker has access to.
// They are declared in wrangler.jsonc and injected automatically
// at runtime — no API keys or manual setup needed.
export interface Env {
  // The Durable Object namespace for our ResearchAgent.
  // Used to get/create Durable Object instances by name or ID.
  RESEARCH_AGENT: DurableObjectNamespace;

  // Workers AI binding — gives us access to Cloudflare's hosted
  // AI models (like Llama 3.3) with a single function call.
  AI: Ai;
}

// ---- Type Definitions ----
// A saved research note in the knowledge base
type Note = {
  id: string;        // Unique ID (timestamp-based)
  title: string;     // Short title for the note
  content: string;   // 2-3 sentence summary
  topic: string;     // Category/topic label
  savedAt: string;   // ISO timestamp of when it was saved
};

// A single message in a conversation
type Message = {
  role: "user" | "assistant"; // Who sent the message
  content: string;             // The message text
};

// A full conversation session (stored in Durable Object)
type Session = {
  id: string;          // Unique session ID (generated on the client)
  title: string;       // First message used as the session title
  createdAt: string;   // ISO timestamp of when the session started
  messages: Message[]; // Full conversation history
};

// ============================================================
// DURABLE OBJECT: ResearchAgent
// ============================================================
// A Durable Object is a special Cloudflare primitive that gives
// us a single, persistent instance with:
//   - Its own key-value storage (this.ctx.storage)
//   - A guaranteed single-threaded execution model
//   - Automatic hibernation when idle (cost efficient)
//
// We extend DurableObject<Env> so TypeScript knows what bindings
// are available on this.env (e.g. this.env.AI).
// ============================================================
export class ResearchAgent extends DurableObject<Env> {

  // ----------------------------------------------------------
  // fetch() — called for every HTTP request routed to this DO.
  // Acts as a mini router: inspects the URL path and method,
  // then delegates to the appropriate handler method.
  // ----------------------------------------------------------
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    // POST /chat — user sent a message, stream back AI response
    if (url.pathname === "/chat" && request.method === "POST") {
      return this.handleChat(request);
    }

    // GET /notes — return all saved notes as a JSON array
    if (url.pathname === "/notes" && request.method === "GET") {
      return Response.json(await this.getNotes());
    }

    // POST /notes/save — save a new note to the knowledge base
    if (url.pathname === "/notes/save" && request.method === "POST") {
      const note = await request.json() as Omit<Note, "id" | "savedAt">;
      return Response.json(await this.saveNote(note));
    }

    // POST /notes/delete — delete a note by its ID
    if (url.pathname === "/notes/delete" && request.method === "POST") {
      const { id } = await request.json() as { id: string };
      await this.deleteNote(id);
      return Response.json({ success: true });
    }

    // GET /sessions — return the list of past conversation sessions
    if (url.pathname === "/sessions" && request.method === "GET") {
      return Response.json(await this.getSessionList());
    }

    // POST /sessions/delete/:id — delete a session by ID
    if (url.pathname.startsWith("/sessions/delete/") && request.method === "POST") {
      const id = url.pathname.split("/sessions/delete/")[1];
      await this.ctx.storage.delete(`session:${id}`);
      await this.ctx.storage.delete(`session_title:${id}`);
      const list = await this.getSessionList();
      await this.ctx.storage.put("session_list", JSON.stringify(list.filter(s => s.id !== id)));
      return Response.json({ success: true });
    }

    // GET /sessions/:id — return the full message history for one session
    if (url.pathname.startsWith("/sessions/") && request.method === "GET") {
      const id = url.pathname.split("/sessions/")[1];
      const session = await this.getSession(id);
      return session
        ? Response.json(session)
        : new Response("Not found", { status: 404 });
    }

    // POST /sessions/restore/:id — load a past session as the active history
    // so the user can continue the conversation from where they left off
    if (url.pathname.startsWith("/sessions/restore/") && request.method === "POST") {
      const id = url.pathname.split("/sessions/restore/")[1];
      const session = await this.getSession(id);
      if (!session) return new Response("Not found", { status: 404 });

      // Write the session's messages into the active history
      await this.ctx.storage.put("history", JSON.stringify(session.messages));

    return Response.json({ success: true });
    }

    return new Response("Not found", { status: 404 });
  }

  // ----------------------------------------------------------
  // handleChat() — the core AI chat logic.
  //
  // Flow:
  //   1. Parse the incoming message and session ID
  //   2. Load existing conversation history from storage
  //   3. If this is the first message, record the session start
  //   4. Append the new user message to history
  //   5. Build the full messages array (system prompt + history)
  //   6. Call Llama 3.3 on Workers AI with streaming enabled
  //   7. Pipe the stream back to the browser as Server-Sent Events
  //   8. After the stream ends, parse out any auto-save note,
  //      clean the response, and persist everything to storage
  // ----------------------------------------------------------
  async handleChat(request: Request): Promise<Response> {
    const { message, sessionId } = await request.json() as {
      message: string;
      sessionId: string;
    };

    // Load the user's saved notes — the AI references these in its system prompt
    // so it can give context-aware responses based on past research
    const notes = await this.getNotes();

    // Load the current conversation history from Durable Object storage.
    // This is what gives the AI "memory" within a session.
    const history = await this.getHistory();

    // If this is the first message in a new session, record it so we can
    // later save it to the session list with the right title and timestamp
    if (history.length === 0) {
      await this.ctx.storage.put("active_session", JSON.stringify({
        id: sessionId,
        title: message.slice(0, 60), // Use the first message as the session title
        createdAt: new Date().toISOString(),
      }));
    }

    // Append the user's new message to the in-memory history array
    history.push({ role: "user", content: message });

    // Store the title the FIRST time we see this sessionId
    // We check if it already exists so we don't overwrite it on follow-up messages
    const existingTitle = await this.ctx.storage.get<string>(`session_title:${sessionId}`);
    if (!existingTitle) {
      await this.ctx.storage.put(`session_title:${sessionId}`, message.slice(0, 60));
    }

    // ----------------------------------------------------------
    // System Prompt — this defines the AI's personality, behavior,
    // and instructions. It's injected as the first message in every
    // request to the AI model.
    //
    // Key behavior we're prompting for:
    //   - Structured research responses with follow-up questions
    //   - Auto-save a note using a special [SAVE_NOTE] tag that
    //     we parse out on the server after the stream completes
    //   - Reference the user's saved notes for context
    // ----------------------------------------------------------
    const systemPrompt = `You are an expert AI research assistant. Help users deeply research any topic.

When a user asks about a topic:
1. Give a thorough, well-structured response with clear sections
2. Use simple language but don't skip important details
3. End with 2-3 suggested follow-up questions

IMPORTANT: At the very end of EVERY research response (not for casual questions), include:
[SAVE_NOTE]{"title":"<short title>","topic":"<category>","content":"<2-3 sentence summary>"}[/SAVE_NOTE]

Only skip saving if the user is just having casual conversation (not researching).

The user's saved knowledge base (reference this when relevant):
${notes.length > 0 ? JSON.stringify(notes, null, 2) : "No notes saved yet."}`;

    // Build the full messages array for the AI:
    // [system prompt, ...full conversation history]
    // This gives the model both its instructions AND full context
    const aiMessages = [
      { role: "system" as const, content: systemPrompt },
      ...history.map(m => ({
        role: m.role as "user" | "assistant",
        content: m.content,
      })),
    ];

    // ----------------------------------------------------------
    // Call Llama 3.3 on Workers AI with streaming enabled.
    //
    // stream: true — instead of waiting for the full response,
    //   we get a ReadableStream of Server-Sent Events (SSEs).
    //   This lets us pipe text chunks to the browser in real time
    //   so the user sees the response appear word by word.
    //
    // max_tokens: 2048 — sets the maximum response length.
    //   Without this, the model uses a low default and cuts off.
    // ----------------------------------------------------------
    const aiStream = await this.env.AI.run(
      "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
      { messages: aiMessages, stream: true, max_tokens: 2048 } as any
    );

    // Create a TransformStream to pipe the AI response to the browser.
    // We write to `writable` and return `readable` in the Response.
    let fullResponse = "";
    const { readable, writable } = new TransformStream();
    const writer = writable.getWriter();
    const encoder = new TextEncoder();

    // ----------------------------------------------------------
    // Process the AI stream asynchronously in the background.
    // We do NOT await this — we return the readable stream to the
    // browser immediately so it can start receiving chunks right away.
    // ----------------------------------------------------------
    (async () => {
      const reader = (aiStream as ReadableStream).getReader();
      const decoder = new TextDecoder();

      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;

          // Decode the raw bytes into a string
          const chunk = decoder.decode(value);

          // The AI stream returns SSE-formatted lines like:
          // "data: {"response": "Hello"}\n\n"
          // We split by newline and process each line
          const lines = chunk.split("\n");

          for (const line of lines) {
            if (!line.startsWith("data: ")) continue;

            const data = line.slice(6).trim();
            if (data === "[DONE]") continue; // End of stream signal

            try {
              const parsed = JSON.parse(data);
              const text = parsed.response || "";
              fullResponse += text;

              // Forward each chunk to the browser as an SSE event
              // The browser's JS will read these and update the UI
              await writer.write(
                encoder.encode(`data: ${JSON.stringify({ text })}\n\n`)
              );
            } catch {
              // Skip malformed JSON chunks (can happen at stream boundaries)
            }
          }
        }

        // ----------------------------------------------------------
        // Post-stream processing — runs after the full response is received
        // ----------------------------------------------------------

        // Check if the AI included a [SAVE_NOTE] tag in its response.
        // If so, parse it out and save the note to Durable Object storage.
        const saveMatch = fullResponse.match(/\[SAVE_NOTE\]([\s\S]*?)\[\/SAVE_NOTE\]/);
        if (saveMatch) {
          try {
            const noteData = JSON.parse(saveMatch[1]);
            await this.saveNote(noteData);
            // Tell the browser a note was saved so it can refresh the sidebar
            await writer.write(
              encoder.encode(`data: ${JSON.stringify({ noteSaved: true })}\n\n`)
            );
          } catch {
            // Ignore if the JSON inside [SAVE_NOTE] was malformed
          }
        }

        // Remove the [SAVE_NOTE] tag from the displayed response —
        // the user should see clean text, not our internal markup
        const cleanResponse = fullResponse
          .replace(/\[SAVE_NOTE\][\s\S]*?\[\/SAVE_NOTE\]/g, "")
          .trim();

        // Append the assistant's reply to history and persist it
        history.push({ role: "assistant", content: cleanResponse });
        await this.saveHistory(history);

        // Persist the full session (title + all messages) to storage
        // so it appears in the History tab
        await this.persistSession(sessionId, history);

      } finally {
        // Always close the writer when done, even if an error occurred.
        // This signals to the browser that the stream has ended.
        await writer.close();
      }
    })();

    // Return the readable end of the stream to the browser immediately.
    // The async block above will keep writing to it in the background.
    return new Response(readable, {
      headers: {
        "Content-Type": "text/event-stream", // Tells browser this is a stream
        "Cache-Control": "no-cache",          // Don't cache streaming responses
      },
    });
  }

  // ----------------------------------------------------------
  // Session Persistence
  // ----------------------------------------------------------

  // Save or update a session in Durable Object storage.
  // Called after every AI response so the session is always up to date.
  async persistSession(sessionId: string, messages: Message[]): Promise<void> {
    // Read the title we stored when this session's first message was sent
    // This guarantees each session has its own correct title
    const storedTitle = await this.ctx.storage.get<string>(`session_title:${sessionId}`);
    const title = storedTitle || messages.find(m => m.role === "user")?.content.slice(0, 60) || "Untitled session";


    const session: Session = {
      id: sessionId,
      title,
      createdAt: new Date().toISOString(),
      messages,
    };

    // Store the full session keyed by its ID
    await this.ctx.storage.put(`session:${sessionId}`, JSON.stringify(session));

    // Update the session list (used to populate the History sidebar).
    // We keep only the 20 most recent sessions to avoid unbounded storage.
    const list = await this.getSessionList();
    const filtered = list.filter(s => s.id !== sessionId); // Remove old entry if updating
    filtered.unshift({
      id: session.id,
      title: session.title,
      createdAt: session.createdAt,
    });
    await this.ctx.storage.put(
      "session_list",
      JSON.stringify(filtered.slice(0, 20))
    );
  }

  // Return the list of session metadata (no messages — just id/title/date)
  async getSessionList(): Promise<{ id: string; title: string; createdAt: string }[]> {
    const raw = await this.ctx.storage.get<string>("session_list");
    if (!raw) return [];
    try { return JSON.parse(raw); } catch { return []; }
  }

  // Return the full session (including messages) for a given session ID
  async getSession(id: string): Promise<Session | null> {
    const raw = await this.ctx.storage.get<string>(`session:${id}`);
    if (!raw) return null;
    try { return JSON.parse(raw); } catch { return null; }
  }

  // ----------------------------------------------------------
  // Note Storage
  // All notes are stored as a JSON array under the "notes" key
  // in Durable Object storage. This persists forever.
  // ----------------------------------------------------------

  // Return all saved notes
  async getNotes(): Promise<Note[]> {
    const raw = await this.ctx.storage.get<string>("notes");
    if (!raw) return [];
    try { return JSON.parse(raw); } catch { return []; }
  }

  // Add a new note and save the updated array back to storage
  async saveNote(note: Omit<Note, "id" | "savedAt">): Promise<Note> {
    const notes = await this.getNotes();
    const newNote: Note = {
      ...note,
      id: Date.now().toString(),       // Unique ID based on timestamp
      savedAt: new Date().toISOString(),
    };
    notes.push(newNote);
    await this.ctx.storage.put("notes", JSON.stringify(notes));
    return newNote;
  }

  // Remove a note by ID
  async deleteNote(id: string): Promise<void> {
    const notes = await this.getNotes();
    await this.ctx.storage.put(
      "notes",
      JSON.stringify(notes.filter(n => n.id !== id))
    );
  }

  // ----------------------------------------------------------
  // Conversation History
  // Stored under "history" key. We only keep the last 20 messages
  // to keep the AI's context window from getting too large/expensive.
  // ----------------------------------------------------------

  async getHistory(): Promise<Message[]> {
    const raw = await this.ctx.storage.get<string>("history");
    if (!raw) return [];
    try { return JSON.parse(raw); } catch { return []; }
  }

  async saveHistory(history: Message[]): Promise<void> {
    // Trim to last 20 messages — keeps context focused and fast
    await this.ctx.storage.put("history", JSON.stringify(history.slice(-20)));
  }
}

// ============================================================
// WORKER ENTRY POINT
// ============================================================
// This is the first thing Cloudflare calls for every HTTP request.
// It acts as a router:
//   - /api/* requests get forwarded to the ResearchAgent Durable Object
//   - Everything else gets the HTML chat UI
//
// We use a single shared Durable Object instance ("default") for all
// users. In a production app you'd use unique IDs per user session.
// ============================================================
export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    // Route all /api/* requests to the ResearchAgent Durable Object
    if (url.pathname.startsWith("/api/")) {
      // idFromName("default") always returns the same Durable Object instance.
      // This is how we ensure one shared persistent brain for the whole app.
      const id = env.RESEARCH_AGENT.idFromName("default");
      const agent = env.RESEARCH_AGENT.get(id);

      // Strip the /api prefix before forwarding to the Durable Object,
      // so /api/chat becomes /chat inside the DO's fetch handler
      const doUrl = new URL(request.url);
      doUrl.pathname = url.pathname.replace("/api", "");
      return agent.fetch(new Request(doUrl.toString(), request));
    }

    // Return null to let Cloudflare's asset server handle the request
    return new Response(null, { status: 404 });
    
  },
};

