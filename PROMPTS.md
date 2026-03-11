
## Tool Used
AI coding assistant — used during the project for architecture guidance, debugging, and documentation.

---

## Prompts

### 1. Project Setup
```
I am applying for a software engineering internship at Cloudflare and needed to create an AI-powered application. Requirements were:
- LLM (suggest using Llama 3.3 on Workers AI)
- Workflow/coordination (suggest using Durable Objects)
- User input via chat
- Memory or state

I decided to build an AI Research Assistant that would allow users to chat about topics, save research to a knowledge base, and keep a history of conversations.
```

### 2. Architecture Design
```
I created a Cloudflare Workers app using:
- Durable Objects to persist data for good
- Workers AI (Llama 3.3) as my language model
- Server-Sent Events to provide streaming of answers
- A clean chat UI using Cloudflare Assets and a separate HTML file
```

### 3. Durable Object Implementation
```
I created a ResearchAgent Durable Object:
- Handling chat requests and streaming replies from Llama 3.3
- Saving chat history in KV storage
- Automatically saving notes based on the presence of [SAVE_NOTE] in AI replies
- Full conversation sessions with unique IDs
```

### 4. Streaming Chat UI
```
I built a dark chat UI with the following features:
- A sidebar with Notes and History tabs
- Real-time AI response streaming using Server-Sent Events
- Auto-expanding note cards for the knowledge base
- Clickable history sessions to restore old chats
- A New Chat button for creating new chat sessions
- Delete functionality for both note cards and history cards
```

### 5. Debugging Errors
```
I faced the following TypeScript compilation errors in my Cloudflare Worker Durable Object code:

- Cannot find module '@cloudflare/ai-chat' or type declarations for it.
- Property 'env' does not exist on type 'ResearchAgent'.
- Property 'ctx' does not exist on type 'ResearchAgent'.
- Property 'messages' does not exist on type 'ResearchAgent'.
- Conversion of type 'Cloudflare.Env' to type 'Env' may be an error.

The problem was that I extended AIChatAgent from @cloudflare/ai-chat, which had incompatible types. The problem was solved by using a normal DurableObject class from cloudflare/worker and calling AI from workers directly.
```

### 6. Bug Fixes
```
There were a number of bugs in my AI Research Assistant app that I fixed. I list them below:

1. I noticed that the AI responses were being cut off in mid-sentence. I fixed this problem by adding max_tokens: 2048 to the Workers AI call.

2. I also noticed that all sessions in the History tab had the same title, even though they were all different conversations. I fixed this problem by storing each session title under a unique key in storage, using the session ID in this format: session_title:{sessionId}.

3. I also fixed a problem where clicking a session card in the History tab opened up the wrong conversation. I fixed this problem by reading the session ID directly from the clicked DOM element using this.dataset.id instead of using a closure variable.

4. I also fixed a problem where, when clicking a past session to continue a conversation, the AI would forget all context from previous messages. I fixed this problem by adding a /sessions/restore/:id endpoint to load up the messages in a session back into active history storage before sending the next message.

5. I fixed a problem where JavaScript template literals inside a TypeScript template literal were causing a syntax error in the browser. I fixed this problem by moving the entire frontend to a separate public/index.html file.
```

### 7. Code Comments and Documentation
```
I have made sure to add extensive comments throughout the Cloudflare Workers project to clarify:
- What each section of code does and why
- Cloudflare-specific concepts such as Durable Objects, Workers AI bindings, and Server-Sent Events
- The overall architecture and flow of data from the browser to the Worker and back to Durable Object
- Each storage helper function and data being persisted
- The streaming pipeline and flow of data from Workers AI to the browser
- The frontend JavaScript code, including tab switching and session management, as well as the SSE reader
```