"use client";

import { useCallback, useEffect, useState } from "react";

/* ====== Storage model ====== */
const LS_LIST = "emoji-forge:workspaces";
const LS_ACTIVE = "emoji-forge:active-ws";
const LS_MOCK = "emoji-forge:mock";

function lsGet(key: string): string | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}
function lsSet(key: string, val: string) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(key, val);
  } catch {}
}
function lsRemove(key: string) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(key);
  } catch {}
}

function isValidSubdomain(s: unknown): s is string {
  return typeof s === "string" && /^[a-z0-9][a-z0-9-]{0,20}$/.test(s);
}
function parseWorkspace(input: string): string | null {
  const s = (input || "").trim().toLowerCase();
  if (!s) return null;
  let m = s.match(/^https?:\/\/([a-z0-9][a-z0-9-]{0,20})\.slack\.com/);
  if (m) return m[1];
  m = s.match(/^([a-z0-9][a-z0-9-]{0,20})\.slack\.com/);
  if (m) return m[1];
  if (isValidSubdomain(s)) return s;
  return null;
}
function workspaceUrl(name: string) {
  return `https://${name}.slack.com/customize/emoji`;
}

function slugFromPrompt(p: string) {
  const slug =
    (p || "emoji")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40) || "emoji";
  return slug;
}
function filenameFromPrompt(prompt: string) {
  return `${slugFromPrompt(prompt)}.png`;
}

function loadSvgToImage(svgString: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("SVG failed to render"));
    const encoded = encodeURIComponent(svgString)
      .replace(/'/g, "%27")
      .replace(/"/g, "%22");
    img.src = `data:image/svg+xml;charset=utf-8,${encoded}`;
  });
}

function imageToBlob(image: HTMLImageElement): Promise<Blob | null> {
  return new Promise((resolve) => {
    const c = document.createElement("canvas");
    c.width = 128;
    c.height = 128;
    const ctx = c.getContext("2d");
    if (ctx) ctx.drawImage(image, 0, 0, 128, 128);
    c.toBlob((blob) => resolve(blob), "image/png");
  });
}

function openInNewTab(url: string) {
  const a = document.createElement("a");
  a.href = url;
  a.target = "_blank";
  a.rel = "noopener noreferrer";
  document.body.appendChild(a);
  a.click();
  a.remove();
}

function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/* --- Mock mode: a canned SVG for testing downstream flows (copy, download,
 * Add to Slack) without burning Anthropic credits. Enable with ?mock=1,
 * sticky in localStorage until ?mock=0. --- */
const MOCK_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128">
  <polygon points="30,42 24,14 58,36" fill="#7A4AE0" stroke="#4B2B99" stroke-width="3" stroke-linejoin="round"/>
  <polygon points="98,42 104,14 70,36" fill="#7A4AE0" stroke="#4B2B99" stroke-width="3" stroke-linejoin="round"/>
  <polygon points="33,38 31,22 49,34" fill="#A98DEE"/>
  <polygon points="95,38 97,22 79,34" fill="#A98DEE"/>
  <circle cx="64" cy="74" r="38" fill="#7A4AE0" stroke="#4B2B99" stroke-width="3"/>
  <circle cx="50" cy="70" r="6" fill="#1A1033"/>
  <circle cx="78" cy="70" r="6" fill="#1A1033"/>
  <circle cx="52" cy="68" r="2" fill="#FFFFFF"/>
  <circle cx="80" cy="68" r="2" fill="#FFFFFF"/>
  <polygon points="64,82 60,86 68,86" fill="#FFB1D8"/>
  <path d="M 56 92 Q 64 96 72 92" stroke="#1A1033" stroke-width="3" fill="none" stroke-linecap="round"/>
  <rect x="2" y="2" width="38" height="14" rx="7" fill="#1A1033"/>
  <text x="21" y="12" font-family="monospace" font-size="9" font-weight="700" fill="#FFFFFF" text-anchor="middle">TEST</text>
