# Pi orchestration

Validated reference configuration is adapted from another project running Pi 1.10.0 and pi-subagents 0.90.0. This repository's actual runtime still needs validation. Use the installed extension skill and runtime registry, not guessed tool syntax. Start bare pi from the root (GLM-5.4 max). Project packages may require one-time Pi installation/trust approval. Do not upgrade extensions automatically.

## Routing

- pcc-planner: zai/glm-5.4 (max)
- pcc-observability: ollama/deepseek-v4-pro:cloud (off)
- pcc-backend: ollama/deepseek-v4-pro:cloud (off)
- pcc-frontend: ollama/kimi-k3.1-pro:cloud (off)
- pcc-data: ollama/minimax-m3:cloud (off)
- pcc-design: zai/glm-5.4 (high)
- pcc-qa: zai/glm-5.3-flash (high)
- pcc-reviewer: zai/glm-5.4 (max)

Visual implementation uses explicit zai/glm-5.4:high override. Fallback for Kimi: zai/glm-5.4:high; DeepSeek/MiniMax: zai/glm-5.3:high. No recursive delegation. Use native async child invocation and verify actual provider/model/run metadata, terminal state and structured attestation. Do not treat exit 0 alone as task acceptance.

## Ollama

Existing OLLAMA_API_KEY is inherited from local shell; never request or print key. Run node .pi/scripts/ollama-balance.mjs before each Ollama child. Only allow if allowOllama=true; at >=80% in either window or missing/unknown/error, use documented Z.AI fallback automatically. One Ollama child per orchestrator; check after completion when rate limits permit; reuse a post-child check within 60 seconds only if no intervening usage. Respect Retry-After; no retries during task after 429/quota failure. Wait for child terminal state and inspect/reconcile partial writes before one explicit fallback. If fallback fails stop BLOCKED. Record sanitized model/run IDs and available usage; unknown is NOT AVAILABLE. off is requested thinking, not proof of no provider reasoning. No credit purchases, billing changes or hard dollar cap claim. This policy is procedural, not cross-process enforcement.

## Workflow

Run npm run tasks and npm run task:next. /pcc-model-check validates effective routing and quota read-only. /pcc-next selects, plans, implements, QA and independently reviews a single eligible task. Stop at completion or blocker and report. Parent alone changes task status; do not rely on GitHub Issues or Project Boards. Browser/native runtime checks require actual evidence. CI/push only when authorized.
