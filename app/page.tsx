"use client";

import { useCallback, useEffect, useRef, useState } from "react";

/* ====== Storage model ====== */
const LS_LIST = "emoji-forge:workspaces";
const LS_ACTIVE = "emoji-forge:active-ws";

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

function filenameFromPrompt(prompt: string) {
  const slug =
    (prompt || "emoji")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40) || "emoji";
  return `${slug}.png`;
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

/* --- Mock mode: a canned SVG so you can test downstream flows (copy,
 * download, Add to Slack) without burning Anthropic credits. Opt in with
 * ?mock=1 (sticky — remembered in localStorage until you visit ?mock=0).
 * Hidden by default from anyone who doesn't know the param. --- */
const LS_MOCK = "emoji-forge:mock";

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

function openInNewTab(url: string) {
  const a = document.createElement("a");
  a.href = url;
  a.target = "_blank";
  a.rel = "noopener noreferrer";
  document.body.appendChild(a);
  a.click();
  a.remove();
}

type Phase = "empty" | "loading" | "result";
type View = "generator" | "workspaces";

interface ConfirmState {
  title: string;
  body: string;
  confirmLabel: string;
  onConfirm: () => void;
}

export default function Page() {
  const [hydrated, setHydrated] = useState(false);
  const [mockEnabled, setMockEnabled] = useState(false);
  const [view, setView] = useState<View>("generator");
  const [phase, setPhase] = useState<Phase>("empty");
  const [prompt, setPrompt] = useState("");
  const [image, setImage] = useState<HTMLImageElement | null>(null);
  const [status, setStatus] = useState<{ msg: string; kind?: "warn" | "ok" }>({
    msg: "",
  });
  const [copied, setCopied] = useState(false);
  const [sent, setSent] = useState(false);
  const [workspaces, setWorkspaces] = useState<string[]>([]);
  const [activeWs, setActiveWsState] = useState<string | null>(null);
  const [wsPopoverOpen, setWsPopoverOpen] = useState(false);
  const [confirm, setConfirm] = useState<ConfirmState | null>(null);
  const [addWsInput, setAddWsInput] = useState("");

  const mainCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const smallCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const lastBlobRef = useRef<Blob | null>(null);
  const copiedTimeoutRef = useRef<number | null>(null);
  const promptInputRef = useRef<HTMLInputElement | null>(null);
  const confirmBtnRef = useRef<HTMLButtonElement | null>(null);
  const wsPopoverRef = useRef<HTMLDivElement | null>(null);
  const switchWsBtnRef = useRef<HTMLButtonElement | null>(null);

  /* --- initial load from localStorage --- */
  useEffect(() => {
    try {
      const raw = lsGet(LS_LIST);
      let list: string[] = [];
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          list = parsed.filter(isValidSubdomain);
        }
      }
      setWorkspaces(list);
      const stored = lsGet(LS_ACTIVE);
      const active =
        stored && list.includes(stored) ? stored : list[0] || null;
      setActiveWsState(active);
    } catch {}
    setView(
      typeof window !== "undefined" && window.location.hash === "#workspaces"
        ? "workspaces"
        : "generator",
    );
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

  /* --- persist workspaces --- */
  useEffect(() => {
    if (!hydrated) return;
    lsSet(LS_LIST, JSON.stringify(workspaces));
  }, [workspaces, hydrated]);

  useEffect(() => {
    if (!hydrated) return;
    if (activeWs) lsSet(LS_ACTIVE, activeWs);
    else lsRemove(LS_ACTIVE);
  }, [activeWs, hydrated]);

  /* --- hash routing --- */
  useEffect(() => {
    const onHashChange = () => {
      setView(window.location.hash === "#workspaces" ? "workspaces" : "generator");
      setWsPopoverOpen(false);
    };
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);

  /* --- body data attributes (drive existing CSS) --- */
  useEffect(() => {
    document.body.setAttribute("data-view", view);
  }, [view]);
  useEffect(() => {
    document.body.setAttribute("data-phase", phase);
  }, [phase]);

  /* --- draw preview whenever image changes --- */
  useEffect(() => {
    const main = mainCanvasRef.current;
    const small = smallCanvasRef.current;
    if (!main || !small) return;
    const mctx = main.getContext("2d");
    const sctx = small.getContext("2d");
    if (!mctx || !sctx) return;
    mctx.clearRect(0, 0, 128, 128);
    sctx.clearRect(0, 0, 32, 32);
    if (image) {
      mctx.drawImage(image, 0, 0, 128, 128);
      sctx.drawImage(image, 0, 0, 32, 32);
    }
  }, [image, phase]);

  /* --- make blob whenever we have an image --- */
  useEffect(() => {
    if (!image) {
      lastBlobRef.current = null;
      return;
    }
    const c = document.createElement("canvas");
    c.width = 128;
    c.height = 128;
    const ctx = c.getContext("2d");
    if (!ctx) return;
    ctx.drawImage(image, 0, 0, 128, 128);
    c.toBlob((blob) => {
      lastBlobRef.current = blob;
    }, "image/png");
  }, [image]);

  /* --- close popover on outside click --- */
  useEffect(() => {
    if (!wsPopoverOpen) return;
    const onDocClick = (e: MouseEvent) => {
      const pop = wsPopoverRef.current;
      const switchBtn = switchWsBtnRef.current;
      if (pop && pop.contains(e.target as Node)) return;
      if (switchBtn && switchBtn.contains(e.target as Node)) return;
      setWsPopoverOpen(false);
    };
    const t = window.setTimeout(
      () => document.addEventListener("click", onDocClick),
      0,
    );
    return () => {
      window.clearTimeout(t);
      document.removeEventListener("click", onDocClick);
    };
  }, [wsPopoverOpen]);

  /* --- focus primary action when modal opens --- */
  useEffect(() => {
    if (confirm) {
      const t = window.setTimeout(() => confirmBtnRef.current?.focus(), 0);
      return () => window.clearTimeout(t);
    }
  }, [confirm]);

  /* --- Escape closes modal --- */
  useEffect(() => {
    if (!confirm) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setConfirm(null);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [confirm]);

  /* --- actions --- */

  const generate = useCallback(async () => {
    const trimmed = prompt.trim();
    if (!trimmed) return;
    setStatus({ msg: "" });
    setPhase("loading");
    try {
      const res = await fetch("/api/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prompt: trimmed }),
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as {
          error?: string;
        };
        const msg = data.error || `Request failed (${res.status})`;
        setPhase("empty");
        setStatus({ msg: `Failed: ${msg}`, kind: "warn" });
        return;
      }
      const data = (await res.json()) as { svg: string };
      const img = await loadSvgToImage(data.svg);
      setImage(img);
      setSent(false);
      setCopied(false);
      setPhase("result");
    } catch (err) {
      const msg = err instanceof Error ? err.message : "unknown";
      setPhase("empty");
      setStatus({ msg: `Failed: ${msg}`, kind: "warn" });
    }
  }, [prompt]);

  const generateMock = useCallback(async () => {
    setStatus({ msg: "" });
    setPhase("loading");
    await new Promise((r) => setTimeout(r, 400));
    try {
      const img = await loadSvgToImage(MOCK_SVG);
      setImage(img);
      setSent(false);
      setCopied(false);
      setPhase("result");
    } catch {
      setPhase("empty");
      setStatus({ msg: "Mock SVG failed to load", kind: "warn" });
    }
  }, []);

  const generateAnother = useCallback(() => {
    if (copiedTimeoutRef.current) {
      window.clearTimeout(copiedTimeoutRef.current);
      copiedTimeoutRef.current = null;
    }
    setImage(null);
    lastBlobRef.current = null;
    setSent(false);
    setCopied(false);
    setPhase("empty");
    setStatus({ msg: "" });
    setWsPopoverOpen(false);
    setTimeout(() => {
      promptInputRef.current?.focus();
      promptInputRef.current?.select();
    }, 0);
  }, []);

  const copyToClipboard = useCallback(async () => {
    const blob = lastBlobRef.current;
    if (!blob) {
      setStatus({ msg: "Nothing to copy", kind: "warn" });
      return;
    }
    try {
      await navigator.clipboard.write([
        new ClipboardItem({ [blob.type]: blob }),
      ]);
      setCopied(true);
      if (copiedTimeoutRef.current)
        window.clearTimeout(copiedTimeoutRef.current);
      copiedTimeoutRef.current = window.setTimeout(
        () => setCopied(false),
        2000,
      );
    } catch {
      setStatus({
        msg: "Copy blocked — right-click the image to save instead",
        kind: "warn",
      });
    }
  }, []);

  const download = useCallback(() => {
    const blob = lastBlobRef.current;
    if (!blob) {
      setStatus({ msg: "Nothing to download", kind: "warn" });
      return;
    }
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filenameFromPrompt(prompt);
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }, [prompt]);

  const addToSlack = useCallback(() => {
    if (!activeWs) {
      window.location.hash = "#workspaces";
      return;
    }
    setSent(true);
    openInNewTab(workspaceUrl(activeWs));
    const blob = lastBlobRef.current;
    if (blob) {
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filenameFromPrompt(prompt);
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
  }, [activeWs, prompt]);

  const pickWorkspace = useCallback(
    (name: string) => {
      if (name !== activeWs) setSent(false);
      setActiveWsState(name);
      setWsPopoverOpen(false);
    },
    [activeWs],
  );

  const addWorkspace = useCallback(
    (raw: string) => {
      const parsed = parseWorkspace(raw);
      if (!parsed) return false;
      if (workspaces.includes(parsed)) return false;
      const next = [...workspaces, parsed];
      setWorkspaces(next);
      if (!activeWs) setActiveWsState(parsed);
      return true;
    },
    [workspaces, activeWs],
  );

  const removeWorkspace = useCallback(
    (name: string) => {
      const next = workspaces.filter((x) => x !== name);
      setWorkspaces(next);
      if (activeWs === name) setActiveWsState(next[0] || null);
    },
    [workspaces, activeWs],
  );

  const goToGenerator = (e?: React.MouseEvent) => {
    e?.preventDefault();
    if (window.location.hash) window.location.hash = "";
    setView("generator");
  };
  const goToWorkspaces = (e?: React.MouseEvent) => {
    e?.preventDefault();
    window.location.hash = "#workspaces";
    setView("workspaces");
  };

  const generateDisabled = !prompt.trim() || phase === "loading";

  return (
    <>
      <nav className="nav">
        <button className="brand" onClick={goToGenerator} type="button">
          Free Slack Emoji Generator
        </button>
        <div className="nav-links">
          <a
            className={`nav-link ${view === "generator" ? "active" : ""}`}
            href="#"
            onClick={goToGenerator}
          >
            Generator
          </a>
          <a
            className={`nav-link ${view === "workspaces" ? "active" : ""}`}
            href="#workspaces"
            onClick={goToWorkspaces}
          >
            Workspaces
          </a>
        </div>
      </nav>

      <main className="content">
        <div className="container">
          {/* ===== Generator view ===== */}
          <div className="view view-generator">
            <div className="header">
              <h1>Free Slack Emoji Generator</h1>
              <p className="subtitle">Describe. Generate. Add to Slack.</p>
            </div>

            <div className="input-row">
              <input
                ref={promptInputRef}
                type="text"
                className="text-field"
                placeholder="Describe your emoji"
                maxLength={200}
                autoComplete="off"
                spellCheck={false}
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !generateDisabled) {
                    e.preventDefault();
                    generate();
                  }
                }}
              />
              <button
                className="btn btn-primary btn-generate"
                disabled={generateDisabled}
                onClick={generate}
                type="button"
              >
                Generate Emoji
              </button>
            </div>

            {mockEnabled && (
              <div className="dev-row">
                <span className="dev-badge">dev</span>
                <button
                  type="button"
                  className="dev-link"
                  onClick={generateMock}
                  disabled={phase === "loading"}
                >
                  Use test emoji (skip API, no credits)
                </button>
                <span className="dev-off">
                  <a href="?mock=0">turn off</a>
                </span>
              </div>
            )}

            <div className="loading">
              <div className="spinner" role="status" aria-label="Loading">
                <svg
                  className="spinner-rotate"
                  viewBox="0 0 35 35"
                  fill="currentColor"
                >
                  <g>
                    {[0, 30, 60, 90, 120, 150, 180, 210, 240, 270, 300, 330].map(
                      (deg, i) => (
                        <rect
                          key={deg}
                          x="16.25"
                          y="2"
                          width="2.5"
                          height="8"
                          rx="1.25"
                          opacity={1 - i * 0.08}
                          transform={`rotate(${deg} 17.5 17.5)`}
                        />
                      ),
                    )}
                  </g>
                </svg>
              </div>
              <p className="loading-text">
                This might take a minute, don&apos;t close your window.
              </p>
            </div>

            <div className="result">
              <div className="preview-card">
                <button
                  className={`card-action copy-btn ${copied ? "copied" : ""}`}
                  onClick={copyToClipboard}
                  type="button"
                >
                  <svg
                    width="16"
                    height="16"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <rect x="9" y="9" width="13" height="13" rx="2" />
                    <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
                  </svg>
                  <span>{copied ? "Copied!" : "Copy"}</span>
                </button>
                <button
                  className="card-action download-btn"
                  onClick={download}
                  type="button"
                >
                  <svg
                    width="16"
                    height="16"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <path d="M12 3v12" />
                    <path d="m7 10 5 5 5-5" />
                    <path d="M4 21h16" />
                  </svg>
                  <span>Download</span>
                </button>
                <div className="preview-slot preview-slot-large">
                  <canvas
                    ref={mainCanvasRef}
                    className="canvas-128"
                    width={128}
                    height={128}
                  />
                  <div className="caption">128 px · actual</div>
                </div>
                <div className="preview-slot preview-slot-small">
                  <canvas
                    ref={smallCanvasRef}
                    className="canvas-32"
                    width={32}
                    height={32}
                  />
                  <div className="caption">32 px · in chat</div>
                </div>
              </div>

              <div className="result-group">
                <div className="ws-popover-wrap">
                  <button
                    className={`btn btn-full ${
                      sent ? "btn-success" : "btn-primary"
                    }`}
                    onClick={addToSlack}
                    type="button"
                  >
                    <span>
                      {activeWs
                        ? sent
                          ? `Sent to ${activeWs} workspace`
                          : `Add to ${activeWs} workspace`
                        : "Add a Slack workspace"}
                    </span>
                  </button>
                  {wsPopoverOpen && (
                    <div className="ws-popover" ref={wsPopoverRef}>
                      {workspaces.map((name) => (
                        <button
                          key={name}
                          type="button"
                          className="ws-popover-row"
                          onClick={() => pickWorkspace(name)}
                        >
                          <span className="slack-dot">
                            {name.charAt(0)}
                          </span>
                          <span className="ws-popover-name">{name}</span>
                          <span
                            className={`ws-popover-check ${
                              name === activeWs ? "on" : ""
                            }`}
                          >
                            ✓
                          </span>
                        </button>
                      ))}
                      {workspaces.length > 0 && (
                        <div className="ws-popover-divider" />
                      )}
                      <a
                        className="ws-popover-link"
                        href="#workspaces"
                        onClick={(e) => {
                          goToWorkspaces(e);
                          setWsPopoverOpen(false);
                        }}
                      >
                        {workspaces.length
                          ? "Manage workspaces →"
                          : "Add a workspace →"}
                      </a>
                    </div>
                  )}
                </div>
                {activeWs && (
                  <div className="send-caption">
                    <button
                      ref={switchWsBtnRef}
                      type="button"
                      onClick={() => setWsPopoverOpen((v) => !v)}
                    >
                      Switch workspace
                    </button>
                  </div>
                )}
              </div>

              <div className="send-caption regen-link">
                Not quite right?{" "}
                <button type="button" onClick={generateAnother}>
                  Generate another one
                </button>
              </div>
            </div>

            <div
              className={`status ${
                status.kind === "warn"
                  ? "warn"
                  : status.kind === "ok"
                    ? "ok"
                    : ""
              }`}
            >
              {status.msg}
            </div>
          </div>

          {/* ===== Workspaces view ===== */}
          <div className="view view-workspaces">
            <div className="header">
              <h1>Slack workspaces</h1>
              <p className="subtitle">
                Add workspaces so you can send emojis to them in one click.
              </p>
            </div>

            <div className="ws-page">
              <div className="ws-section">
                <div className="section-label">Add a workspace</div>
                <form
                  className="input-row"
                  autoComplete="off"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (addWorkspace(addWsInput)) setAddWsInput("");
                  }}
                >
                  <input
                    type="text"
                    className="text-field"
                    placeholder="e.g. aibuildlab or https://acme.slack.com"
                    value={addWsInput}
                    onChange={(e) => setAddWsInput(e.target.value)}
                  />
                  <button
                    className="btn btn-primary btn-generate"
                    type="submit"
                  >
                    Add
                  </button>
                </form>
              </div>

              <div className="ws-section">
                <div className="section-label">
                  {workspaces.length
                    ? `Your workspaces (${workspaces.length})`
                    : "Your workspaces"}
                </div>
                {workspaces.length === 0 ? (
                  <div className="ws-empty">
                    <div className="ws-empty-title">No workspaces yet</div>
                    <div className="ws-empty-body">
                      Add a workspace above and we&apos;ll remember it in this
                      browser so Add&nbsp;to&nbsp;Slack is one click next time.
                    </div>
                  </div>
                ) : (
                  <div className="ws-list">
                    {workspaces.map((name) => (
                      <div className="ws-row" key={name}>
                        <span className="slack-dot lg">{name.charAt(0)}</span>
                        <div className="ws-row-text">
                          <div className="ws-row-name">{name}</div>
                          <div className="ws-row-url">{name}.slack.com</div>
                        </div>
                        <button
                          className="ws-row-remove"
                          type="button"
                          onClick={() =>
                            setConfirm({
                              title: "Remove workspace?",
                              body: `Remove ${name} from this browser? You can add it again anytime.`,
                              confirmLabel: "Remove",
                              onConfirm: () => removeWorkspace(name),
                            })
                          }
                        >
                          Remove
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      </main>

      {confirm && (
        <div
          className="modal-backdrop"
          onClick={(e) => {
            if (e.target === e.currentTarget) setConfirm(null);
          }}
        >
          <div className="modal" role="dialog" aria-labelledby="confirm-title">
            <h2 className="modal-title" id="confirm-title">
              {confirm.title}
            </h2>
            <p className="modal-body">{confirm.body}</p>
            <div className="modal-actions">
              <button
                className="btn btn-secondary"
                onClick={() => setConfirm(null)}
                type="button"
              >
                Cancel
              </button>
              <button
                ref={confirmBtnRef}
                className="btn btn-destructive"
                onClick={() => {
                  const cb = confirm.onConfirm;
                  setConfirm(null);
                  cb();
                }}
                type="button"
              >
                {confirm.confirmLabel}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