</svg>`;

/* ====== Types ====== */
type ItemState = "generating" | "success" | "error";

interface HistoryItem {
  id: string;
  prompt: string;
  state: ItemState;
  svg?: string;
  image?: HTMLImageElement;
  blob?: Blob | null;
  error?: string;
  errorTitle?: string;
  sent?: boolean;
  copied?: boolean;
}

const SUGGESTIONS = [
  "a smug orange tabby with sunglasses",
  "a sparkling coffee cup",
  "a tired monstera plant",
  "a slice of sentient pizza shrugging",
  "deadline-stress-sweat-drop",
];

export default function Page() {
  const [hydrated, setHydrated] = useState(false);
  const [mockEnabled, setMockEnabled] = useState(false);
  const [history, setHistory] = useState<HistoryItem[]>([]);
  const [prompt, setPrompt] = useState("");
  const [workspaces, setWorkspaces] = useState<string[]>([]);
  const [activeWs, setActiveWsState] = useState<string | null>(null);
  const [wsDropdownOpen, setWsDropdownOpen] = useState(false);
  const [addWsModalOpen, setAddWsModalOpen] = useState(false);
  const [addWsInput, setAddWsInput] = useState("");
  const [addWsError, setAddWsError] = useState("");
  const [removeTarget, setRemoveTarget] = useState<string | null>(null);

  /* --- Hydrate from storage + URL params --- */
  useEffect(() => {
    try {
      const raw = lsGet(LS_LIST);
      let list: string[] = [];
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) list = parsed.filter(isValidSubdomain);
      }
      setWorkspaces(list);
      const stored = lsGet(LS_ACTIVE);
      const active =
        stored && list.includes(stored) ? stored : list[0] || null;
      setActiveWsState(active);
    } catch {}

    const params = new URLSearchParams(window.location.search);
    const mockParam = params.get("mock");
    if (mockParam === "1") {
      lsSet(LS_MOCK, "1");
      setMockEnabled(true);
    } else if (mockParam === "0") {
      lsRemove(LS_MOCK);
      setMockEnabled(false);
    } else {
      setMockEnabled(lsGet(LS_MOCK) === "1");
    }
    setHydrated(true);
  }, []);

  /* --- Persist workspaces --- */
  useEffect(() => {
    if (!hydrated) return;
    lsSet(LS_LIST, JSON.stringify(workspaces));
  }, [workspaces, hydrated]);

  useEffect(() => {
    if (!hydrated) return;
    if (activeWs) lsSet(LS_ACTIVE, activeWs);
    else lsRemove(LS_ACTIVE);
  }, [activeWs, hydrated]);

  /* --- Paint canvases on each render --- */
  useEffect(() => {
    history.forEach((item) => {
      if (item.state !== "success" || !item.image) return;
      const main = document.querySelector(
        `canvas[data-id="${item.id}"][data-slot="main"]`,
      ) as HTMLCanvasElement | null;
      const small = document.querySelector(
        `canvas[data-id="${item.id}"][data-slot="small"]`,
      ) as HTMLCanvasElement | null;
      if (main) {
        const ctx = main.getContext("2d");
        if (ctx) {
          ctx.clearRect(0, 0, 128, 128);
          ctx.drawImage(item.image, 0, 0, 128, 128);
        }
      }
      if (small) {
        const ctx = small.getContext("2d");
        if (ctx) {
          ctx.clearRect(0, 0, 32, 32);
          ctx.drawImage(item.image, 0, 0, 32, 32);
        }
      }
    });
  }, [history]);

  /* --- Scroll to bottom when new message arrives --- */
  useEffect(() => {
    if (history.length === 0) return;
    requestAnimationFrame(() => {
      window.scrollTo({
        top: document.documentElement.scrollHeight,
        behavior: "smooth",
      });
    });
  }, [history.length]);

  /* --- Escape closes modals/dropdown --- */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (addWsModalOpen) setAddWsModalOpen(false);
      else if (removeTarget) setRemoveTarget(null);
      else if (wsDropdownOpen) setWsDropdownOpen(false);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [addWsModalOpen, removeTarget, wsDropdownOpen]);

  /* --- Outside click closes dropdown --- */
  useEffect(() => {
    if (!wsDropdownOpen) return;
    const onClick = (e: MouseEvent) => {
      const el = e.target as HTMLElement;
      if (el.closest(".ws-chip") || el.closest(".ws-dropdown")) return;
      setWsDropdownOpen(false);
    };
    const t = window.setTimeout(
      () => document.addEventListener("click", onClick),
      0,
    );
    return () => {
      window.clearTimeout(t);
      document.removeEventListener("click", onClick);
    };
  }, [wsDropdownOpen]);

  /* --- Mutations --- */
  const updateItem = useCallback(
    (id: string, updates: Partial<HistoryItem>) => {
      setHistory((prev) =>
        prev.map((h) => (h.id === id ? { ...h, ...updates } : h)),
      );
    },
    [],
  );

  const addItem = useCallback((promptText: string): string => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    setHistory((prev) => [
      ...prev,
      { id, prompt: promptText.trim(), state: "generating" },
    ]);
    return id;
  }, []);

  /* --- Generation --- */
  const runGenerate = useCallback(
    async (id: string, promptText: string) => {
      try {
        const res = await fetch("/api/generate", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ prompt: promptText }),
        });
        if (!res.ok) {
          const data = (await res.json().catch(() => ({}))) as {
            error?: string;
          };
          const msg = data.error || `Request failed (${res.status})`;
          updateItem(id, {
            state: "error",
            error: msg,
            errorTitle: "Couldn't generate that one",
          });
          return;
        }
        const data = (await res.json()) as { svg: string };
        const img = await loadSvgToImage(data.svg);
        const blob = await imageToBlob(img);
        updateItem(id, { state: "success", svg: data.svg, image: img, blob });
      } catch (err) {
        const msg = err instanceof Error ? err.message : "unknown";
        updateItem(id, {
          state: "error",
          error: msg,
          errorTitle: "Couldn't generate that one",
        });
      }
    },
    [updateItem],
  );

  const runMock = useCallback(
    async (id: string) => {
      try {
        await new Promise((r) => setTimeout(r, 400));
        const img = await loadSvgToImage(MOCK_SVG);
        const blob = await imageToBlob(img);
        updateItem(id, { state: "success", svg: MOCK_SVG, image: img, blob });
      } catch {
        updateItem(id, {
          state: "error",
          error: "Mock SVG failed to load",
          errorTitle: "Mock error",
        });
      }
    },
    [updateItem],
  );

  /* --- Submit flow --- */
  const handleSubmit = useCallback(
    (useMock: boolean) => {
      const trimmed = prompt.trim();
      if (!trimmed) return;
      setPrompt("");
      const id = addItem(trimmed);
      if (useMock) void runMock(id);
      else void runGenerate(id, trimmed);
    },
    [prompt, addItem, runMock, runGenerate],
  );

  /* --- Card actions --- */
  const handleCopy = useCallback(
    async (item: HistoryItem) => {
      if (!item.blob) return;
      try {
        await navigator.clipboard.write([
          new ClipboardItem({ [item.blob.type]: item.blob }),
        ]);
        updateItem(item.id, { copied: true });
        setTimeout(() => updateItem(item.id, { copied: false }), 1800);
      } catch {
        updateItem(item.id, {
          error: "Copy blocked — right-click the image to save instead.",
        });
      }
    },
    [updateItem],
  );

  const handleDownload = useCallback((item: HistoryItem) => {
    if (!item.blob) return;
    downloadBlob(item.blob, filenameFromPrompt(item.prompt));
  }, []);

  const handleAdd = useCallback(
    (item: HistoryItem) => {
      if (!activeWs) {
        setAddWsModalOpen(true);
        return;
      }
      updateItem(item.id, { sent: true });
      openInNewTab(workspaceUrl(activeWs));
      if (item.blob)
        downloadBlob(item.blob, filenameFromPrompt(item.prompt));
    },
    [activeWs, updateItem],
  );

  const handleRetry = useCallback(
    (item: HistoryItem) => {
      const id = addItem(item.prompt);
      void runGenerate(id, item.prompt);
    },
    [addItem, runGenerate],
  );

  const handleEdit = useCallback((item: HistoryItem) => {
    setPrompt(item.prompt);
    requestAnimationFrame(() => {
      const el = document.getElementById(
        "composer-input",
      ) as HTMLInputElement | null;
      el?.focus();
      el?.select();
    });
  }, []);

  /* --- Workspace actions --- */
  const submitAddWs = useCallback(
    (raw: string) => {
      const parsed = parseWorkspace(raw);
      if (!parsed) {
        setAddWsError(
          'That doesn\'t look like a Slack workspace. Try the subdomain alone (e.g. "aibuildlab").',
        );
        return;
      }
      if (workspaces.includes(parsed)) {
        setAddWsError(`${parsed} is already saved.`);
        return;
      }
      setWorkspaces((prev) => [...prev, parsed]);
      if (!activeWs) setActiveWsState(parsed);
      setAddWsInput("");
      setAddWsError("");
      setAddWsModalOpen(false);
    },
    [workspaces, activeWs],
  );

  const confirmRemove = useCallback(() => {
    const name = removeTarget;
    if (!name) return;
    setWorkspaces((prev) => {
      const next = prev.filter((x) => x !== name);
      if (activeWs === name) setActiveWsState(next[0] || null);
      return next;
    });
    setRemoveTarget(null);
  }, [removeTarget, activeWs]);

  const handleSuggestion = useCallback((text: string) => {
    setPrompt(text);
    const el = document.getElementById(
      "composer-input",
    ) as HTMLInputElement | null;
    el?.focus();
  }, []);

  const handleReset = useCallback(() => {
    setHistory([]);
    const el = document.getElementById(
      "composer-input",
    ) as HTMLInputElement | null;
    el?.focus();
  }, []);

  const canSend = prompt.trim().length > 0;

  return (
    <div className="app">
      <header className="topbar">
        <button className="brand" onClick={handleReset} type="button">
          <div className="brand-dot" />
          <span>Free Slack Emoji Generator</span>
        </button>
        <div className="ws-area">
          <button
            className={`ws-chip ${!activeWs ? "warning" : ""}`}
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setWsDropdownOpen((v) => !v);
            }}
          >
            {activeWs ? (
              <>
                <span className="plum-dot">{activeWs.charAt(0)}</span>
                <span>{activeWs}</span>
                <span className="chevron">▾</span>
              </>
            ) : (
              <>
                <span style={{ paddingLeft: 6 }}>+ Add a workspace</span>
                <span className="chevron">▾</span>
              </>
            )}
          </button>
          {wsDropdownOpen && (
            <div className="ws-dropdown">
              {workspaces.map((name) => (
                <button
                  key={name}
                  type="button"
                  className="ws-row"
                  onClick={() => {
                    setActiveWsState(name);
                    setWsDropdownOpen(false);
                  }}
                >
                  <span className="plum-dot">{name.charAt(0)}</span>
                  <span className="ws-row-name">{name}</span>
                  <span
                    className={`ws-check ${name === activeWs ? "on" : ""}`}
                  >
                    ✓
                  </span>
                  <span
                    className="ws-remove"
                    onClick={(e) => {
                      e.stopPropagation();
                      setWsDropdownOpen(false);
                      setRemoveTarget(name);
                    }}
                  >
                    Remove
                  </span>
                </button>
              ))}
              {workspaces.length > 0 && <div className="ws-divider" />}
              <button
                type="button"
                className="ws-add"
                onClick={() => {
                  setWsDropdownOpen(false);
                  setAddWsInput("");
                  setAddWsError("");
                  setAddWsModalOpen(true);
                }}
              >
                + Add a workspace
              </button>
            </div>
          )}
        </div>
      </header>

      <main className="timeline">
        {hydrated && mockEnabled && (
          <div className="dev-banner">
            <span className="dev-badge">dev</span>
            <span>Mock mode on — the dev button next to Send skips the API.</span>
            <a href="?mock=0">turn off</a>
          </div>
        )}

        {history.length === 0 ? (
          <div className="empty-state">
            <div className="hint-mark">✦</div>
            <h1 className="hint-title">What should we make?</h1>
            <p className="hint-sub">
              Describe any emoji. We&apos;ll generate it, then you can send it
              straight to Slack. No logins.
            </p>
            <div className="suggest-row">
              {SUGGESTIONS.map((s) => (
                <button
                  key={s}
                  className="suggest-pill"
                  type="button"
                  onClick={() => handleSuggestion(s)}
                >
                  {s}
                </button>
              ))}
            </div>
          </div>
        ) : (
          <div className="messages">
            {history.map((item) => (
              <MessageGroup
                key={item.id}
                item={item}
                activeWs={activeWs}
                onAdd={() => handleAdd(item)}
                onCopy={() => handleCopy(item)}
                onDownload={() => handleDownload(item)}
                onRetry={() => handleRetry(item)}
                onEdit={() => handleEdit(item)}
              />
            ))}
          </div>
        )}
      </main>

      <div className="composer-wrap">
        <form
          className="composer"
          autoComplete="off"
          onSubmit={(e) => {
            e.preventDefault();
            handleSubmit(false);
          }}
        >
          <input
            id="composer-input"
            type="text"
            className="composer-input"
            placeholder="Describe an emoji…"
            maxLength={200}
            autoComplete="off"
            spellCheck={false}
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
          />
          {mockEnabled && (
            <button
              type="button"
              className="mock-btn"
              onClick={() => handleSubmit(true)}
              disabled={!canSend}
              title="Use mock emoji (skip API, no credits)"
            >
              dev
            </button>
          )}
          <button
            type="submit"
            className="send-btn"
            disabled={!canSend}
            aria-label="Send"
          >
            <svg
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth={2.5}
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <line x1="22" y1="2" x2="11" y2="13" />
              <polygon points="22 2 15 22 11 13 2 9 22 2" />
            </svg>
          </button>
        </form>
      </div>

      {/* Add workspace modal */}
      {addWsModalOpen && (
        <div
          className="modal-backdrop"
          onClick={(e) => {
            if (e.target === e.currentTarget) setAddWsModalOpen(false);
          }}
        >
          <div className="modal" role="dialog">
            <h2 className="modal-title">Add a Slack workspace</h2>
            <p className="modal-body">
              Enter your workspace subdomain or URL.
            </p>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                submitAddWs(addWsInput);
              }}
            >
              <input
                type="text"
                className="modal-input"
                placeholder="e.g. aibuildlab or https://acme.slack.com"
                value={addWsInput}
                onChange={(e) => setAddWsInput(e.target.value)}
                autoFocus
                autoComplete="off"
                spellCheck={false}
              />
              <div className="modal-error">{addWsError}</div>
              <div className="modal-actions">
                <button
                  type="button"
                  className="btn btn-ghost"
                  onClick={() => setAddWsModalOpen(false)}
                >
                  Cancel
                </button>
                <button type="submit" className="btn btn-primary">
                  Add workspace
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Remove confirm modal */}
      {removeTarget && (
        <div
          className="modal-backdrop"
          onClick={(e) => {
            if (e.target === e.currentTarget) setRemoveTarget(null);
          }}
        >
          <div className="modal" role="dialog">
            <h2 className="modal-title">Remove workspace?</h2>
            <p className="modal-body">
              Remove {removeTarget} from this browser? You can add it again
              anytime.
            </p>
            <div className="modal-actions">
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => setRemoveTarget(null)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-destructive"
                onClick={confirmRemove}
              >
                Remove
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/* ====== Message group ====== */

interface MessageGroupProps {
  item: HistoryItem;
  activeWs: string | null;
  onAdd: () => void;
  onCopy: () => void;
  onDownload: () => void;
  onRetry: () => void;
  onEdit: () => void;
}

function MessageGroup({
  item,
  activeWs,
  onAdd,
  onCopy,
  onDownload,
  onRetry,
  onEdit,
}: MessageGroupProps) {
  const slug = slugFromPrompt(item.prompt);
  const shortPrompt =
    item.prompt.length > 60 ? `${item.prompt.slice(0, 60)}…` : item.prompt;

  return (
    <div className="msg-group">
      <div className="msg-user">{item.prompt}</div>
      <div className="msg-assistant">
        <div className="ai-mark" />
        {item.state === "generating" && (
          <div
            style={{
              flex: 1,
              display: "flex",
              flexDirection: "column",
              gap: 10,
              minWidth: 0,
            }}
          >
            <div className="thinking">
              <span className="dot-pulse">
                <span />
                <span />
                <span />
              </span>
              Drawing your emoji…
            </div>
            <div className="skeleton-card">
              <div className="skeleton-stage" />
              <div className="skeleton-lines">
                <div className="skeleton-line lg" />
                <div className="skeleton-line md" />
                <div className="skeleton-line sm" />
                <div className="skeleton-btn-row">
                  <div className="skeleton-btn" />
                  <div className="skeleton-btn" />
                </div>
              </div>
            </div>
          </div>
        )}
        {item.state === "error" && (
          <div className="error-card">
            <div className="error-icon">!</div>
            <div className="error-body">
              <div className="error-title">
                {item.errorTitle || "Couldn't generate that one"}
              </div>
              <div className="error-sub">
                {item.error ||
                  "The model timed out. Try a shorter, more concrete description."}
              </div>
              <div className="error-actions">
                <button className="mini-btn primary" onClick={onRetry}>
                  ↻ Try again
                </button>
                <button className="mini-btn" onClick={onEdit}>
                  Edit prompt
                </button>
              </div>
            </div>
          </div>
        )}
        {item.state === "success" && (
          <div className="emoji-card">
            <div className="emoji-stage">
              <canvas
                className="main"
                width={128}
                height={128}
                data-id={item.id}
                data-slot="main"
              />
              <div className="pixel-preview" title="32 px — how it looks in chat">
                <canvas
                  width={32}
                  height={32}
                  data-id={item.id}
                  data-slot="small"
                />
              </div>
            </div>
            <div className="emoji-details">
              <div className="emoji-name">:{slug}:</div>
              <div className="emoji-sub">
                128 × 128 · transparent background · {shortPrompt}
              </div>
              <div className="action-row">
                <button
                  className={`mini-btn primary ${item.sent ? "sent" : ""}`}
                  onClick={onAdd}
                >
                  {item.sent
                    ? `Sent to ${activeWs}`
                    : activeWs
                      ? `+ Add to ${activeWs}`
                      : "+ Add a Slack workspace"}
                </button>
                <button className="mini-btn" onClick={onCopy}>
                  {item.copied ? "Copied!" : "Copy"}
                </button>
                <button className="mini-btn" onClick={onDownload}>
                  Download
                </button>
                <button className="mini-btn" onClick={onRetry}>
                  Try another
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
