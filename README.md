# RAG Studio 2.0

A local-first, inspectable Retrieval-Augmented Generation workspace, built for small research libraries. Ask questions of your PDFs, Word documents, text, notes and source code. No account, external service, API key or LLM is required for keyword retrieval.

## Quick start

Requires Node.js 22.13+ (or Node 24+).

```bash
git clone https://github.com/ranbircgc/RAG-Project.git
cd RAG-Project
npm ci --omit=dev
npm start
```

Open **http://127.0.0.1:3000**. Do not open `index.html` directly. Use the **Knowledge library** to upload files or folders, and select the relevant sources. Ask a question or request a sampled overview. Click a citation to inspect its verbatim source passage and PDF page number; open **Diagnostics** to see the retrieval route, scores, timings and answer status. The browser also exports a JSON conversation/evidence report explicitly on request.

### Optional local AI

Install [Ollama](https://ollama.com/) and choose models appropriate for your RAM. Models and their downloads are managed by you, not RAG Studio.

```bash
# Start Ollama if it is not already running.
ollama serve

# In another terminal:
ollama pull qwen3:8b
ollama pull nomic-embed-text
```

Open the model settings in RAG Studio and **Refresh models**. Choose a locally installed chat model for generated answers, or **Extractive only** for immediate source passages. Select a local embedding model (e.g. nomic-embed-text) to enable BM25 + dense retrieval via Reciprocal Rank Fusion. The first query embeds selected passages in batches, and subsequent queries reuse the in-memory index; reselecting a model or changing its digest invalidates the index. You can also enable **Cross-document linked evidence**, an optional lightweight shared-term/identifier graph for finding related supporting passages; it is not equivalent to Microsoft's full GraphRAG entity/community indexing.

If your existing Ollama account has a cloud model installed/listed, that model remains optional. It is never the default and each question requires explicit consent before its retrieved text and question are sent to Ollama Cloud. Cloud quotas, terms and charges may apply. **No cloud model is needed.** To enforce entirely local inference at Ollama itself, follow the [official local-only configuration](https://docs.ollama.com/faq) (including `OLLAMA_NO_CLOUD=1`).

## Architecture

```
Local files (browser only)
   └─ PDF / DOCX / text readers → page-aware bounded chunks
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
- Mobile-responsive keyboard-accessible interface, visible privacy mode, source scope, previous-question context opt-in, retrieval diagnostics, source inspections, exports.

## Privacy and limitations

Documents and indexes are kept in browser memory and disappear on refresh/close. Removing a source removes its indexed passages and cached embeddings; previous chat answers and exported copies are separate. **Clear all** clears the library; **New conversation** clears the chat. No telemetry, analytics service, database or external font/CDN is used. When Ollama is selected, the app sends relevant source text to its loopback API; a cloud model is visibly marked and requires specific approval. Exports contain source data, so only share them intentionally.

Limit: 25 MB per file, 250 PDF pages, 60 sources, 1,500 passages, 500 selected passages for semantic embedding; a maximum 11,000 characters of evidence (approximately bounded, not exact tokenizer counts). PDF scans/images need separate OCR, and complex layout/tables may lose structure. DOCX archives receive a bounded directory preflight, but parsing untrusted documents remains a risk. Don't expose the unauthenticated local server on a public network. Local/cloud model classification uses Ollama-reported names and metadata; configure Ollama's local-only mode if network isolation is essential. Prompt injection remains possible even with untrusted-data instructions and output checks; the app grants no tools or actions. The dense score cutoff is a heuristic, not a confidence probability. The optional graph links shared terms, not confirmed relationships. For large enterprise libraries consider persistent vector indexes and multi-user authorization rather than exposing this single-user app.

## Verification

```bash
npm ci
npm test
npm run benchmark
npx playwright-core install chromium --only-shell
npm run test:browser
```

Set `CHROMIUM_EXECUTABLE` to an installed Chromium-compatible binary if preferred. The default automated tests use synthetic documents and mocked Ollama HTTP responses; no paid requests or user documents are used.

Optional real-model verification (local Ollama must already be running, with the named models installed):

```bash
ollama pull all-minilm:22m  # 46 MB compact embedding model
ollama pull qwen3:8b       # larger local chat model; skip if already installed
npm run test:live
```

The smoke test refuses non-local model tags and uses only fictional documents. Set `RAG_TEST_CHAT` or `RAG_TEST_EMBED` to alternate installed local models. See [research and decisions](RESEARCH.md) for benchmark setup, comparisons, tradeoffs and future work.

The benchmark is small and transparent, not a general RAG accuracy claim. On 10 fictional relevant-query and 5 irrelevant-query examples, v2 BM25 hits 10/10 top-1 vs the previous scorer's 8/10, and abstains correctly on 5/5 absent queries vs 0/5 before.

`RAG_PORT=3001 npm start` selects an alternative loopback port when 3000 is occupied.
