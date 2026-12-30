# RAG Studio v2 — design and evaluation notes

## Plan and audit

The original code was a simple lexical RAG browser app, not a full GraphRAG system. It flattened PDF pages, read documents through outdated third-party script CDN bundles, returned arbitrary top passages for unanswerable questions, silently swallowed ingestion failures, and proxied all paths under the Ollama API (including potentially destructive routes). Some controls were decorative, while the cloud-default behavior conflicted with its privacy copy.

The release prioritizes reliable retrieval, evidence traceability and data boundaries over adding expensive infrastructure.

## Comparative research (official project documentation)

| Reference | What is valuable | What RAG Studio adopts |
|---|---|---|
| [Open WebUI RAG essentials](https://docs.openwebui.com/getting-started/essentials/) and [document settings](https://docs.openwebui.com/features/knowledge/document-settings/) | Local embedding engines, hybrid keyword/vector retrieval, adjustable top-k, document scopes, consistent embedding dimensions | Optional local vectors, BM25, RRF, scope selection, query-specific evidence budget, digest-based cache |
| [RAGFlow retrieval tests](https://github.com/infiniflow/ragflow/blob/main/docs/guides/dataset/retrieval_testing.md) and [chat configuration](https://github.com/infiniflow/ragflow/blob/main/docs/guides/chat/chat_configuration.md) | Inspectable chunks and relevance scores; traceable answers, metadata, configurable retrieval | Page-level references, evidence viewer and diagnostics, explicit insufficient-evidence behavior, fixture evaluation |
| [AnythingLLM document workflow](https://docs.anythingllm.com/chatting-with-documents/introduction) and [privacy model](https://docs.anythingllm.com/features/privacy-and-data-handling) | Local single-user workflows, understandable scope and data deletion limits | Browser-memory library, explicit cloud opt-in, per-file removal and chat/export boundaries |
| [Microsoft GraphRAG indexing](https://microsoft.github.io/graphrag/index/overview/) and [indexing methods](https://microsoft.github.io/graphrag/index/methods/) | Entity/relationship and community-level graph indexing for multi-hop and global questions; cheaper co-occurrence-based alternatives | Optional lightweight cross-document shared-term/identifier links as a retrieval aid, not a claim of full GraphRAG equivalence. No LLM entity extraction or community summaries; those require separate evidence/evaluation and larger indexing cost. |

## Retrieval implementation rationale

- [Dense Passage Retrieval (Karpukhin et al., 2020)](https://aclanthology.org/2020.emnlp-main.550/) illustrates the complementary role of learned passage embeddings to traditional lexical search. BM25 supports exact identifiers and numbers without a model, while optional dense retrieval helps synonym/paraphrase queries.
- [Reciprocal Rank Fusion (Cormack et al., SIGIR 2009)](https://research.google/pubs/reciprocal-rank-fusion-outperforms-condorcet-and-individual-rank-learning-methods/) merges ranked lists without pretending BM25 scores and cosine similarity use the same scale. The implementation uses k=60, top 30 from each list, with an explicitly heuristic .45 cosine filter. Graph expansion is opt-in and only adds passages sharing distinctive rare terms/identifiers across documents.
- [Ollama embeddings](https://docs.ollama.com/capabilities/embeddings): same installed model for documents and questions, normalized vectors, batched /api/embed. Document embeddings are cached by model digest and passage ID. Indexing is limited to 500 passages so a small laptop is not unexpectedly burdened.
- [PDF.js API](https://mozilla.github.io/pdf.js/api/draft/module-pdfjsLib.html) and [Mammoth](https://github.com/mwilliamson/mammoth.js/blob/master/README.md): text-only extraction with page provenance, same-origin assets, no converted HTML insertion.
- [OWASP RAG Security Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/RAG_Security_Cheat_Sheet.html) and [OWASP Prompt Injection](https://genai.owasp.org/llmrisk/llm01-prompt-injection/): separate system instructions from untrusted document data, bound context, validate outputs deterministically, avoid tools and external actions, restrict proxy, and make data movement visible. This minimizes but does not eliminate injection risk.

## Reproducible evaluation

`npm run benchmark` reproduces the old scoring/fallback algorithm on 10 small synthetic passages and compares it to current keyword ranking on 10 known-source questions and 5 out-of-corpus questions. It reports top-1, hit@3, mean reciprocal rank, and correct no-result abstention. It deliberately does not claim end-to-end correctness, generalize to external corpora, or treat fake embeddings as a model-quality benchmark.

| Metric | Old lexical scorer | BM25 v2 |
|---|---:|---:|
| Top-1 | 8/10 | 10/10 |
| Hit@3 | 8/10 | 10/10 |
| MRR | 0.800 | 1.000 |
| Correct abstention (out-of-corpus) | 0/5 | 5/5 |

Unit/HTTP tests cover retrieval, Unicode, chunking, cross-document link expansion, malformed model output, source citation integrity, allowed API routes and cloud consent. Actual browser tests upload synthetic PDF, DOCX and text, validate page/quote inspecting, source filters, mobile controls, export, semantic cache and cancellation using a mock Ollama endpoint. Real model behavior varies, and available model/prompt choices should be tested on your own corpus.

Mac M3 / Chrome / Ollama 0.32.8 smoke test verified the official [all-minilm:22m](https://ollama.com/library/all-minilm:22m) (46 MB Apache-2.0 model, 384-dimensional embeddings): a paraphrased query about compensation for business trip spending retrieved the intended fictional expense-policy passage at cosine 0.530 versus an irrelevant refrigerator passage at −0.029. The installed qwen3:8b model answered a synthetic PDF question correctly (17 cycles), with page 2 and its verbatim quote verified. It initially emitted the exact structured quote without an inline number, so v2 now appends only verified structured citation IDs as a source list when necessary. This is a smoke test, not a broad semantic/LLM quality evaluation.

## Next work, by value

1. Real corpus evaluation with labeled source-page relevancy and claim-level faithfulness checks; calibrate dense threshold per embedding model.
2. Optional persistent local index with explicit privacy controls, advanced table and layout parsing. OCR for scans and image documents is implemented in 2.1.
3. Optional local reranking with benchmarked benefit; evaluate tradeoffs against model latency and memory.
4. True entity graph, entity resolution and community summaries only when corpus-scale benchmarks show improvement; do not relabel simple keyword links as full GraphRAG.
5. Multi-user authentication, tenant isolation, rate limits and monitoring if deploying beyond loopback. Not required for current personal use.


## 2.1: local optical character recognition

- [Apple Vision](https://developer.apple.com/documentation/vision/recognizing-text-in-images) provides on-device text detection and per-line recognition confidence, with no external model download or API key; use the accurate recognition mode for the Mac. The native helper is compiled once per server process and receives the raster only via stdin.
- [Tesseract.js documentation](https://github.com/naptha/tesseract.js/blob/master/docs/faq.md) explains the PDF rendering requirement and handwriting limitations shared with its Tesseract engine. We use installed native Tesseract as a cross-platform English print fallback instead of shipping a remote CDN or presenting handwriting as universally accurate.
- PDF.js remains the text-layer parser; automatic OCR of image-only pages and optional OCR of all mixed pages preserve page provenance. The UI flags OCR confidence and missing/failed pages. Checked source quotations authenticate the extracted text only, not the original image; always verify the original image in important cases.
- Same-origin-only security still applies to the OCR route; request body, decoded dimensions, concurrency, time and output sizes are bounded. No arbitrary OCR commands, paths, model downloads, external hosts or cloud image uploads are accepted.

## Interface design refresh

The research desk uses a warm neutral canvas with a navy navigation rail, indigo evidence controls, native serif display type and a legible sans-serif work area. Visual hierarchy and consistently placed controls follow [Apple Human Interface Guidelines: Typography](https://developer.apple.com/design/human-interface-guidelines/typography) and [Layout](https://developer.apple.com/design/human-interface-guidelines/layout). Text contrast, keyboard focus and control target sizing are informed by [WCAG 2.2](https://www.w3.org/TR/WCAG22/). This is a local-only presentation refresh; no external fonts, assets or network dependencies were added.
