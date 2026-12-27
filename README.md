# KrikBuzz Live

A local, beginner-friendly cricket match-centre MVP.

## Requirements
- Node.js 18 or newer
- VS Code (recommended)

## Run
1. Open this folder in VS Code.
2. Open Terminal > New Terminal.
3. Run `npm.cmd install` in Windows PowerShell.
4. Run `npm.cmd start`.
5. Open http://localhost:3000

Health check: http://localhost:3000/api/health

## Features
- Simulated live scoreboard and ball-by-ball WebSocket feed (one delivery every 3 seconds).
- Signup/login with password hashing.
- Over predictions: exact bucket 10 points, adjacent bucket 3 points, otherwise 0.
- Leaderboard, persisted fan chat, basic rate limiting and text moderation.
- Ask the Match answers a limited set of questions from stored demo data.
- WebSocket replay using the `since` sequence number.

## Notes
This is a local demonstration MVP. Match events are simulated, commentary is rule-based, Ask the Match is not an external AI model, and the JSON file is not intended for production or multi-server deployment. Do not use real personal passwords or sensitive data.
