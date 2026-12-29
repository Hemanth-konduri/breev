# Breev

[Open Breev](https://breev-chat.vercel.app/) · [Mobile setup](client/MOBILE.md) · [Media storage](server/STORAGE.md)

Breev pairs everyday chat and calls with **Little Letters**, a place to write something longer and keep a printable copy. The same account works across the browser and mobile clients.

![Breev home screen](docs/screenshots/breev-01-home.webp)

## What you can do

- Start a conversation, see typing activity and share media.
- Create a poll in a group chat or switch to a voice or video call.
- Compose a letter with attachments and export it as a PDF.

| Conversations | Sign in |
| --- | --- |
| ![Breev conversation view](docs/screenshots/breev-02-chat.webp) | ![Breev account sign-in](docs/screenshots/breev-03-login.webp) |

## Inside the app

[The client](client) uses React, TypeScript, Vite and Tailwind CSS. Capacitor packages the web interface for Android and iOS. [The server](server) uses Express and Socket.IO for messaging and call signalling. WebRTC carries audio and video. PostgreSQL persists application records.

## Run locally

Use Node.js 22 and npm. Start with a provisioned Breev PostgreSQL database. The private schema, service credentials and mobile provider configuration are excluded from the repository.

| Terminal | Setup | Start |
| --- | --- | --- |
| Server | In `server`, run `npm ci` and copy [.env.example](server/.env.example) to `.env`. | `npm run dev` |
| Client | In `client`, run `npm ci` and copy [.env.example](client/.env.example) to `.env`. | `npm run dev` |

Set the server database URL, independent token and OTP secrets, and the client origin. Configure an email provider for verification. Visit [localhost:5173](http://localhost:5173) with the server listening on port 5000. Run `npm run build` in each directory to produce the web and server bundles.

For push notifications, supply your own Firebase configuration locally. Never put server credentials in client environment variables.
