# FluentAI — AI English Coach (n8n-powered)

Full-stack English learning website: Grammar, Vocabulary, Sentence Correctness,
Quiz, Speaking/Debate (camera + mic), Reading, Writing — sab kuch AI se generate
hota hai. AI ka core automation ab **n8n workflow** ke andar hai, Groq API use
karte hue (free hai).

Pehle issue ye tha ke essay prompts, debate topics, quiz topics waghera baar baar
same aa rahe thay. Ab fix kar diya hai:
- Har generation request pe random theme/seed inject hota hai (n8n Code node me)
- Frontend last 6-8 generations ko `localStorage` me yaad rakhta hai aur wo list
  "avoid" ke tor pe bhejta hai, taake AI purani cheez repeat na kare
- Groq call me `temperature`, `frequency_penalty`, `presence_penalty` bhi set
  kiye hain taake output hamesha thora different aaye

## Project structure
```
fluentai/
  server.js                       -> Express backend. /api/chat endpoint
                                      n8n workflow ko call karta hai (core AI
                                      automation), aur agar n8n set na ho to
                                      Groq ko direct call karta hai (fallback)
  public/index.html               -> Poora frontend (UI + logic), single file
  n8n/fluentai-core-workflow.json -> n8n workflow (import karke chalana hai) —
                                      yehi asli "AI automation core" hai
  package.json
  .env.example                    -> copy to .env aur values bharo
```

## Setup — 4 steps (n8n + app dono)

### Step 1: n8n workflow import karo (ye hi core hai)
1. n8n.io pe free account bana lo (ya apna self-hosted n8n use karo).
2. n8n dashboard me **Import from File** karo aur `n8n/fluentai-core-workflow.json`
   select karo. Workflow ka naam hoga **"FluentAI - Core AI Engine"**.
3. n8n me **Settings > Environment Variables** me jaake ek variable add karo:
   ```
   GROQ_API_KEY = gsk_xxxxxxxx   (free key: https://console.groq.com/keys)
   ```
4. Workflow ko top-right se **Active** kar do.
5. Workflow ke pehle node **"Webhook - Receive Request"** ko open karo aur
   **Production URL** copy kar lo — kuch is tarah dikhega:
   ```
   https://your-n8n-instance.app.n8n.cloud/webhook/fluentai-chat
   ```

### Step 2: App install karo
```
npm install
```

### Step 3: `.env` banao
- `.env.example` ko copy karke `.env` bana lo
- Step 1 wala webhook URL paste karo:
  ```
  N8N_WEBHOOK_URL=https://your-n8n-instance.app.n8n.cloud/webhook/fluentai-chat
  GROQ_API_KEY=gsk_xxxxxxxx
  GROQ_MODEL=llama-3.3-70b-versatile
  PORT=3000
  ```
  (`GROQ_API_KEY` yahan sirf fallback ke liye hai — agar n8n down ho jaye to
  server direct Groq call kar lega, taake app kabhi bhi crash na ho.)

### Step 4: Server start karo
```
npm start
```
Browser me `http://localhost:3000` kholo (Chrome recommend hai, kyunke
Speaking/Debate feature mic ke liye Chrome ka Web Speech API use karta hai).

## Ye kaam kaise karta hai
- Browser kabhi bhi Groq ko direct call nahi karta — pehle apne server
  (`/api/chat`) ko call karta hai, jo aage n8n workflow ko forward karta hai.
- n8n workflow ke andar ek **Code node ("Build Varied Prompt")** hai jo
  har request pe random theme + random seed + "avoid these" instruction
  prompt me add karta hai — yehi variety ka asli logic hai.
- Uske baad n8n **HTTP Request node** Groq API ko call karta hai
  (`llama-3.3-70b-versatile` model), aur response wapas app tak pहुnchta hai.
- API key kabhi bhi browser code me nahi jaati — hamesha server/n8n ke
  andar hi rehti hai.

## Deploy karna (taake koi bhi use kar sake)
1. n8n workflow Active rehni chahiye (n8n cloud ya self-hosted, hamesha on).
2. Ye folder GitHub pe push karo (`.env` gitignored hai, kabhi commit mat karna).
3. Kisi bhi Node.js host pe deploy karo (Render, Railway, Fly.io, VPS).
4. Host pe environment variable `N8N_WEBHOOK_URL` set karo (aur chaho to
   fallback ke liye `GROQ_API_KEY`).
5. Start command: `npm start`.
