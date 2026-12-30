# RAG Studio 2.1

A local-first, inspectable Retrieval-Augmented Generation workspace, built for small research libraries. Ask questions of your PDFs, images, Word documents, handwritten notes, text and source code. No account, external service, API key or LLM is required for keyword retrieval.

## Quick start

Install [Node.js](https://nodejs.org/) 24 or newer (recommended), or Node 22.13+ in the 22.x release line, with npm. Works from a local terminal on macOS, Windows or Linux; model downloads and OCR setup are optional. Internet is needed for the first dependency installation. No account or paid API is required for keyword search.

**Get the source:** clone using Git, or open [the repository](https://github.com/ranbircgc/RAG-Project), select **Code > Download ZIP**, extract it, and open a terminal in the extracted folder (normally `RAG-Project-main`). If you use Git:

```bash
git clone https://github.com/ranbircgc/RAG-Project.git
cd RAG-Project
```

From that project folder, run these commands in Terminal, PowerShell or Command Prompt:

```bash
npm ci --omit=dev
npm start
```

If PowerShell blocks the npm script, use `npm.cmd ci --omit=dev` and `npm.cmd start` instead. Leave the terminal running, then open **http://127.0.0.1:3000**. Press Ctrl+C in the terminal to stop the server. Do not open `index.html` directly. Use the **Knowledge library** to upload files or folders, and select the relevant sources. Ask a question or request a sampled overview. Click a citation to inspect its verbatim source passage and PDF page number; open **Diagnostics** to see the retrieval route, scores, timings and answer status. The browser also exports a JSON conversation/evidence report explicitly on request.

**Try without Ollama:** save a text file called `sample.txt` containing `The inspection takes 27 hours.` Upload it using **Add documents**, select **Extractive only** if a model is detected, and ask `How long does the inspection take?` The response contains the quoted source passage and a clickable file citation. This is actual keyword retrieval, not a generated answer. Refreshing or closing the app clears this session-only library.

**Check startup:** open `http://127.0.0.1:3000/api/health` in the browser; it should show `{"status":"ok"}`. If Ollama is not installed, the model selector will use extractive search; an unavailable Ollama model catalog is expected, not a failed app. For an occupied port, see the alternative-port instructions below.

### Local OCR for scans, images and handwritten notes

Upload PNG, JPG/JPEG, WebP or BMP images, image-only scanned PDFs, or ordinary PDFs. RAG Studio first reads the embedded text layer; pages with no visible text are rendered locally and recognized automatically. Enable **Also OCR every PDF page** before uploading mixed PDFs (for instance, printed forms with handwritten annotations); remove and re-add an already indexed file to change that option. The library reports page OCR progress, warnings and estimated recognition confidence, and **Stop import** cancels an ongoing scan or batch without losing files already indexed. The in-progress file is not added; retry it when ready. Some native file decoding may finish before cancellation completes. Citations identify the OCR engine and original page. The app never invents text to fill gaps in OCR. Verify handwriting, numeric values, tables and low-confidence text against the original.

- macOS: uses [Apple Vision text recognition](https://developer.apple.com/documentation/vision/vnrecognizetextrequest) locally, including clear handwritten text. Install Xcode Command Line Tools once if needed (xcode-select --install); the small native helper is compiled into an OS temporary directory, and image bytes are streamed in memory. No paid service or Ollama is required.
- Linux / Windows: optional [Tesseract CLI](https://tesseract-ocr.github.io/tessdoc/Installation) on PATH with English language data. On Debian/Ubuntu, install the `tesseract-ocr` and `tesseract-ocr-eng` packages; on Windows follow the linked installer guidance and add the executable directory to PATH. Confirm `tesseract --version` and `tesseract --list-langs` (must include `eng`). This fallback is designed primarily for printed text and is not reliable for handwriting. Native PDFs and other supported document formats still work without either OCR engine.
- OCR uploads only a rasterized page or image to the loopback server on the same device; no images are sent to cloud models. Optional cloud text generation still requires per-question approval. OCR does not support arbitrary diagrams, math notation or document-layout understanding.

### Optional local AI

Install [Ollama](https://docs.ollama.com/quickstart) and choose models appropriate for your RAM. Models and their downloads are managed by you, not RAG Studio. Open the Ollama desktop app on macOS/Windows, or start its local server if it is not already running. On Linux this can be done with `ollama serve` in a dedicated terminal; leave it running.

```bash
# In a separate terminal, after Ollama is running:
ollama pull qwen3:1.7b
ollama pull nomic-embed-text
ollama list
```

For larger-memory systems, `qwen3:8b` is another option; model downloads and runtime memory use are separate requirements.

Open the model settings in RAG Studio and **Refresh models**. Choose a locally installed chat model for generated answers, or **Extractive only** for immediate source passages. Select a local embedding model (e.g. nomic-embed-text) to enable BM25 + dense retrieval via Reciprocal Rank Fusion. The first query embeds selected passages in batches, and subsequent queries reuse the in-memory index; reselecting a model or changing its digest invalidates the index. You can also enable **Cross-document linked evidence**, an optional lightweight shared-term/identifier graph for finding related supporting passages; it is not equivalent to Microsoft's full GraphRAG entity/community indexing.

If your existing Ollama account has a cloud model installed/listed, that model remains optional. It is never the default and each question requires explicit consent before its retrieved text and question are sent to Ollama Cloud. Cloud quotas, terms and charges may apply. **No cloud model is needed.** To enforce entirely local inference at Ollama itself, follow the [official local-only configuration](https://docs.ollama.com/faq) (including `OLLAMA_NO_CLOUD=1`).

## Architecture

```
Local files (on-device)
   └─ PDF / image OCR / DOCX / text readers → page-aware bounded chunks
                                  ├─ BM25 sparse search
                                  ├─ optional Ollama embeddings → cosine → RRF
                                  └─ optional rare-term evidence links
                                      ↓
                            source-filtered evidence budget
                                      ↓
              extractive evidence OR explicit local/cloud generation
                                      ↓
                       citation ID + verbatim quote checks / fallback
```

- Real PDF parsing with original page locators, DOCX text extraction and supported plain-text formats. Local npm dependencies replace remotely loaded scripts and fonts.
- Unicode-aware BM25 with filename metadata, optional local dense vectors, rank fusion, bounded context, deduplication, explicit source selection and per-file removal.
- True no-match abstention for zero lexical/eligible semantic candidates. Broad summaries use a **bounded sample**, not all pages.
- The model must produce answer JSON with source IDs and exact supporting quotes. If validation fails, only original evidence is shown. This checks references, **not factual entailment or every model claim**.
- Loopback-only service, explicit same-origin/API route allowlist, no destructive Ollama routes, constrained request/response sizes, timeouts, stop control and no tool execution or web search.
- Mobile-responsive keyboard-accessible interface with an editorial paper-and-ink palette, local serif display type and readable sans-serif controls. Visible privacy mode, source scope, previous-question context opt-in, retrieval diagnostics, source inspections, exports.

## Privacy and limitations

Documents and indexes are kept in browser memory and disappear on refresh/close. OCR sends a bounded rasterized image to the local server, which passes it by stdin to a local recognition process without storing the document on disk. Removing a source removes its indexed passages and cached embeddings; previous chat answers and exported copies are separate. **Clear all** clears the library; **New conversation** clears the chat. No telemetry, analytics service, database or external font/CDN is used. When Ollama is selected, the app sends relevant source text to its loopback API; a cloud model is visibly marked and requires specific approval. Exports contain source data, so only share them intentionally.

Limit: 25 MB per file, 250 PDF pages, 60 sources, 1,500 passages, 500 selected passages for semantic embedding; a maximum 11,000 characters of evidence (approximately bounded, not exact tokenizer counts). OCR input is scaled to at most 8 megapixels (6,000 pixels per dimension) and 24 MB per page; unrecognized or failed pages are flagged, and files with no readable text are rejected. Complex layout/tables and handwriting may lose structure or contain transcription errors. DOCX archives receive a bounded directory preflight, but parsing untrusted documents remains a risk. Don't expose the unauthenticated local server on a public network. Local/cloud model classification uses Ollama-reported names and metadata; configure Ollama's local-only mode if network isolation is essential. Prompt injection remains possible even with untrusted-data instructions and output checks; the app grants no tools or actions. The dense score cutoff is a heuristic, not a confidence probability. The optional graph links shared terms, not confirmed relationships. For large enterprise libraries consider persistent vector indexes and multi-user authorization rather than exposing this single-user app.

## Verification

```bash
npm ci
npm test
npm run benchmark
npx playwright-core install chromium --only-shell
npm run test:browser
```

If the Playwright browser download is blocked by your network, set `CHROMIUM_EXECUTABLE` to an installed Chromium-compatible executable and rerun the browser tests. On macOS/Linux, use `CHROMIUM_EXECUTABLE="/path/to/chrome" npm run test:browser`; in PowerShell, use `$env:CHROMIUM_EXECUTABLE="C:\path\to\chrome.exe"` followed by `npm run test:browser`. The default automated tests use synthetic documents and mocked Ollama HTTP responses; no paid requests or user documents are used. Optional live native OCR test on a machine with a supported engine: npm run test:ocr (uses synthetic printed images, handwriting-style script, hand-lettered strokes, and scanned/mixed PDF fixtures; the handwriting cases require Apple Vision accuracy).

Optional real-model verification (local Ollama must already be running, with the named models installed):

```bash
ollama pull all-minilm:22m  # 46 MB compact embedding model
ollama pull qwen3:8b       # larger local chat model; skip if already installed
npm run test:live
```

The smoke test refuses non-local model tags and uses only fictional documents. Set `RAG_TEST_CHAT` or `RAG_TEST_EMBED` to alternate installed local models. See [research and decisions](RESEARCH.md) for benchmark setup, comparisons, tradeoffs and future work.

The benchmark is small and transparent, not a general RAG accuracy claim. On 10 fictional relevant-query and 5 irrelevant-query examples, v2 BM25 hits 10/10 top-1 vs the previous scorer's 8/10, and abstains correctly on 5/5 absent queries vs 0/5 before.

When port 3000 is occupied, choose another loopback port and open the matching URL:

- macOS/Linux: `RAG_PORT=3001 npm start`
- Windows PowerShell: `$env:RAG_PORT="3001"; npm start`
- Windows Command Prompt: `set RAG_PORT=3001&& npm start`

Then open `http://127.0.0.1:3001`. Keep the server bound to loopback; do not expose it publicly. If npm reports an unsupported engine, use a supported Node release and rerun `npm ci`. If OCR is unavailable, verify the local OCR engine and English language data, or continue using native-text documents.
