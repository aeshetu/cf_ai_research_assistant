# CF AI Research Assistant

An AI chat assistant developed on Cloudflare's developer platform. Chat with an AI to research any topic, automatically save the results to a persistent knowledge base, and revisit the conversation history at any time.

**Live Demo:** https://cf-ai-research-assistant.aser1234be.workers.dev

---

## Features

- **AI Chat** — Real-time streaming chat powered by Llama 3.3 on Cloudflare Workers AI
- **Auto-save Notes** — Research results are automatically saved to a persistent knowledge base
- **Conversation History** — All past conversations are saved and can be resumed at any time
- **Knowledge Base** — View, expand, and delete saved research notes from the sidebar
- **Context-aware** — The AI uses the saved notes to provide context-aware answers
---

## Tech Stack

| Component | Technology |
|---|---|
| Runtime | Cloudflare Workers |
| LLM | Llama 3.3 (`@cf/meta/llama-3.3-70b-instruct-fp8-fast`) via Workers AI |
| State & Memory | Durable Objects with built-in KV storage |
| Streaming | Server-Sent Events (SSE) |
| Frontend | Vanilla HTML/CSS/JS served via Cloudflare Assets |

---

## Project Structure
```
cf-ai/
├── src/
│   └── index.ts        # Worker entry point + ResearchAgent Durable Object
├── public/
│   └── index.html      # Chat UI frontend
├── wrangler.jsonc       # Cloudflare configuration
├── README.md
└── PROMPTS.md
```

---

## How to Run Locally

### Prerequisites
- Node.js 18+
- A Cloudflare account (free tier works)
- Wrangler CLI installed and authenticated

### Setup

1. Clone the repository:
```bash
git clone https://github.com/YOUR_USERNAME/cf_ai_research_assistant.git
cd cf_ai_research_assistant
```

2. Install dependencies:
```bash
npm install
```

3. Deploy to Cloudflare (local dev requires a workers.dev subdomain):
```bash
npx wrangler deploy
```

4. Open the deployed URL shown in the terminal output.

---

## How to Use

1. **Research a topic** — Simply type any question or topic into the chat window and press Send
2. **Auto-saved notes** — A summary of each conversation will be automatically saved to your Knowledge Base (left sidebar, under the Notes tab)
3. **View past chats** — Click the History tab to view all past conversations
4. **Resume a chat** — Click on any past conversation to resume, then simply send a message to continue the conversation
5. **Delete notes/chats** — Click the ✕ button on any note or conversation card to delete the conversation or note

---

## Architecture
```
Browser
   │
   ▼
Cloudflare Worker (src/index.ts)
   │  Routes /api/* requests to the Durable Object
   │  Serves static assets from /public
   │
   ▼
ResearchAgent (Durable Object)
   │  Single persistent instance
   │  Handles chat, notes, and session storage
   │
   ▼
Workers AI (Llama 3.3)
   │  Streaming responses via SSE
   │  Auto-saves notes using [SAVE_NOTE] tags
```

The `ResearchAgent` Durable Object is the "brain" of this conversation flow, which keeps track of conversation history, research notes, and session persistence using Cloudflare's built-in key-value storage.