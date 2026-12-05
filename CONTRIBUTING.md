# Contributing to SolarTwin

Thank you for contributing to SolarTwin!

## Local Development

1. Create and activate a Python 3.11+ environment and install dependencies:
   ```bash
   pip install -r requirements.txt
   ```
2. Copy `.env.example` to `.env` if you want to enable Gemini Vision reconstruction (`GEMINI_API_KEY`). Without a key, the offline Depth Anything V2 + SegFormer pipeline is used automatically.
3. Start the server:
   ```bash
   python server.py
   ```
4. Open http://localhost:8000 in your browser.

## Running Checks

- JavaScript syntax check:
  ```bash
  node --check app.js
  ```
- Python test suite:
  ```bash
  pytest tests
  ```

## Guidelines
- Never commit `.env` files or API keys.
- Keep all coordinate math consistent with `app.js` conventions (`+x` East, `+z` South, `y = 0` roof eave plane).
