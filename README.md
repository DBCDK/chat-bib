# SkoleGPT / ChatBib – DBCs NextChat-fork

Chat-bib is a fork of [NextChat](https://github.com/ChatGPTNextWeb/NextChat), one of the most popular AI-Chat frontends.

It is used for 
- https://chat.skolegpt.dk
- https://chatbib.dk
- Internal chat-documentation tool

<small>**Why fork?** Development of NextChat has halted, and misses security fixes. And our use case is also slightly different:  we use it for deploying different customized chat solutions on top of a single openai-api-compatible inference endpoint, where the original NextChat was more targeted towards being a tool for using different inference endpoints.</small>

Current version is very specific to the ChatBib and SkoleGPT, but the more different deployments we make, the more general it will become.

## Getting started developing

Create a new `.env.local` like:

```bash
APP=skolegpt
LLMTOKEN=...
```

Then run:

```bash
npm install
npm run build:styles
npm run dev
```

Now the development server starts, and the app can be opened <http://localhost:3000> in your browser, and will update as the source changes.

The development server is slightly different from deployment. To run the deployed version do:

```bash
npm run build
npm start
```

## Sharing assistants on SkoleTube

Set these variables on the SkoleGPT server. For local testing, add them to `.env.local`. Keep both secrets out of Git.

**When a user shares an assistant**

* `SKOLETUBE_PARTNER_ID` tells SkoleTube which app is uploading the assistant.
* SkoleGPT uses `SKOLETUBE_SECRET` to create a token that expires after five minutes. SkoleTube checks the token to verify that the upload comes from SkoleGPT.

**When a user opens a shared assistant**

* `SKOLETUBE_REDIRECT_URI` is the address SkoleTube sends the user to with a temporary code. It must match the URL registered with SkoleTube exactly, for example `https://chat.skolegpt.dk/callback`.
* `SKOLETUBE_CLIENT_ID` tells SkoleTube which app is asking to download the assistant.
* SkoleGPT sends `SKOLETUBE_CLIENT_SECRET` along with the client ID and the temporary code. SkoleTube checks these details before giving SkoleGPT an access token to download the file.
