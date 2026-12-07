# Security Policy

## API Key Handling
- Store `GEMINI_API_KEY` in a local `.env` file (excluded from Git via `.gitignore`).
- Never hardcode API keys in `app.js`, `index.html`, or any committed file.
- All Gemini Vision and prompt requests are proxied through the FastAPI backend (`server.py`) so server-configured keys are never sent to the browser.

## Reporting Issues
If you discover a security concern or accidental credential exposure, please rotate the affected key immediately and open a private report with the repository maintainer.
